"""Comparisons and evaluation-suite tooling.

* Configuration leaderboard: per-configuration aggregates over every trace, kept strictly separated by
  evidence type. Only traces that Flagsmith assigned inside a randomized experiment count as experiment
  evidence; playground runs (paired, exploratory, never sent to Flagsmith) and gateway traffic outside an
  experiment are reported next to it, never merged into it.
* Experiment side-by-side: summaries of several experiments built from their stored reports
  (``results.full_report``). Flagsmith is not refreshed here; each summary says how old its results are.
* Suite tooling for the suite builder: usage / lock status, backend validation and a dry run of the
  evaluators against a pasted output (no model calls, no webhook calls).
"""

from __future__ import annotations

import re
from collections import Counter, defaultdict
from datetime import timedelta
from typing import Any
from urllib.parse import urlparse

import jsonschema
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import load_only

from app.api.deps import Ctx, current_ctx, role
from app.db import utcnow
from app.models import (AIConfiguration, AIModel, DatasetVersion, EvaluationSuite, Experiment, ExperimentVariant,
                        Trace)
from app.services.evaluators import REGISTRY, EvalContext, run_suite
from app.services.experiments.results import full_report, variant_metrics
from app.services.prompts import parse_output

router = APIRouter()

MAX_EXPERIMENTS = 4
# Experiment statuses whose numbers can still change (anything that is neither a draft nor finished).
IN_PROGRESS = ("validating", "ready", "running", "processing", "paused", "analysing")

EVIDENCE_TYPES: dict[str, dict[str, str]] = {
    "experiment": {
        "label": "Experiment evidence",
        "description": "Inputs that Flagsmith assigned to exactly one variant of a randomized experiment. "
                       "The only evidence suitable for deciding between configurations.",
    },
    "playground": {
        "label": "Playground (paired comparison)",
        "description": "Hand-picked inputs run on several configurations side by side. Exploratory only: "
                       "not randomized, never sent to Flagsmith and never counted as experiment evidence.",
    },
    "gateway": {
        "label": "Gateway traffic",
        "description": "Requests served through the gateway outside an experiment (stable or candidate "
                       "deployment, kill switch, direct calls). Operational data, not a controlled comparison.",
    },
}

NOT_ASSIGNED = ("excluded", "pending")


def _evidence_type(t: Trace) -> str:
    if t.experiment_id and t.variant_key:
        return "experiment"
    if t.source == "playground":
        return "playground"
    if t.source == "gateway":
        return "gateway"
    return "unassigned"  # experiment traces Flagsmith never assigned (assignment errors)


def _metrics(traces: list[Trace]) -> dict[str, Any] | None:
    if not traces:
        return None
    m = variant_metrics(traces)
    q = [t.quality_score for t in traces if t.quality_score is not None]
    known_cost = [t for t in traces if t.cost_usd is not None]
    times = [t.created_at for t in traces if t.created_at is not None]
    m.update({
        "requests": m["n"],
        "quality_n": len(q),
        "cost_known_count": len(known_cost),
        "first_at": min(times).isoformat() if times else None,
        "last_at": max(times).isoformat() if times else None,
        "events": dict(m.get("events") or {}),
    })
    return m


def _config_info(c: AIConfiguration) -> dict[str, Any]:
    pv = c.prompt_version
    return {
        "id": c.id, "name": c.name, "archived": c.archived, "response_format": c.response_format,
        "model": {"id": c.model.id, "display_name": c.model.display_name, "model_id": c.model.model_id,
                  "provider": c.model.provider.name,
                  "priced": c.model.input_cost_per_mtok is not None and c.model.output_cost_per_mtok is not None},
        "prompt": {"id": pv.id, "template_id": pv.template_id, "template_name": pv.template.name, "version": pv.version},
    }


# ---------------------------------------------------------------- configuration leaderboard

@router.get("/projects/{project_id}/comparisons/configs")
def compare_configs(
    project_id: str,
    days: int | None = Query(None, ge=1, le=365, description="Only traces from the last N days"),
    include_archived: bool = True,
    ctx: Ctx = Depends(current_ctx),
):
    ctx.project(project_id)
    db = ctx.db
    configs = {c.id: c for c in db.scalars(select(AIConfiguration).where(AIConfiguration.project_id == project_id)
                                           .order_by(AIConfiguration.created_at))}
    q = (select(Trace).where(Trace.project_id == project_id, Trace.config_id.is_not(None))
         .options(load_only(Trace.id, Trace.config_id, Trace.experiment_id, Trace.variant_key, Trace.source,
                            Trace.routing, Trace.status, Trace.latency_ms, Trace.cost_usd, Trace.quality_score,
                            Trace.input_tokens, Trace.output_tokens, Trace.retries, Trace.judge_calls,
                            Trace.judge_cost_usd, Trace.eval_results, Trace.events_status, Trace.created_at)))
    if days:
        q = q.where(Trace.created_at >= utcnow() - timedelta(days=days))

    grouped: dict[str, dict[str, list[Trace]]] = defaultdict(lambda: defaultdict(list))
    not_assigned: Counter = Counter()
    per_exp: dict[str, Counter] = defaultdict(Counter)
    for t in db.execute(q.execution_options(yield_per=1000)).scalars():
        if t.status in NOT_ASSIGNED:
            not_assigned[t.config_id] += 1
            continue
        kind = _evidence_type(t)
        grouped[t.config_id][kind].append(t)
        if kind == "experiment":
            per_exp[t.config_id][(t.experiment_id, t.variant_key)] += 1

    exp_ids = {eid for c in per_exp.values() for eid, _ in c}
    exps = {e.id: e for e in db.scalars(select(Experiment).where(Experiment.id.in_(exp_ids)))} if exp_ids else {}

    out = []
    totals: Counter = Counter()
    for cid, c in configs.items():
        g = grouped.get(cid, {})
        if c.archived and not include_archived and not g:
            continue
        evidence = {k: _metrics(g.get(k, [])) for k in EVIDENCE_TYPES}
        for k in EVIDENCE_TYPES:
            totals[k] += len(g.get(k, []))
        unassigned = len(g.get("unassigned", []))
        totals["unassigned"] += unassigned
        out.append({
            "config": _config_info(c),
            "evidence": evidence,
            "requests": sum(len(v) for v in g.values()),
            "unassigned_errors": unassigned,
            "not_assigned": not_assigned.get(cid, 0),
            "experiments": [
                {"experiment_id": eid, "name": exps[eid].name if eid in exps else eid,
                 "status": exps[eid].status if eid in exps else None, "variant_key": vk, "requests": n}
                for (eid, vk), n in sorted(per_exp.get(cid, {}).items(), key=lambda kv: -kv[1])
            ],
        })
    return {
        "project_id": project_id,
        "generated_at": utcnow().isoformat(),
        "window_days": days,
        "evidence_types": EVIDENCE_TYPES,
        "totals": dict(totals),
        "configs": out,
        "notes": [
            "Success rate uses every request as the denominator (errors and unknown evaluations count as not passed); "
            "the decided success rate only uses passed + failed.",
            "Unknown evaluations are never counted as passes or failures. Unknown cost is reported separately, never as $0.",
            "Experiment evidence pools every experiment the configuration took part in; compare configurations "
            "within one experiment (side-by-side tab) before making a release decision.",
        ],
    }


# ---------------------------------------------------------------- experiment side-by-side

def _flagsmith_variant(fs: dict[str, Any], key: str) -> dict[str, Any]:
    primary = (fs.get("metrics") or {}).get("success") or {}
    v = (primary.get("variants") or {}).get(key) or {}
    inf = (primary.get("inference") or {}).get(key) or {}
    n, s = v.get("n"), v.get("sum")
    return {
        "exposed": (fs.get("exposed_identities") or {}).get(key),
        "n": n, "conversions": s, "success_rate": (s / n) if n and s is not None else None,
        "lift": inf.get("lift"), "ci_low": inf.get("ci_low"), "ci_high": inf.get("ci_high"),
        "chance_to_win": inf.get("chance_to_win"),
    }


def _experiment_summary(ctx: Ctx, e: Experiment) -> dict[str, Any]:
    db = ctx.db
    rep = full_report(db, e)
    fs = rep["flagsmith"]
    dv = db.get(DatasetVersion, e.dataset_version_id) if e.dataset_version_id else None
    suite = db.get(EvaluationSuite, e.suite_id)
    variants = []
    for v in e.variants:
        variants.append({
            "key": v.key, "name": v.name, "is_control": v.is_control, "allocation": v.allocation,
            "config": _config_info(v.config),
            "metrics": rep["variants"].get(v.key),
            "flagsmith": _flagsmith_variant(fs, v.key),
        })
    return {
        "id": e.id, "name": e.name, "type": e.type, "status": e.status, "mode": e.mode, "hypothesis": e.hypothesis,
        "min_effect": e.min_effect, "guardrails": e.guardrails or {},
        "created_at": e.created_at.isoformat() if e.created_at else None,
        "started_at": e.started_at.isoformat() if e.started_at else None,
        "completed_at": e.completed_at.isoformat() if e.completed_at else None,
        "last_results_at": e.last_results_at.isoformat() if e.last_results_at else None,
        "dataset": {"version_id": dv.id, "dataset_id": dv.dataset_id, "dataset_name": dv.dataset.name,
                    "version": dv.version, "status": dv.status} if dv else None,
        "suite": {"id": suite.id, "name": suite.name} if suite else None,
        "flagsmith": {"as_of": fs.get("as_of"), "is_final": fs.get("is_final"), "srm_p_value": fs.get("srm_p_value"),
                      "last_error_at": fs.get("last_error_at"), "has_results": bool(fs.get("metrics"))},
        "variants": variants,
        "decision": rep["decision"],
        "balance_warnings": (rep.get("balance") or {}).get("warnings", []),
        "outbox": rep["outbox"],
        "totals": rep["totals"],
    }


@router.get("/projects/{project_id}/comparisons/experiments")
def compare_experiments(project_id: str, ids: str = Query(..., description="Comma-separated experiment ids"),
                        ctx: Ctx = Depends(current_ctx)):
    ctx.project(project_id)
    wanted = list(dict.fromkeys(x.strip() for x in ids.split(",") if x.strip()))
    if not wanted:
        raise HTTPException(400, "Pass at least one experiment id in ids, for example ids=exp_a,exp_b")
    if len(wanted) > MAX_EXPERIMENTS:
        raise HTTPException(400, f"Compare at most {MAX_EXPERIMENTS} experiments at a time (got {len(wanted)}).")
    exps = []
    for eid in wanted:
        e = ctx.db.get(Experiment, eid)
        if not e or e.project_id != project_id:
            raise HTTPException(404, f"Experiment {eid} not found in this project")
        exps.append(e)
    summaries = [_experiment_summary(ctx, e) for e in exps]

    warnings: list[str] = []
    datasets = {s["dataset"]["version_id"] if s["dataset"] else None for s in summaries}
    suites = {s["suite"]["id"] if s["suite"] else None for s in summaries}
    if len(summaries) > 1:
        if len(datasets) > 1:
            warnings.append("These experiments ran on different dataset versions (or live traffic): their success "
                            "rates are measured on different inputs and are not directly comparable.")
        if len(suites) > 1:
            warnings.append("These experiments use different evaluation suites: 'success' means something different "
                            "in each one.")
        if len({s["type"] for s in summaries}) > 1:
            warnings.append("These experiments have different types (prompt vs prompt, model vs model, combination).")
    for s in summaries:
        if s["status"] in IN_PROGRESS:
            warnings.append(f'"{s["name"]}" is not completed yet ({s["status"]}): its numbers can still change.')
        elif s["flagsmith"]["has_results"] and s["flagsmith"]["is_final"] is False and s["status"] == "completed":
            warnings.append(f'"{s["name"]}": the stored Flagsmith results are not final.')
        if not s["flagsmith"]["has_results"] and s["status"] != "draft":
            warnings.append(f'"{s["name"]}" has no Flagsmith results stored yet. Refresh it from its experiment page.')

    shared: dict[str, list[dict[str, str]]] = defaultdict(list)
    for s in summaries:
        for v in s["variants"]:
            shared[v["config"]["id"]].append({"experiment_id": s["id"], "variant_key": v["key"]})
    return {
        "experiments": summaries,
        "comparability": {"same_dataset": len(datasets) == 1, "same_suite": len(suites) == 1, "warnings": warnings},
        "shared_configs": {cid: refs for cid, refs in shared.items() if len(refs) > 1},
        "refreshed_flagsmith": False,
        "note": "Built from stored results: Flagsmith is not queried here. Refresh an experiment from its page "
                "to update its statistics. Recommendations are never automatic winner declarations.",
    }


# ---------------------------------------------------------------- suite tooling (builder support)

class SuiteBody(BaseModel):
    name: str = ""
    description: str = ""
    evaluators: list[dict] = Field(default_factory=list)
    policy: dict = Field(default_factory=lambda: {"min_score": 0.0})
    judge_model_id: str | None = None


ID_RE = re.compile(r"^[A-Za-z0-9_.-]{1,60}$")


def _is_num(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def _str_list(v: Any) -> bool:
    return isinstance(v, list) and all(isinstance(x, str) and x.strip() for x in v)


def validate_suite(ctx: Ctx, project_id: str, body: SuiteBody, require_name: bool = True) -> dict[str, Any]:
    errors: list[dict[str, Any]] = []
    warnings: list[dict[str, Any]] = []

    def err(msg: str, ev: str | None = None) -> None:
        errors.append({"evaluator_id": ev, "message": msg})

    def warn(msg: str, ev: str | None = None) -> None:
        warnings.append({"evaluator_id": ev, "message": msg})

    if require_name and not body.name.strip():
        err("Give the suite a name.")
    if not body.evaluators:
        warn("A suite without evaluators passes every output that is produced without an error.")
    min_score = (body.policy or {}).get("min_score", 0.0)
    if min_score is not None and (not _is_num(min_score) or not 0 <= min_score <= 1):
        err("Policy min_score must be a number between 0 and 1.")

    judge = None
    if body.judge_model_id:
        judge = ctx.db.get(AIModel, body.judge_model_id)
        if not judge or judge.workspace_id != ctx.workspace_id:
            err("The judge model was not found in this workspace.")
            judge = None
        elif not judge.enabled:
            err(f"The judge model {judge.display_name} is disabled.")

    ids: set[str] = set()
    weights = 0.0
    needs_ref = []
    for i, ev in enumerate(body.evaluators):
        t = ev.get("type")
        raw_id = ev.get("id")
        if not isinstance(t, str) or t not in REGISTRY:
            err(f"Unknown evaluator type {t!r}.", raw_id if isinstance(raw_id, str) and raw_id else f"#{i + 1}")
            continue
        eid = raw_id if raw_id not in (None, "") else t
        if not isinstance(eid, str) or not ID_RE.match(eid):
            err("Evaluator id may only contain letters, digits, '_', '-' and '.' (max 60).", str(eid))
            eid = str(eid)
        if eid in ids:
            err(f"Duplicate evaluator id {eid!r}. Give each evaluator a unique id.", eid)
        ids.add(eid)
        if "required" in ev and not isinstance(ev["required"], bool):
            err("required must be true or false.", eid)
        w = ev.get("weight", 1.0)
        if not _is_num(w) or w < 0:
            err("weight must be a number of 0 or more.", eid)
        elif t not in ("latency", "cost"):
            weights += float(w)
        cfg = ev.get("config") or {}
        if not isinstance(cfg, dict):
            err("config must be an object.", eid)
            continue
        if REGISTRY[t]["needs_reference"]:
            needs_ref.append(eid)

        def frac(key: str, default: float | None = None) -> None:
            v = cfg.get(key, default)
            if v is not None and (not _is_num(v) or not 0 <= v <= 1):
                err(f"{key} must be a number between 0 and 1.", eid)

        def nonneg(key: str) -> None:
            v = cfg.get(key)
            if v is not None and (not _is_num(v) or v < 0):
                err(f"{key} must be a number of 0 or more.", eid)

        for key in ("output_field", "expected_field"):
            if cfg.get(key) is not None and not isinstance(cfg.get(key), str):
                err(f"{key} must be a dotted path string such as 'invoice.total'.", eid)

        if t == "json_schema":
            schema = cfg.get("schema")
            if schema is None:
                warn("No schema set: the configuration's output schema is used, and the check is skipped when "
                     "there is none.", eid)
            elif not isinstance(schema, dict):
                err("schema must be a JSON object.", eid)
            else:
                try:
                    jsonschema.Draft202012Validator.check_schema(schema)
                except jsonschema.SchemaError as e:
                    err(f"Invalid JSON schema: {e.message}", eid)
        elif t == "field_accuracy":
            fields = cfg.get("fields")
            if fields is not None and not _str_list(fields):
                err("fields must be a list of field paths.", eid)
            crit = cfg.get("critical_fields")
            if crit is not None and not _str_list(crit):
                err("critical_fields must be a list of field paths.", eid)
            elif crit and _str_list(fields) and fields and set(crit) - set(fields):
                err(f"critical_fields not in fields: {', '.join(sorted(set(crit) - set(fields)))}.", eid)
            frac("threshold")
            nonneg("abs_tol")
            nonneg("rel_tol")
            if not fields:
                warn("No fields listed: every key of the expected output is compared.", eid)
        elif t == "numeric_tolerance":
            fields = cfg.get("fields") or ([cfg["field"]] if cfg.get("field") else [])
            if not _str_list(fields) or not fields:
                err("List at least one numeric field to compare.", eid)
            nonneg("abs_tol")
            nonneg("rel_tol")
        elif t == "classification":
            labels = cfg.get("labels")
            if labels is not None and not _str_list(labels):
                err("labels must be a list of non-empty strings.", eid)
            elif labels and len({x.strip().lower() for x in labels}) != len(labels):
                err("labels contain duplicates.", eid)
            elif not labels:
                warn("No allowed labels: any predicted label is compared with the expected one.", eid)
        elif t == "regex":
            pattern = cfg.get("pattern")
            if not pattern or not isinstance(pattern, str):
                err("Set a regular expression pattern.", eid)
            else:
                try:
                    re.compile(pattern)
                except re.error as e:
                    err(f"Invalid regular expression: {e}", eid)
            if "must_match" in cfg and not isinstance(cfg["must_match"], bool):
                err("must_match must be true or false.", eid)
        elif t == "keyword_coverage":
            kws = cfg.get("keywords")
            if kws is not None and kws != [] and not _str_list(kws):
                err("keywords must be a list of non-empty strings.", eid)
            if not kws:
                warn("No keywords: they are read from expected_output.keywords, and the result is unknown when "
                     "a sample has none.", eid)
            frac("threshold")
        elif t == "llm_judge":
            if not body.judge_model_id:
                err("Choose a judge model for the LLM-as-a-judge evaluator.", eid)
            if not str(cfg.get("rubric") or "").strip():
                warn("No rubric: a generic correctness rubric is used. A specific rubric gives more reliable scores.", eid)
            frac("threshold")
        elif t == "webhook":
            url = cfg.get("url")
            if not url or not isinstance(url, str) or not url.startswith("https://"):
                err("The webhook URL must start with https://.", eid)
            elif not urlparse(url).hostname:
                err("The webhook URL has no host name (for example https://example.com/evaluate).", eid)
            to = cfg.get("timeout_s")
            if to is not None and (not _is_num(to) or not 0 < to <= 60):
                err("timeout_s must be between 0 and 60 seconds.", eid)
            warn("The webhook is called once per evaluated output; errors and timeouts count as unknown.", eid)
        elif t == "latency":
            v = cfg.get("max_ms")
            if not _is_num(v) or v <= 0:
                err("Set max_ms to a positive number of milliseconds.", eid)
        elif t == "cost":
            v = cfg.get("max_usd")
            if not _is_num(v) or v < 0:
                err("Set max_usd to a number of 0 or more.", eid)
            warn("Models without pricing produce an unknown cost, so this check is unknown for them.", eid)
        elif t == "human_review":
            if ev.get("required", True):
                warn("A required human review keeps every output 'unknown' until someone reviews it. "
                     "Mark it optional unless every output must be reviewed.", eid)

    if any(ev.get("type") in ("latency", "cost") for ev in body.evaluators) and weights == 0 and body.evaluators:
        warn("Only operational checks (latency, cost) are present: they gate success but never contribute to the "
             "quality score.")
    if needs_ref:
        warn(f"{', '.join(needs_ref)} {'needs' if len(needs_ref) == 1 else 'need'} an expected output on each sample; "
             "samples without one are 'unknown'.")

    if judge:
        clashing = list(ctx.db.scalars(select(AIConfiguration).where(
            AIConfiguration.project_id == project_id, AIConfiguration.model_id == judge.id,
            AIConfiguration.archived.is_(False))))
        if clashing:
            warn(f"The judge model {judge.display_name} is also used by {len(clashing)} configuration(s) in this "
                 f"project ({', '.join(c.name for c in clashing[:4])}). Never use this suite in an experiment that "
                 "compares one of them: a model must not grade its own outputs.")
        if not any(ev.get("type") == "llm_judge" for ev in body.evaluators):
            warn("A judge model is selected but no LLM-as-a-judge evaluator uses it.")
    return {"ok": not errors, "errors": errors, "warnings": warnings}


@router.post("/projects/{project_id}/suites/validate")
def validate_suite_endpoint(project_id: str, body: SuiteBody, ctx: Ctx = Depends(role("engineer"))):
    """Checks a suite definition before it is saved (configs, regexes, schemas, judge model)."""
    ctx.project(project_id)
    return validate_suite(ctx, project_id, body)


@router.get("/projects/{project_id}/suites/usage")
def suites_usage(project_id: str, ctx: Ctx = Depends(current_ctx)):
    """Which experiments use each suite. A suite used by a launched experiment is locked (read-only)."""
    p = ctx.project(project_id)
    suites = list(ctx.db.scalars(select(EvaluationSuite).where(EvaluationSuite.project_id == project_id)))
    exps = list(ctx.db.scalars(select(Experiment).where(Experiment.project_id == project_id)
                               .order_by(Experiment.created_at.desc())))
    by_suite: dict[str, list[Experiment]] = defaultdict(list)
    for e in exps:
        by_suite[e.suite_id].append(e)
    out = {}
    for s in suites:
        used = by_suite.get(s.id, [])
        conflicts = []
        if s.judge_model_id:
            for e in used:
                for v in ctx.db.scalars(select(ExperimentVariant).where(ExperimentVariant.experiment_id == e.id)):
                    if v.config.model_id == s.judge_model_id:
                        conflicts.append({"experiment_id": e.id, "experiment_name": e.name, "variant_key": v.key,
                                          "config_name": v.config.name})
        out[s.id] = {
            "suite_id": s.id,
            "locked": any(e.status != "draft" for e in used),
            "is_default": p.default_suite_id == s.id,
            "experiments": [{"id": e.id, "name": e.name, "status": e.status} for e in used],
            "judge_conflicts": conflicts,
        }
    return out


class DryRunIn(BaseModel):
    suite: SuiteBody
    output_text: str = Field(max_length=200_000)
    response_format: str = "text"
    expected_output: Any = None
    latency_ms: int | None = Field(None, ge=0)
    cost_usd: float | None = Field(None, ge=0)
    output_schema: dict | None = None
    input_text: str | None = Field(None, max_length=200_000)


NOT_RUN_IN_DRY_RUN = {"llm_judge": "the judge model is not called in a dry run",
                      "webhook": "the webhook is not called in a dry run"}


@router.post("/projects/{project_id}/suites/dry-run")
def dry_run(project_id: str, body: DryRunIn, ctx: Ctx = Depends(role("engineer"))):
    """Runs the suite's evaluators on a pasted output. No model, judge or webhook calls are made:
    those evaluators report 'unknown', exactly as they would if the call could not be completed."""
    ctx.project(project_id)
    if body.response_format not in ("text", "json"):
        raise HTTPException(400, "response_format must be text or json")
    v = validate_suite(ctx, project_id, body.suite, require_name=False)
    if v["errors"]:
        raise HTTPException(400, {"message": "Fix the suite before a dry run: " + " ".join(e["message"] for e in v["errors"]),
                                  "errors": [e["message"] for e in v["errors"]]})
    parsed, parse_error = parse_output(body.output_text, body.response_format)
    evaluators = []
    for ev in body.suite.evaluators:
        ev = {**ev, "id": ev.get("id") or ev["type"]}
        if ev["type"] == "webhook":
            ev = {**ev, "type": "human_review", "_original_type": "webhook"}
        evaluators.append(ev)
    ectx = EvalContext(latency_ms=body.latency_ms, cost_usd=body.cost_usd, input_text=body.input_text,
                       output_schema=body.output_schema, judge=None)
    outcome = run_suite(evaluators, body.suite.policy, parsed, body.expected_output, ectx, output_error=parse_error)
    originals = {ev["id"]: ev.get("_original_type", ev["type"]) for ev in evaluators}
    results = []
    for r in outcome.results:
        t = originals.get(r["evaluator_id"], r["type"])
        if t in NOT_RUN_IN_DRY_RUN:
            r = {**r, "type": t, "status": "unknown", "score": None, "details": {"reason": NOT_RUN_IN_DRY_RUN[t]}}
        elif t == "cost" and body.cost_usd is None:
            r = {**r, "details": {**r["details"], "reason": "no cost entered for the dry run"}}
        elif t == "latency" and body.latency_ms is None:
            r = {**r, "details": {**r["details"], "reason": "no latency entered for the dry run"}}
        results.append(r)
    return {
        "parsed_output": parsed, "parse_error": parse_error,
        "results": results, "success": outcome.success, "quality_score": outcome.quality_score,
        "status": "failed" if outcome.success is False else "passed" if outcome.success else "unknown",
        "unknown_evaluations": sum(1 for r in results if r["status"] == "unknown"),
        "needs_review": any(r["details"].get("needs_review") for r in results),
        "warnings": v["warnings"],
        "note": "Dry run: nothing was saved, no model, judge or webhook was called.",
    }

