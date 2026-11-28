"""Experiments, traces and the Flagsmith integration status."""

from __future__ import annotations

import asyncio
import json
import re
import secrets
from datetime import date, datetime, timedelta, timezone
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sse_starlette.sse import EventSourceResponse

from app.api.deps import Ctx, current_ctx, role
from app.api.serialize import row, rows
from app.config import get_settings
from app.db import SessionLocal, utcnow
from app.models import (AIConfiguration, DatasetVersion, EvaluationSuite, EventOutbox, Experiment,
                        ExperimentVariant, Sample, Trace)
from app.services.experiments.preflight import run_preflight
from app.services.experiments.provision import flag_name, provision
from app.services.experiments.results import full_report, refresh_results
from app.services.flagsmith import ManagementClient
from app.workers.queue import enqueue

router = APIRouter()


class VariantIn(BaseModel):
    key: str
    name: str | None = None
    config_id: str
    allocation: float
    is_control: bool = False


class ExperimentIn(BaseModel):
    name: str
    description: str = ""
    type: str
    hypothesis: str = Field(min_length=10)
    mode: str = "offline"
    dataset_version_id: str | None = None
    suite_id: str
    rollout_pct: float = 100.0
    min_effect: float | None = None
    sample_target: int | None = None
    cost_budget_usd: float | None = None
    concurrency: int = 2
    guardrails: dict = {}
    variants: list[VariantIn]


def _best_chance(e: Experiment) -> dict | None:
    """Best challenger and its chance to beat control from the stored Flagsmith results (no network call)."""
    from app.services.experiments.results import flagsmith_summary

    primary = (flagsmith_summary(e).get("metrics") or {}).get("success") or {}
    inf = {k: v for k, v in (primary.get("inference") or {}).items() if v and v.get("chance_to_win") is not None}
    if not inf:
        return None
    k = max(inf, key=lambda x: inf[x]["chance_to_win"])
    return {"variant": k, "chance_to_win": inf[k]["chance_to_win"], "lift": inf[k].get("lift"),
            "as_of": ((e.last_results or {}).get("results") or {}).get("as_of")}


def exp_out(db, e: Experiment, detail: bool = False) -> dict:
    d = row(e, None if detail else {"last_results", "preflight"})
    d["best"] = _best_chance(e)
    d["variants"] = []
    for v in e.variants:
        c = v.config
        d["variants"].append({**row(v), "config": {"id": c.id, "name": c.name, "model": c.model.display_name,
                                                   "provider": c.model.provider.name, "prompt_version": c.prompt_version.version,
                                                   "prompt_name": c.prompt_version.template.name}})
    counts = dict(db.execute(select(Trace.status, func.count()).where(Trace.experiment_id == e.id).group_by(Trace.status)).all())
    total = None
    if e.dataset_version_id:
        total = db.scalar(select(func.count()).select_from(Sample).where(Sample.dataset_version_id == e.dataset_version_id))
        if e.sample_target:
            total = min(total, e.sample_target)
    d["progress_counts"] = {"by_status": counts, "processed": sum(counts.values()), "total": total}
    d["flag_name"] = flag_name(e)
    d["flagsmith_dashboard_url"] = get_settings().flagsmith_dashboard_url
    return d


def _exp(ctx: Ctx, exp_id: str) -> Experiment:
    e = ctx.db.get(Experiment, exp_id)
    if not e:
        raise HTTPException(404, "Experiment not found")
    ctx.project(e.project_id)
    return e


@router.get("/projects/{project_id}/experiments")
def list_experiments(project_id: str, ctx: Ctx = Depends(current_ctx)):
    ctx.project(project_id)
    es = ctx.db.scalars(select(Experiment).where(Experiment.project_id == project_id).order_by(Experiment.created_at.desc()))
    return [exp_out(ctx.db, e) for e in es]


@router.get("/experiments")
def all_experiments(ctx: Ctx = Depends(current_ctx)):
    from app.models import Project

    es = ctx.db.scalars(select(Experiment).join(Project).where(Project.workspace_id == ctx.workspace_id)
                        .order_by(Experiment.created_at.desc()))
    return [{**exp_out(ctx.db, e), "project_name": ctx.db.get(Project, e.project_id).name} for e in es]


@router.post("/projects/{project_id}/experiments")
def create_experiment(project_id: str, body: ExperimentIn, ctx: Ctx = Depends(role("engineer"))):
    from app.services.experiments.validate import validate_variants

    ctx.project(project_id)
    if body.type not in ("prompt_vs_prompt", "model_vs_model", "combination"):
        raise HTTPException(400, "type must be prompt_vs_prompt, model_vs_model or combination")
    if body.mode not in ("offline", "live"):
        raise HTTPException(400, "mode must be offline or live")
    if body.mode == "offline":
        dv = ctx.db.get(DatasetVersion, body.dataset_version_id) if body.dataset_version_id else None
        if not dv or dv.dataset.project_id != project_id:
            raise HTTPException(400, "Offline experiments need a dataset version from this project")
    suite = ctx.db.get(EvaluationSuite, body.suite_id)
    if not suite or suite.project_id != project_id:
        raise HTTPException(400, "Evaluation suite not found in this project")
    configs = {c.id: c for c in ctx.db.scalars(select(AIConfiguration).where(
        AIConfiguration.project_id == project_id, AIConfiguration.archived.is_(False),
        AIConfiguration.id.in_([v.config_id for v in body.variants])))}
    errors, warnings = validate_variants(body.type, [v.model_dump() for v in body.variants], configs)
    if errors:
        raise HTTPException(400, {"errors": errors, "warnings": warnings})
    base = re.sub(r"[^a-z0-9]+", "_", body.name.lower()).strip("_")[:28] or "exp"
    slug = f"{base}_{secrets.token_hex(2)}"
    e = Experiment(project_id=project_id, slug=slug, created_by=ctx.user.id,
                   **body.model_dump(exclude={"variants"}))
    ctx.db.add(e)
    ctx.db.flush()
    for i, v in enumerate(body.variants):
        ctx.db.add(ExperimentVariant(experiment_id=e.id, key=v.key, name=v.name or configs[v.config_id].name,
                                     config_id=v.config_id, allocation=v.allocation, is_control=v.is_control, position=i))
    ctx.audit("experiment.create", "experiment", e.id, name=e.name, type=e.type)
    ctx.db.commit()
    ctx.db.refresh(e)
    return {**exp_out(ctx.db, e), "warnings": warnings}


@router.get("/experiments/{exp_id}")
def get_experiment(exp_id: str, ctx: Ctx = Depends(current_ctx)):
    return exp_out(ctx.db, _exp(ctx, exp_id), detail=True)


@router.delete("/experiments/{exp_id}")
def delete_experiment(exp_id: str, ctx: Ctx = Depends(role("engineer"))):
    e = _exp(ctx, exp_id)
    if e.status != "draft":
        raise HTTPException(409, "Only draft experiments can be deleted; launched experiments keep their evidence.")
    ctx.db.delete(e)
    ctx.db.commit()
    return {"ok": True}


@router.post("/experiments/{exp_id}/preflight")
def preflight(exp_id: str, live: bool = True, ctx: Ctx = Depends(role("engineer"))):
    e = _exp(ctx, exp_id)
    result = run_preflight(ctx.db, e, live_calls=live)
    e.preflight = {**result, "at": utcnow().isoformat()}
    if e.status == "draft" and result["ok"]:
        e.status = "draft"
    ctx.db.commit()
    return e.preflight


@router.post("/experiments/{exp_id}/launch")
def launch(exp_id: str, ctx: Ctx = Depends(role("engineer"))):
    e = _exp(ctx, exp_id)
    if e.status not in ("draft", "failed", "ready"):
        raise HTTPException(409, f"Experiment is {e.status}")
    e.status = "validating"
    ctx.db.commit()
    result = run_preflight(ctx.db, e, live_calls=True)
    e.preflight = {**result, "at": utcnow().isoformat()}
    if not result["ok"]:
        e.status = "draft"
        ctx.db.commit()
        raise HTTPException(400, {"message": "Preflight failed", "preflight": e.preflight})
    try:
        provision(ctx.db, e)
    except Exception as ex:
        e.status, e.error = "failed", f"Flagsmith provisioning failed: {ex}"
        ctx.db.commit()
        raise HTTPException(502, e.error)
    e.status, e.started_at, e.error = "running", utcnow(), None
    ctx.audit("experiment.launch", "experiment", e.id, flagsmith=e.flagsmith)
    ctx.db.commit()
    if e.mode == "offline":
        enqueue("app.services.experiments.runner.run_experiment", e.id)
    return exp_out(ctx.db, e, detail=True)


@router.post("/experiments/{exp_id}/pause")
def pause(exp_id: str, ctx: Ctx = Depends(role("engineer"))):
    e = _exp(ctx, exp_id)
    if e.status != "running":
        raise HTTPException(409, f"Experiment is {e.status}")
    e.status = "paused"
    ctx.audit("experiment.pause", "experiment", e.id, note="pauses the ModelXpert worker; the Flagsmith experiment keeps running")
    ctx.db.commit()
    return exp_out(ctx.db, e)


@router.post("/experiments/{exp_id}/resume")
def resume(exp_id: str, ctx: Ctx = Depends(role("engineer"))):
    e = _exp(ctx, exp_id)
    if e.status not in ("paused", "analysing"):
        raise HTTPException(409, f"Experiment is {e.status}")
    e.status = "running"
    ctx.db.commit()
    if e.mode == "offline":
        enqueue("app.services.experiments.runner.run_experiment", e.id)
    return exp_out(ctx.db, e)


@router.post("/experiments/{exp_id}/cancel")
def cancel(exp_id: str, ctx: Ctx = Depends(role("engineer"))):
    e = _exp(ctx, exp_id)
    if e.status in ("completed", "cancelled"):
        raise HTTPException(409, f"Experiment is {e.status}")
    e.status = "cancelled"
    ctx.audit("experiment.cancel", "experiment", e.id)
    ctx.db.commit()
    return exp_out(ctx.db, e)


@router.post("/experiments/{exp_id}/refresh")
def refresh(exp_id: str, ctx: Ctx = Depends(role("viewer"))):
    e = _exp(ctx, exp_id)
    from app.services.events import deliver_pending

    deliver_pending(experiment_id=e.id)
    try:
        refresh_results(e.id)
    except Exception as ex:
        raise HTTPException(502, f"Flagsmith results refresh failed: {ex}")
    ctx.db.refresh(e)
    return full_report(ctx.db, e)


@router.post("/experiments/{exp_id}/retry-events")
def retry_events(exp_id: str, ctx: Ctx = Depends(role("engineer"))):
    """Re-queue events that failed to reach Flagsmith (e.g. during an outage) and deliver them now."""
    from app.services.events import deliver_pending, retry_failed

    e = _exp(ctx, exp_id)
    n = retry_failed(ctx.db, e.id)
    result = deliver_pending(experiment_id=e.id)
    ctx.audit("experiment.retry_events", "experiment", e.id, requeued=n, **result)
    ctx.db.commit()
    return {"requeued": n, **result}


@router.get("/experiments/{exp_id}/report")
def report(exp_id: str, ctx: Ctx = Depends(current_ctx)):
    e = _exp(ctx, exp_id)
    return {**full_report(ctx.db, e), "last_results_at": e.last_results_at.isoformat() if e.last_results_at else None}


class CompleteIn(BaseModel):
    note: str = ""


@router.post("/experiments/{exp_id}/complete")
def complete(exp_id: str, body: CompleteIn, ctx: Ctx = Depends(role("admin"))):
    """End the native Flagsmith experiment (results freeze) and keep all evidence."""
    e = _exp(ctx, exp_id)
    fs_id = (e.flagsmith or {}).get("experiment_id")
    if fs_id:
        try:
            refresh_results(e.id)
        except Exception:
            pass
        try:
            ManagementClient().complete_experiment(fs_id)
        except Exception as ex:
            raise HTTPException(502, f"Could not complete the Flagsmith experiment: {ex}")
    ctx.db.refresh(e)
    e.status, e.completed_at = "completed", utcnow()
    e.decision = {**(e.decision or {}), "completed_by": ctx.user.id, "note": body.note, "at": utcnow().isoformat()}
    ctx.audit("experiment.complete", "experiment", e.id, note=body.note)
    ctx.db.commit()
    return exp_out(ctx.db, e, detail=True)


@router.get("/experiments/{exp_id}/stream")
async def stream(exp_id: str, ctx: Ctx = Depends(current_ctx)):
    _exp(ctx, exp_id)

    async def gen():
        last = None
        for _ in range(3600):
            with SessionLocal() as db:
                e = db.get(Experiment, exp_id)
                counts = dict(db.execute(select(Trace.status, func.count()).where(Trace.experiment_id == exp_id)
                                         .group_by(Trace.status)).all())
                pending = db.scalar(select(func.count()).select_from(EventOutbox).where(
                    EventOutbox.experiment_id == exp_id, EventOutbox.status == "pending"))
                payload = {"status": e.status, "counts": counts, "processed": sum(counts.values()), "events_pending": pending}
            if payload != last:
                yield {"event": "progress", "data": json.dumps(payload)}
                last = payload
            if payload["status"] not in ("running", "validating", "processing"):
                break
            await asyncio.sleep(1.5)

    return EventSourceResponse(gen())


# ---------------------------------------------------------------- traces

#: Trace fields that reveal which configuration / model / variant produced an output. Roles below engineer
#: (viewer, reviewer) never receive them, so blind review is enforced by the API, not just the UI.
BLIND_TRACE_FIELDS = ("config_id", "variant_key", "deployment_id", "routing", "identity", "latency_ms",
                      "input_tokens", "output_tokens", "cost_usd")
# value: latency_ms / cost_usd events carry exactly the numbers hidden on the trace; last_error is the raw
# Flagsmith delivery error, which can quote the event payload.
BLIND_EVENT_FIELDS = ("value", "value_text", "meta", "feature_name", "identity", "last_error")
BLIND_ERROR = "The request failed. Details are hidden in blind review (they can name the provider or model)."


def _blind_trace(d: dict) -> dict:
    """Null out identifying fields (kept as keys so clients see a stable shape; null = hidden, not zero)."""
    out = {**d, **{k: None for k in BLIND_TRACE_FIELDS}, "config_name": None, "blind": True}
    if "timings" in out:
        out["timings"] = {}  # the model_ms / retry profile identifies the provider
    if out.get("error"):
        out["error"] = BLIND_ERROR  # provider errors quote the provider and model, e.g. "GroqException ... model `x`"
    return out


def _sees_configs(ctx: Ctx) -> bool:
    """Reviewers judge outputs blind (no configuration, model, provider or variant). Every other role, including
    read-only viewers who need experiment analytics, sees which configuration produced a trace."""
    return ctx.membership.role != "reviewer"


def _parse_when(name: str, value: str | None) -> datetime | None:
    s = (value or "").strip()
    if not s:
        return None
    if "T" in s and " " in s:
        s = s.replace(" ", "+")  # an unencoded "+05:30" offset arrives as a space in the query string
    try:
        dt = datetime.fromisoformat(s)
    except ValueError:
        raise HTTPException(400, f"{name} must be an ISO 8601 date or datetime, e.g. 2026-11-27T10:00:00Z")
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def _is_bare_date(value: str | None) -> bool:
    """True for "2026-11-27" (no time part); "2026-11-27 10:00" and "2026-11-27T10:00" are datetimes."""
    try:
        date.fromisoformat((value or "").strip())
        return True
    except ValueError:
        return False


@router.get("/projects/{project_id}/traces")
def list_traces(project_id: str, experiment_id: str | None = None, status: str | None = None, source: str | None = None,
                variant: str | None = None, config_id: str | None = None, model_id: str | None = None,
                since: str | None = None, until: str | None = None, offset: int = 0, limit: int = 50,
                ctx: Ctx = Depends(current_ctx)):
    ctx.project(project_id)
    sees = _sees_configs(ctx)
    if not sees and (variant or config_id or model_id):
        raise HTTPException(403, "Filtering traces by variant, configuration or model requires role engineer or higher "
                                 "(reviewers see traces blind).")
    t_since, t_until = _parse_when("since", since), _parse_when("until", until)
    if t_since and t_until and t_since > t_until:
        raise HTTPException(400, "since must be earlier than until")
    if offset < 0:
        raise HTTPException(400, "offset must be 0 or greater")
    limit = max(1, min(limit, 200))
    q = select(Trace).where(Trace.project_id == project_id)
    if experiment_id:
        q = q.where(Trace.experiment_id == experiment_id)
    if status:
        q = q.where(Trace.status == status)
    if source:
        q = q.where(Trace.source == source)
    if variant:
        q = q.where(Trace.variant_key == variant)
    if config_id:
        q = q.where(Trace.config_id == config_id)
    if model_id:
        q = q.where(Trace.config_id.in_(select(AIConfiguration.id).where(
            AIConfiguration.project_id == project_id, AIConfiguration.model_id == model_id)))
    if t_since:
        q = q.where(Trace.created_at >= t_since)
    if t_until:
        if _is_bare_date(until):  # a bare date means "through the end of that day"
            q = q.where(Trace.created_at < t_until + timedelta(days=1))
        else:
            q = q.where(Trace.created_at <= t_until)
    total = ctx.db.scalar(select(func.count()).select_from(q.subquery()))
    items = ctx.db.scalars(q.order_by(Trace.created_at.desc()).offset(offset).limit(limit))
    light = {"rendered_prompt", "raw_output", "input_payload", "eval_results"}
    if not sees:
        return {"total": total, "blind": True, "items": [_blind_trace(row(t, light)) for t in items]}
    configs = {c.id: c.name for c in ctx.db.scalars(select(AIConfiguration).where(AIConfiguration.project_id == project_id))}
    return {"total": total, "blind": False,
            "items": [{**row(t, light), "config_name": configs.get(t.config_id)} for t in items]}


@router.get("/traces/{trace_id}")
def get_trace(trace_id: str, ctx: Ctx = Depends(current_ctx)):
    t = ctx.db.get(Trace, trace_id)
    if not t:
        raise HTTPException(404, "Trace not found")
    ctx.project(t.project_id)
    events = rows(ctx.db.scalars(select(EventOutbox).where(EventOutbox.trace_id == t.id).order_by(EventOutbox.created_at)))
    if not _sees_configs(ctx):
        # blind: no configuration, model, provider, variant or prompt name, and nothing that identifies them
        # indirectly (latency/cost profile, routing, exposure event values)
        return {**_blind_trace(row(t)), "config": None,
                "events": [{k: v for k, v in e.items() if k not in BLIND_EVENT_FIELDS} for e in events]}
    c = ctx.db.get(AIConfiguration, t.config_id) if t.config_id else None
    return {**row(t), "config": {"id": c.id, "name": c.name, "model": c.model.display_name, "model_id": c.model.model_id,
                                 "provider": c.model.provider.name, "prompt_version": c.prompt_version.version,
                                 "prompt_name": c.prompt_version.template.name} if c else None,
            "blind": False, "events": events}


# ---------------------------------------------------------------- integrations

@router.get("/integrations/flagsmith")
def flagsmith_status(ctx: Ctx = Depends(current_ctx)):
    s = get_settings()
    out: dict[str, Any] = {"api_url": s.flagsmith_api_url, "events_api_url": s.flagsmith_events_api_url,
                           "dashboard_url": s.flagsmith_dashboard_url, "project_id": s.flagsmith_project_id,
                           "environment_key": s.flagsmith_environment_api_key,
                           "self_hosted": "localhost" in s.flagsmith_api_url or "127.0.0.1" in s.flagsmith_api_url,
                           "management_key_configured": bool(s.flagsmith_management_api_key),
                           "server_key_configured": bool(s.flagsmith_server_key)}
    try:
        mc = ManagementClient()
        conns = mc.warehouse_status()
        out["warehouse"] = [{k: c.get(k) for k in ("id", "name", "warehouse_type", "status", "config", "total_events_received",
                                                    "last_event_received_at")} for c in conns]
        out["experiments"] = len(mc.list_experiments())
        out["connected"] = True
    except Exception as e:
        out["connected"] = False
        out["error"] = str(e)[:300]
    return out
