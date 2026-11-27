"""Offline randomized experiment runner.

For every sample of the frozen dataset version, in a reproducible random order:
  1. identity = "<experiment id>:<sample id>" (stable across retries and resumes)
  2. Flagsmith decides the variant for that identity (never ModelXpert)
  3. exactly one primary model call with that variant's immutable configuration
  4. the experiment's frozen evaluation suite scores the output
  5. events go to the outbox: exposure always; occurrence events only when the outcome happened;
     mean metrics only when the value is known
  6. a trace stores everything, including retries, judge calls, unknown evaluations and unknown cost
"""

from __future__ import annotations

import logging
import random
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.db import SessionLocal, utcnow
from app.models import EvaluationSuite, Experiment, ReviewItem, Sample, Trace
from app.services import events as outbox
from app.services.execution import Execution, execute
from app.services.experiments.provision import event_names, flag_name
from app.services.flagsmith import EXPOSURE_EVENT, resolve_flag

log = logging.getLogger(__name__)


def identity_for(exp: Experiment, sample: Sample) -> str:
    return f"{exp.id}:{sample.id}"


def trace_from_execution(ex: Execution, **fields) -> Trace:
    oc = ex.outcome
    if not ex.ok:
        status = "error"
    elif oc is None:
        status = "unknown"
    else:
        status = {True: "passed", False: "failed", None: "unknown"}[oc.success]
    return Trace(
        status=status, config_id=ex.config_id, rendered_prompt=ex.rendered_prompt, raw_output=ex.raw_output,
        parsed_output=ex.parsed_output, eval_results=oc.results if oc else [],
        success=(oc.success if oc else None) if ex.ok else False,
        quality_score=oc.quality_score if oc else None, latency_ms=ex.latency_ms, timings=ex.timings,
        input_tokens=ex.input_tokens, output_tokens=ex.output_tokens, cost_usd=ex.cost_usd, retries=ex.retries,
        judge_calls=ex.judge_calls, judge_cost_usd=ex.judge_cost_usd,
        error=ex.error or (f"parse error: {ex.parse_error}" if ex.parse_error else None), **fields,
    )


def enqueue_outcome_events(db: Session, trace: Trace, ex: Execution, names: dict[str, str], experiment_id: str | None) -> None:
    """Occurrence events only when the outcome happened; mean events only when the value is known."""
    ident = trace.identity
    common = {"trace_id": trace.id, "experiment_id": experiment_id}
    if not ex.ok:
        outbox.enqueue(db, identity=ident, event=names["error"], **common)
        return
    if trace.success is True:
        outbox.enqueue(db, identity=ident, event=names["success"], **common)
    if trace.quality_score is not None:
        outbox.enqueue(db, identity=ident, event=names["quality"], value=trace.quality_score, **common)
    if ex.latency_ms is not None:
        outbox.enqueue(db, identity=ident, event=names["latency_ms"], value=ex.latency_ms, **common)
    if ex.cost_usd is not None:
        outbox.enqueue(db, identity=ident, event=names["cost_usd"], value=ex.cost_usd, **common)


RATE_LIMIT_ERRORS = {"RateLimitError"}
DEFERRAL_PASSES = 3


def _process_sample(exp_id: str, sample_id: str, final: bool = True) -> str:
    with SessionLocal() as db:
        exp = db.get(Experiment, exp_id)
        sample = db.get(Sample, sample_id)
        if exp.status not in ("running",):
            return "skipped"
        ident = identity_for(exp, sample)
        if db.scalar(select(Trace.id).where(Trace.experiment_id == exp.id, Trace.identity == ident)):
            return "done"  # resumed run: already processed
        variants = {v.key: v for v in exp.variants}
        suite = db.get(EvaluationSuite, exp.suite_id)
        names = event_names(exp)
        base = dict(project_id=exp.project_id, experiment_id=exp.id, source="experiment", routing="experiment",
                    identity=ident, sample_id=sample.id, input_payload=sample.input, expected_output=sample.expected_output,
                    sample_meta=sample.meta or {})

        a, last_err = None, None
        for attempt in range(3):
            try:
                a = resolve_flag(flag_name(exp), ident)
                break
            except Exception as e:  # Flagsmith unreachable or slow
                last_err = e
                time.sleep(1.5 * (attempt + 1))
        if a is None:
            if not final:
                return "deferred"  # nothing assigned or sent yet: retry this input later
            # still unreachable on the final pass: record it, never invent an assignment
            db.add(Trace(status="error", error=f"Flagsmith assignment failed: {last_err}", **base))
            db.commit()
            return "assignment_error"
        if not a.in_experiment:
            db.add(Trace(status="excluded", error="identity not enrolled (outside rollout)", **base))
            db.commit()
            return "excluded"
        v = variants.get(a.variant or "")
        if v is None or a.value != v.config_id:
            db.add(Trace(status="error", variant_key=a.variant,
                         error=f"Flagsmith returned variant {a.variant!r} / value {a.value!r} that does not match this experiment",
                         **base))
            db.commit()
            return "mismatch"

        ex = execute(db, v.config, sample.input, sample.meta, sample.expected_output, suite)
        if not ex.ok and ex.error_type in RATE_LIMIT_ERRORS and not final:
            # Provider capacity exhausted by our own test traffic: not a model failure. Nothing has been recorded or
            # sent yet, so retry this input after a cool-down (same identity -> same variant). If it still fails on
            # the final pass it is recorded as an error and stays in the denominator.
            return "deferred"
        trace = trace_from_execution(ex, variant_key=v.key, events_status="pending", **base)
        db.add(trace)
        db.flush()
        outbox.enqueue(db, identity=ident, event=EXPOSURE_EVENT, value=v.key, feature_name=flag_name(exp),
                       trace_id=trace.id, experiment_id=exp.id,
                       metadata={"experiment_id": a.flagsmith_experiment_id})
        enqueue_outcome_events(db, trace, ex, names, exp.id)
        if trace.status == "unknown" or (ex.outcome and ex.outcome.needs_review):
            db.add(ReviewItem(project_id=exp.project_id, trace_id=trace.id,
                              reason="evaluation inconclusive" if trace.status == "unknown" else "human review required"))
        try:
            db.commit()
        except IntegrityError:  # another run already recorded this identity: keep the first result, send nothing
            db.rollback()
            return "duplicate"
        return trace.status


def _spent(db: Session, exp_id: str) -> float:
    return float(db.scalar(select(func.coalesce(func.sum(Trace.cost_usd), 0.0)).where(Trace.experiment_id == exp_id)) or 0.0)


RUN_LOCK_TTL = 120


def run_experiment(exp_id: str) -> dict:
    """Single-flight per experiment: a Redis lock (refreshed while running) prevents overlapping runner jobs."""
    from app.workers.queue import redis_conn

    r = redis_conn()
    lock_key = f"mx:run-lock:{exp_id}"
    if not r.set(lock_key, "1", nx=True, ex=RUN_LOCK_TTL):
        log.warning("runner for %s already active: skipping duplicate job", exp_id)
        return {"skipped": "already running"}
    try:
        return _run_experiment(exp_id, lambda: r.expire(lock_key, RUN_LOCK_TTL))
    finally:
        r.delete(lock_key)


def _run_experiment(exp_id: str, keep_lock) -> dict:
    with SessionLocal() as db:
        exp = db.get(Experiment, exp_id)
        if exp is None or exp.status != "running":
            return {"skipped": True}
        sample_ids = list(db.scalars(select(Sample.id).where(Sample.dataset_version_id == exp.dataset_version_id)
                                     .order_by(Sample.external_id)))
        random.Random(exp.id).shuffle(sample_ids)
        if exp.sample_target:
            sample_ids = sample_ids[: exp.sample_target]
        concurrency = max(1, min(exp.concurrency or 2, 16))
        budget = exp.cost_budget_usd

    stop = threading.Event()
    counts: dict[str, int] = {}
    deferred: list[str] = []
    fut_sid: dict = {}

    def deliver_loop():
        while not stop.wait(3):
            keep_lock()
            try:
                outbox.deliver_pending(experiment_id=exp_id)
            except Exception:
                log.exception("event delivery failed")

    deliverer = threading.Thread(target=deliver_loop, daemon=True)
    deliverer.start()
    halted = None
    try:
        with ThreadPoolExecutor(max_workers=concurrency) as pool:
            pending = set()
            it = iter(sample_ids)
            for sid in it:
                fut = pool.submit(_process_sample, exp_id, sid, False)
                fut_sid[fut] = sid
                pending.add(fut)
                if len(pending) >= concurrency * 2:
                    done = next(as_completed(pending))
                    pending.discard(done)
                    st = done.result()
                    counts[st] = counts.get(st, 0) + 1
                    if st == "deferred":
                        deferred.append(fut_sid[done])
                    with SessionLocal() as db:
                        e = db.get(Experiment, exp_id)
                        if e.status != "running":
                            halted = f"experiment {e.status}"
                            break
                        if budget is not None and _spent(db, exp_id) >= budget:
                            halted = "cost budget reached"
                            break
            for f in as_completed(pending):
                st = f.result()
                counts[st] = counts.get(st, 0) + 1
                if st == "deferred":
                    deferred.append(fut_sid[f])
        # rate-limited inputs: sequential retry passes with growing cool-downs; the last pass records errors honestly
        for p in range(1, DEFERRAL_PASSES + 1):
            if not deferred or halted:
                break
            log.info("retrying %d rate-limited inputs (pass %d)", len(deferred), p)
            time.sleep(20 * p)
            retry, deferred = deferred, []
            for sid in retry:
                st = _process_sample(exp_id, sid, final=(p == DEFERRAL_PASSES))
                counts[f"retry_{st}"] = counts.get(f"retry_{st}", 0) + 1
                if st == "deferred":
                    deferred.append(sid)
    finally:
        stop.set()
        deliverer.join(timeout=5)

    # final delivery: retry until nothing is pending or attempts are exhausted
    for _ in range(10):
        r = outbox.deliver_pending(experiment_id=exp_id)
        if r["seen"] == 0:
            break

    with SessionLocal() as db:
        exp = db.get(Experiment, exp_id)
        exp.progress = {**(exp.progress or {}), "last_run": counts, "halted": halted, "finished_at": utcnow().isoformat()}
        if exp.status == "running":
            exp.status = "paused" if halted else "analysing"
        db.commit()
    try:
        from app.services.experiments.results import refresh_results

        refresh_results(exp_id)
    except Exception:
        log.exception("results refresh after run failed")
    return {"counts": counts, "halted": halted}
