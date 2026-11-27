"""Workspace overview dashboard, workspace settings and environment information.

Every number returned here is aggregated from stored rows (traces, experiments, deployments, alerts).
Nothing is estimated: unknown cost stays unknown (None) and unknown evaluations are reported separately,
never folded into passes or failures. The overview never calls Flagsmith or a model provider.
"""

from __future__ import annotations

import platform
import sys
from time import monotonic
from datetime import UTC, date, datetime, time, timedelta
from typing import Any
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import and_, func, select
from sqlalchemy.orm import Session

from app.api.deps import Ctx, current_ctx, role
from app.api.serialize import row
from app.config import get_settings
from app.db import utcnow
from app.models import (AIConfiguration, AIModel, AlertEvent, AlertRule, ApiKey, Deployment, Experiment,
                        ExperimentVariant, Membership, Project, Provider, ReleaseRequest, Sample, Trace, Workspace)

router = APIRouter()

ACTIVE_STATUSES = ("validating", "running", "processing", "paused", "analysing")
# Statuses where no model call produced a billable response, so a missing cost is not "unknown spend".
NO_CALL_STATUSES = ("error", "excluded", "pending")
MAX_RECOMMENDATIONS = 10


# ---------------------------------------------------------------- helpers

def _scope(ctx: Ctx, project_id: str | None) -> tuple[list[str], dict[str, str]]:
    """Project ids (and names) the request may see: one project, or every project in the workspace."""
    if project_id:
        p = ctx.project(project_id)
        return [p.id], {p.id: p.name}
    ps = ctx.db.execute(select(Project.id, Project.name).where(Project.workspace_id == ctx.workspace_id)).all()
    return [p.id for p in ps], {p.id: p.name for p in ps}


def _ratio(a: int | float | None, b: int | float | None) -> float | None:
    return (a / b) if (a is not None and b) else None


def _rel_delta(cur: float | None, prev: float | None) -> float | None:
    """Relative change (0.25 = +25%). None when there is no meaningful baseline."""
    if cur is None or prev is None or prev == 0:
        return None
    return cur / prev - 1


def _abs_delta(cur: float | None, prev: float | None) -> float | None:
    """Absolute change, used for rates (0.03 = +3 percentage points)."""
    if cur is None or prev is None:
        return None
    return cur - prev


def _period_kpis(db: Session, pids: list[str], start: datetime, end: datetime) -> dict[str, Any]:
    in_period = and_(Trace.project_id.in_(pids), Trace.created_at >= start, Trace.created_at < end)
    cost_known = Trace.cost_usd.is_not(None)
    cost_unknown = and_(Trace.cost_usd.is_(None), Trace.status.not_in(NO_CALL_STATUSES))
    lat_ok = and_(Trace.latency_ms.is_not(None), Trace.status != "error")
    r = db.execute(select(
        func.count(),
        func.count().filter(Trace.status == "passed"),
        func.count().filter(Trace.status == "failed"),
        func.count().filter(Trace.status == "error"),
        func.count().filter(Trace.status == "unknown"),
        func.count().filter(Trace.status == "pending"),
        func.sum(Trace.cost_usd).filter(cost_known),
        func.count().filter(cost_known),
        func.count().filter(cost_unknown),
        func.sum(Trace.judge_cost_usd),
        func.avg(Trace.latency_ms).filter(lat_ok),
        func.percentile_cont(0.95).within_group(Trace.latency_ms).filter(lat_ok),
        func.sum(Trace.input_tokens),
        func.sum(Trace.output_tokens),
    ).where(in_period)).one()
    (n, passed, failed, errors, unknown, pending, spend, n_cost_known, n_cost_unknown, judge_spend,
     lat_avg, lat_p95, tok_in, tok_out) = r
    return {
        "requests": n, "passed": passed, "failed": failed, "errors": errors, "unknown": unknown, "pending": pending,
        "decided": passed + failed,
        # task success = passed / (passed + failed); unknown evaluations and errors are not decided outcomes
        "success_rate": _ratio(passed, passed + failed),
        "error_rate": _ratio(errors, n),
        "spend_usd": float(spend) if n_cost_known else None,
        "cost_known_count": n_cost_known,
        "cost_unknown_count": n_cost_unknown,
        "judge_spend_usd": float(judge_spend) if judge_spend is not None else None,
        "latency_avg_ms": float(lat_avg) if lat_avg is not None else None,
        "latency_p95_ms": float(lat_p95) if lat_p95 is not None else None,
        "input_tokens": int(tok_in or 0), "output_tokens": int(tok_out or 0),
    }


def _deltas(cur: dict[str, Any], prev: dict[str, Any]) -> dict[str, Any]:
    return {
        "requests": _rel_delta(cur["requests"], prev["requests"]),
        "success_rate": _abs_delta(cur["success_rate"], prev["success_rate"]),
        "error_rate": _abs_delta(cur["error_rate"], prev["error_rate"]),
        # spend is only comparable when every request in both periods has a known cost
        "spend_usd": (_rel_delta(cur["spend_usd"], prev["spend_usd"])
                      if not cur["cost_unknown_count"] and not prev["cost_unknown_count"] else None),
        "latency_avg_ms": _rel_delta(cur["latency_avg_ms"], prev["latency_avg_ms"]),
        "latency_p95_ms": _rel_delta(cur["latency_p95_ms"], prev["latency_p95_ms"]),
    }


def _series(db: Session, pids: list[str], start: datetime, end: datetime, days: int) -> list[dict[str, Any]]:
    day = func.date_trunc("day", func.timezone("UTC", Trace.created_at)).label("day")
    q = (select(
        day,
        func.count(),
        func.count().filter(Trace.status == "passed"),
        func.count().filter(Trace.status == "failed"),
        func.count().filter(Trace.status == "error"),
        func.count().filter(Trace.status == "unknown"),
        func.sum(Trace.cost_usd),
        func.count().filter(Trace.cost_usd.is_not(None)),
        func.count().filter(and_(Trace.cost_usd.is_(None), Trace.status.not_in(NO_CALL_STATUSES))),
        func.avg(Trace.latency_ms).filter(and_(Trace.latency_ms.is_not(None), Trace.status != "error")),
    ).where(Trace.project_id.in_(pids), Trace.created_at >= start, Trace.created_at < end).group_by(day))
    by_day: dict[date, tuple] = {r[0].date(): r[1:] for r in db.execute(q).all()}
    out = []
    for i in range(days):
        d = start.date() + timedelta(days=i)
        n, passed, failed, errors, unknown, cost, n_known, n_unknown, lat = by_day.get(d, (0, 0, 0, 0, 0, None, 0, 0, None))
        out.append({
            "date": d.isoformat(), "requests": n, "successful": passed, "failed": failed, "errors": errors,
            "unknown": unknown, "success_rate": _ratio(passed, passed + failed), "error_rate": _ratio(errors, n),
            "spend_usd": float(cost) if n_known else None, "cost_unknown_count": n_unknown,
            "latency_avg_ms": float(lat) if lat is not None else None,
        })
    return out


def _usage(db: Session, pids: list[str], start: datetime, end: datetime) -> dict[str, Any]:
    in_period = and_(Trace.project_id.in_(pids), Trace.created_at >= start, Trace.created_at < end)
    lat_ok = and_(Trace.latency_ms.is_not(None), Trace.status != "error")
    q = (select(
        Provider.id, Provider.name, Provider.kind, AIModel.id, AIModel.display_name, AIModel.model_id,
        func.count(),
        func.count().filter(Trace.status == "passed"),
        func.count().filter(Trace.status == "failed"),
        func.count().filter(Trace.status == "error"),
        func.sum(Trace.cost_usd),
        func.count().filter(Trace.cost_usd.is_not(None)),
        func.count().filter(and_(Trace.cost_usd.is_(None), Trace.status.not_in(NO_CALL_STATUSES))),
        func.sum(Trace.latency_ms).filter(lat_ok), func.count().filter(lat_ok),
        func.sum(Trace.input_tokens), func.sum(Trace.output_tokens),
    ).select_from(Trace)
        .join(AIConfiguration, AIConfiguration.id == Trace.config_id)
        .join(AIModel, AIModel.id == AIConfiguration.model_id)
        .join(Provider, Provider.id == AIModel.provider_id)
        .where(in_period)
        .group_by(Provider.id, Provider.name, Provider.kind, AIModel.id, AIModel.display_name, AIModel.model_id))
    models = []
    for (prv_id, prv_name, prv_kind, mdl_id, mdl_name, mdl_ident, n, passed, failed, errors, cost, n_known,
         n_unknown, lat_sum, lat_n, tin, tout) in db.execute(q).all():
        models.append({
            "provider_id": prv_id, "provider": prv_name, "provider_kind": prv_kind,
            "model_id": mdl_id, "model": mdl_name, "model_identifier": mdl_ident,
            "requests": n, "passed": passed, "failed": failed, "errors": errors,
            "success_rate": _ratio(passed, passed + failed), "error_rate": _ratio(errors, n),
            "spend_usd": float(cost) if n_known else None, "cost_known_count": n_known, "cost_unknown_count": n_unknown,
            "latency_avg_ms": float(lat_sum) / lat_n if lat_n else None,
            "input_tokens": int(tin or 0), "output_tokens": int(tout or 0),
            "_lat_sum": float(lat_sum or 0), "_lat_n": lat_n,
        })
    models.sort(key=lambda m: m["requests"], reverse=True)

    providers: dict[str, dict[str, Any]] = {}
    for m in models:
        p = providers.setdefault(m["provider_id"], {
            "provider_id": m["provider_id"], "provider": m["provider"], "provider_kind": m["provider_kind"],
            "requests": 0, "spend_usd": None, "cost_unknown_count": 0, "_lat_sum": 0.0, "_lat_n": 0, "models": 0})
        p["requests"] += m["requests"]
        p["models"] += 1
        p["cost_unknown_count"] += m["cost_unknown_count"]
        if m["spend_usd"] is not None:
            p["spend_usd"] = (p["spend_usd"] or 0.0) + m["spend_usd"]
        p["_lat_sum"] += m.pop("_lat_sum")
        p["_lat_n"] += m.pop("_lat_n")
    prov_out = []
    for p in providers.values():
        lat_n = p.pop("_lat_n")
        lat_sum = p.pop("_lat_sum")
        p["latency_avg_ms"] = lat_sum / lat_n if lat_n else None
        prov_out.append(p)
    prov_out.sort(key=lambda p: p["requests"], reverse=True)

    unattributed = db.scalar(select(func.count()).select_from(Trace).where(in_period, Trace.config_id.is_(None))) or 0

    by_source = []
    for src, n, cost, n_known, n_unknown in db.execute(select(
            Trace.source, func.count(), func.sum(Trace.cost_usd), func.count().filter(Trace.cost_usd.is_not(None)),
            func.count().filter(and_(Trace.cost_usd.is_(None), Trace.status.not_in(NO_CALL_STATUSES))))
            .where(in_period).group_by(Trace.source)).all():
        by_source.append({"source": src, "requests": n, "spend_usd": float(cost) if n_known else None,
                          "cost_known_count": n_known, "cost_unknown_count": n_unknown})
    by_source.sort(key=lambda s: s["requests"], reverse=True)
    return {"models": models, "providers": prov_out, "by_source": by_source, "unattributed_requests": unattributed}


def _top_errors(db: Session, pids: list[str], start: datetime, end: datetime) -> list[dict[str, Any]]:
    msg = func.left(func.coalesce(Trace.error, "Unspecified error"), 160).label("msg")
    q = (select(msg, func.count(), func.max(Trace.created_at))
         .where(Trace.project_id.in_(pids), Trace.created_at >= start, Trace.created_at < end, Trace.status == "error")
         .group_by(msg).order_by(func.count().desc()).limit(5))
    return [{"message": m, "count": n, "last_seen": last.isoformat() if last else None} for m, n, last in db.execute(q).all()]


def _active_experiments(db: Session, pids: list[str], names: dict[str, str]) -> list[dict[str, Any]]:
    exps = list(db.scalars(select(Experiment).where(Experiment.project_id.in_(pids), Experiment.status.in_(ACTIVE_STATUSES))
                           .order_by(Experiment.started_at.desc().nulls_last(), Experiment.created_at.desc())))
    if not exps:
        return []
    ids = [e.id for e in exps]
    counts: dict[str, dict[str, int]] = {}
    for exp_id, status, n in db.execute(select(Trace.experiment_id, Trace.status, func.count())
                                        .where(Trace.experiment_id.in_(ids)).group_by(Trace.experiment_id, Trace.status)).all():
        counts.setdefault(exp_id, {})[status] = n
    dv_ids = {e.dataset_version_id for e in exps if e.dataset_version_id}
    sizes = dict(db.execute(select(Sample.dataset_version_id, func.count()).where(Sample.dataset_version_id.in_(dv_ids))
                            .group_by(Sample.dataset_version_id)).all()) if dv_ids else {}
    n_variants = dict(db.execute(select(ExperimentVariant.experiment_id, func.count())
                                 .where(ExperimentVariant.experiment_id.in_(ids)).group_by(ExperimentVariant.experiment_id)).all())
    out = []
    for e in exps:
        by_status = counts.get(e.id, {})
        processed = sum(by_status.values())
        total = sizes.get(e.dataset_version_id) if e.dataset_version_id else None
        if total is not None and e.sample_target:
            total = min(total, e.sample_target)
        passed, failed = by_status.get("passed", 0), by_status.get("failed", 0)
        out.append({
            "id": e.id, "name": e.name, "type": e.type, "mode": e.mode, "status": e.status,
            "project_id": e.project_id, "project_name": names.get(e.project_id),
            "variants": n_variants.get(e.id, 0), "started_at": e.started_at.isoformat() if e.started_at else None,
            "processed": processed, "total": total, "progress": _ratio(processed, total) if total else None,
            "by_status": by_status, "success_rate": _ratio(passed, passed + failed),
        })
    return out


def _deployments(db: Session, pids: list[str], names: dict[str, str]) -> dict[str, Any]:
    deps = list(db.scalars(select(Deployment).where(Deployment.project_id.in_(pids))))
    cfg_ids = {c for d in deps for c in (d.stable_config_id, d.candidate_config_id) if c}
    cfgs = {c.id: c for c in db.scalars(select(AIConfiguration).where(AIConfiguration.id.in_(cfg_ids)))} if cfg_ids else {}

    def cfg(cid: str | None) -> dict[str, Any] | None:
        c = cfgs.get(cid) if cid else None
        return {"id": c.id, "name": c.name, "model": c.model.display_name, "provider": c.model.provider.name} if c else None

    pending = dict(db.execute(select(ReleaseRequest.project_id, func.count())
                              .where(ReleaseRequest.project_id.in_(pids), ReleaseRequest.status == "pending")
                              .group_by(ReleaseRequest.project_id)).all())
    items = [{
        "id": d.id, "project_id": d.project_id, "project_name": names.get(d.project_id), "status": d.status,
        "strategy": d.strategy, "candidate_pct": d.candidate_pct, "kill_switch": d.kill_switch, "enabled": d.enabled,
        "stable": cfg(d.stable_config_id), "candidate": cfg(d.candidate_config_id),
        "pending_releases": pending.get(d.project_id, 0),
        "updated_at": d.updated_at.isoformat() if d.updated_at else None,
    } for d in sorted(deps, key=lambda d: d.updated_at or d.created_at, reverse=True)]
    by_status: dict[str, int] = {}
    for d in deps:
        by_status[d.status] = by_status.get(d.status, 0) + 1
    return {
        "total": len(deps), "by_status": by_status,
        "kill_switches_on": sum(1 for d in deps if d.kill_switch),
        "projects_without_deployment": len(set(pids) - {d.project_id for d in deps}),
        "pending_release_requests": sum(pending.values()),
        "items": items,
    }


def _recent_requests(db: Session, pids: list[str], names: dict[str, str]) -> list[dict[str, Any]]:
    q = (select(Trace, AIConfiguration.name, AIModel.display_name, Provider.name)
         .outerjoin(AIConfiguration, AIConfiguration.id == Trace.config_id)
         .outerjoin(AIModel, AIModel.id == AIConfiguration.model_id)
         .outerjoin(Provider, Provider.id == AIModel.provider_id)
         .where(Trace.project_id.in_(pids)).order_by(Trace.created_at.desc()).limit(10))
    return [{
        "id": t.id, "created_at": t.created_at.isoformat() if t.created_at else None, "source": t.source,
        "routing": t.routing, "status": t.status, "variant_key": t.variant_key, "experiment_id": t.experiment_id,
        "project_id": t.project_id, "project_name": names.get(t.project_id),
        "config_id": t.config_id, "config_name": cname, "model": mname, "provider": pname,
        "latency_ms": t.latency_ms, "cost_usd": t.cost_usd, "quality_score": t.quality_score,
        "error": (t.error or "")[:200] or None,
    } for t, cname, mname, pname in db.execute(q).all()]


def _alerts(db: Session, pids: list[str], names: dict[str, str]) -> dict[str, Any]:
    q = (select(AlertEvent, AlertRule.name, AlertRule.metric, AlertRule.comparator, AlertRule.threshold)
         .join(AlertRule, AlertRule.id == AlertEvent.rule_id)
         .where(AlertEvent.project_id.in_(pids), AlertEvent.status.in_(("open", "acknowledged")))
         .order_by(AlertEvent.created_at.desc()))
    rows_ = db.execute(q.limit(10)).all()
    counts = dict(db.execute(select(AlertEvent.status, func.count())
                             .where(AlertEvent.project_id.in_(pids), AlertEvent.status.in_(("open", "acknowledged")))
                             .group_by(AlertEvent.status)).all())
    return {
        "open": counts.get("open", 0), "acknowledged": counts.get("acknowledged", 0),
        "items": [{**row(a), "rule_name": name, "metric": metric, "comparator": comp, "threshold": thr,
                   "project_name": names.get(a.project_id)} for a, name, metric, comp, thr in rows_],
    }


_DECISION_CACHE: dict[tuple[str, str | None, int], tuple[float, dict[str, Any]]] = {}
DECISION_TTL_S = 60.0


def _decision(db: Session, e: Experiment, full_report) -> dict[str, Any]:
    """The experiment's decision label, cached briefly: building a full report reads every trace of the experiment."""
    from app.services.experiments.results import flagsmith_summary

    if not flagsmith_summary(e).get("metrics"):
        # same outcome the decision layer reaches without Flagsmith results, without loading the traces;
        # event delivery problems are still surfaced because they explain why no results exist yet
        from app.services.events import outbox_stats

        ob = outbox_stats(db, e.id)
        issues = []
        if ob.get("pending"):
            issues.append(f"{ob['pending']} events are still waiting to reach Flagsmith.")
        if ob.get("failed"):
            issues.append(f"{ob['failed']} events failed to reach Flagsmith.")
        return {"recommendation": "continue", "label": "No Flagsmith results yet",
                "reasons": ["Refresh results on the experiment once events have been delivered.", *issues],
                "integrity_issues": issues, "best_variant": None, "best_chance_to_win": None}
    n = db.scalar(select(func.count()).select_from(Trace).where(Trace.experiment_id == e.id)) or 0
    key = (e.id, e.last_results_at.isoformat() if e.last_results_at else None, n)
    hit = _DECISION_CACHE.get(key)
    if hit and monotonic() - hit[0] < DECISION_TTL_S:
        return hit[1]
    d = full_report(db, e)["decision"]
    if len(_DECISION_CACHE) > 200:
        _DECISION_CACHE.clear()
    _DECISION_CACHE[key] = (monotonic(), d)
    return d


def _recommendations(db: Session, pids: list[str], names: dict[str, str]) -> list[dict[str, Any]]:
    """Decision labels for experiments awaiting analysis. Uses stored Flagsmith results only (no network)."""
    from app.services.experiments.results import full_report

    exps = list(db.scalars(select(Experiment).where(Experiment.project_id.in_(pids), Experiment.status == "analysing")
                           .order_by(Experiment.last_results_at.desc().nulls_last(), Experiment.created_at.desc())
                           .limit(MAX_RECOMMENDATIONS)))
    out = []
    for e in exps:
        item: dict[str, Any] = {
            "experiment_id": e.id, "name": e.name, "type": e.type, "project_id": e.project_id,
            "project_name": names.get(e.project_id),
            "last_results_at": e.last_results_at.isoformat() if e.last_results_at else None,
        }
        try:
            d = _decision(db, e, full_report)
            item.update({"recommendation": d.get("recommendation"), "label": d.get("label"),
                         "best_variant": d.get("best_variant"), "best_chance_to_win": d.get("best_chance_to_win"),
                         "reasons": (d.get("reasons") or [])[:3],
                         "integrity_issues": len(d.get("integrity_issues") or []),
                         "requires_human_approval": True})
        except Exception as ex:  # one malformed report must not break the dashboard
            item.update({"recommendation": None, "label": "Report unavailable", "reasons": [f"Could not build report: {ex}"[:300]],
                         "requires_human_approval": True})
        out.append(item)
    return out


# ---------------------------------------------------------------- overview

@router.get("/overview")
def overview(days: int = Query(7, ge=1, le=90, description="Length of the reporting period in days (UTC calendar days)"),
             project_id: str | None = Query(None, description="Limit to one project; omit for the whole workspace"),
             ctx: Ctx = Depends(current_ctx)):
    pids, names = _scope(ctx, project_id)
    now = utcnow()
    # current period: the last `days` UTC calendar days up to now (today is partial)
    start = datetime.combine(now.date() - timedelta(days=days - 1), time.min, tzinfo=UTC)
    # previous period: the same elapsed span shifted back by `days`, so partial days compare like-for-like
    prev_start, prev_end = start - timedelta(days=days), now - timedelta(days=days)
    period = {"days": days, "start": start.isoformat(), "end": now.isoformat(), "timezone": "UTC",
              "previous_start": prev_start.isoformat(), "previous_end": prev_end.isoformat()}
    base = {"period": period, "scope": {"project_id": project_id, "projects": len(pids),
                                        "project_name": names.get(project_id) if project_id else None}}
    if not pids:
        empty = _period_kpis(ctx.db, ["__none__"], start, now)
        return {**base, "kpis": empty, "previous": empty, "deltas": _deltas(empty, empty),
                "series": _series(ctx.db, ["__none__"], start, now + timedelta(seconds=1), days),
                "usage": {"models": [], "providers": [], "by_source": [], "unattributed_requests": 0},
                "top_errors": [], "active_experiments": [], "deployments": _deployments(ctx.db, [], {}),
                "recent_requests": [], "alerts": {"open": 0, "acknowledged": 0, "items": []}, "recommendations": [],
                "totals": {"requests_all_time": 0, "experiments": 0}}

    cur = _period_kpis(ctx.db, pids, start, now + timedelta(seconds=1))
    prev = _period_kpis(ctx.db, pids, prev_start, prev_end)
    totals = {
        "requests_all_time": ctx.db.scalar(select(func.count()).select_from(Trace).where(Trace.project_id.in_(pids))) or 0,
        "experiments": ctx.db.scalar(select(func.count()).select_from(Experiment).where(Experiment.project_id.in_(pids))) or 0,
        "experiments_by_status": dict(ctx.db.execute(select(Experiment.status, func.count())
                                                     .where(Experiment.project_id.in_(pids)).group_by(Experiment.status)).all()),
    }
    return {
        **base,
        "kpis": cur, "previous": prev, "deltas": _deltas(cur, prev),
        "series": _series(ctx.db, pids, start, now + timedelta(seconds=1), days),
        "usage": _usage(ctx.db, pids, start, now + timedelta(seconds=1)),
        "top_errors": _top_errors(ctx.db, pids, start, now + timedelta(seconds=1)),
        "active_experiments": _active_experiments(ctx.db, pids, names),
        "deployments": _deployments(ctx.db, pids, names),
        "recent_requests": _recent_requests(ctx.db, pids, names),
        "alerts": _alerts(ctx.db, pids, names),
        "recommendations": _recommendations(ctx.db, pids, names),
        "totals": totals,
    }


# ---------------------------------------------------------------- workspace settings

class WorkspaceIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)

    @field_validator("name")
    @classmethod
    def _strip(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("Workspace name cannot be blank")
        return v


def _workspace_out(ctx: Ctx, ws: Workspace) -> dict[str, Any]:
    pids = list(ctx.db.scalars(select(Project.id).where(Project.workspace_id == ws.id)))
    return {
        **row(ws), "your_role": ctx.membership.role,
        "members": ctx.db.scalar(select(func.count()).select_from(Membership).where(Membership.workspace_id == ws.id)) or 0,
        "projects": len(pids),
        "providers": ctx.db.scalar(select(func.count()).select_from(Provider).where(Provider.workspace_id == ws.id)) or 0,
        "models": ctx.db.scalar(select(func.count()).select_from(AIModel).where(AIModel.workspace_id == ws.id)) or 0,
        "active_api_keys": (ctx.db.scalar(select(func.count()).select_from(ApiKey)
                                          .where(ApiKey.project_id.in_(pids), ApiKey.revoked.is_(False))) or 0) if pids else 0,
    }


@router.get("/workspace")
def get_workspace(ctx: Ctx = Depends(current_ctx)):
    ws = ctx.db.get(Workspace, ctx.workspace_id)
    if not ws:
        raise HTTPException(404, "Workspace not found")
    return _workspace_out(ctx, ws)


@router.patch("/workspace")
def update_workspace(body: WorkspaceIn, ctx: Ctx = Depends(role("admin"))):
    ws = ctx.db.get(Workspace, ctx.workspace_id)
    if not ws:
        raise HTTPException(404, "Workspace not found")
    old = ws.name
    if body.name == old:
        return _workspace_out(ctx, ws)
    ws.name = body.name
    ctx.audit("workspace.update", "workspace", ws.id, name={"from": old, "to": body.name})
    ctx.db.commit()
    return _workspace_out(ctx, ws)


# ---------------------------------------------------------------- environment information

def _safe_url(url: str | None) -> str | None:
    """Show scheme, host, port and path of a URL without any credentials."""
    if not url:
        return None
    try:
        u = urlsplit(url)
        host = u.hostname or ""
        port = f":{u.port}" if u.port else ""
        scheme = u.scheme.split("+")[0]
        return f"{scheme}://{host}{port}{u.path}"
    except ValueError:
        return None


@router.get("/settings/environment")
def environment(ctx: Ctx = Depends(role("engineer"))):
    s = get_settings()
    from app.main import app as fastapi_app

    fs_local = any(h in s.flagsmith_api_url for h in ("localhost", "127.0.0.1"))
    return {
        "api": {"name": fastapi_app.title, "version": fastapi_app.version, "python": sys.version.split()[0],
                "platform": platform.system(), "server_time": utcnow().isoformat()},
        "web_origin": s.web_origin,
        "database": {"url": _safe_url(s.database_url), "dialect": s.database_url.split(":", 1)[0].split("+")[0]},
        "queue": {"url": _safe_url(s.redis_url)},
        "security": {"encryption_key_configured": bool(s.encryption_key),
                     "default_secret_key": s.secret_key == "dev-secret-change-me",
                     "session_ttl_hours": s.access_token_ttl_hours},
        "flagsmith": {"api_url": s.flagsmith_api_url, "events_api_url": s.flagsmith_events_api_url,
                      "dashboard_url": s.flagsmith_dashboard_url, "organisation_id": s.flagsmith_organisation_id,
                      "project_id": s.flagsmith_project_id, "self_hosted": fs_local,
                      "environment_key_configured": bool(s.flagsmith_environment_api_key),
                      "server_key_configured": bool(s.flagsmith_server_key),
                      "management_key_configured": bool(s.flagsmith_management_api_key)},
        "provider_keys": {k: bool(getattr(s, f"{k}_api_key")) for k in ("groq", "xai", "gemini", "openai")},
    }


# ---------------------------------------------------------------- JSON schema check (project input/output schemas)

class SchemaCheckIn(BaseModel):
    schema_: Any = Field(alias="schema")


@router.post("/projects/schema-check")
def schema_check(body: SchemaCheckIn, ctx: Ctx = Depends(current_ctx)):
    """Validate that a document is a well-formed JSON Schema before it is saved on a project."""
    from jsonschema import exceptions as js_exc
    from jsonschema import validators

    sch = body.schema_
    if not isinstance(sch, dict):
        raise HTTPException(400, "A JSON Schema must be a JSON object, for example {\"type\": \"object\"}.")
    cls = validators.validator_for(sch, default=validators.Draft202012Validator)
    try:
        cls.check_schema(sch)
    except js_exc.SchemaError as e:
        path = "/".join(str(p) for p in e.absolute_path) or "(root)"
        return {"valid": False, "error": e.message, "path": path, "draft": cls.__name__}
    warnings = []
    if "type" not in sch and "properties" not in sch and "$ref" not in sch and not any(k in sch for k in ("anyOf", "oneOf", "allOf")):
        warnings.append("The schema does not constrain anything (no type, properties or combinators).")
    return {"valid": True, "draft": cls.__name__, "warnings": warnings}
