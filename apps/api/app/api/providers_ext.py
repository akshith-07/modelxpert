"""Model Provider Hub extensions: usage statistics, provider health, bulk model registration, integration summary.

Everything here is computed from recorded traces and the event outbox. Nothing is estimated: a cost that was not
recorded stays unknown (None), and a provider with no recent traffic is reported as idle rather than healthy.
API keys are never returned.
"""

from __future__ import annotations

import time
from datetime import datetime, timedelta
from typing import Any

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import Integer, and_, case, cast, func, not_, or_, select

from app.api.deps import Ctx, current_ctx, role
from app.api.serialize import row
from app.config import get_settings
from app.db import utcnow
from app.models import AIConfiguration, AIModel, Deployment, EventOutbox, Experiment, Project, Provider, Trace
from app.services.flagsmith import ManagementClient

router = APIRouter()

CAPABILITIES = ["text", "vision", "pdf", "audio", "json_mode", "tools", "embeddings"]

# Health thresholds on the share of requests that ended in a model/system error (not evaluation failures).
DEGRADED_ERROR_RATE = 0.05
FAILING_ERROR_RATE = 0.5


# ---------------------------------------------------------------- statistics helpers

def _iso(v) -> str | None:
    return v.isoformat() if v is not None else None


def _model_call():
    """Traces where a model request was actually sent.

    Inputs rejected before the call (input processing failed, image sent to a text-only model) are recorded with
    status "error" but never reached the provider, so they must not count against its health or request totals.
    """
    return or_(
        Trace.status != "error",
        Trace.error.is_(None),
        not_(or_(Trace.error.like("input processing failed:%"), Trace.error == "model does not support image input")),
    )


def _stats_query(group_col, workspace_id: str, since):
    is_error = Trace.status == "error"
    rate_limited = and_(is_error, or_(Trace.error.ilike("%ratelimit%"), Trace.error.ilike("%rate limit%"),
                                      Trace.error.ilike("%429%")))
    ok_latency = case((is_error, None), else_=Trace.latency_ms)
    q = (
        select(
            group_col.label("key"),
            func.count(Trace.id).label("requests"),
            func.sum(cast(is_error, Integer)).label("errors"),
            func.sum(cast(rate_limited, Integer)).label("rate_limited"),
            func.sum(Trace.cost_usd).label("known_cost_usd"),
            func.count(Trace.cost_usd).label("cost_known_requests"),
            func.avg(ok_latency).label("avg_latency_ms"),
            func.percentile_cont(0.95).within_group(ok_latency.asc()).label("p95_latency_ms"),
            func.sum(Trace.input_tokens).label("input_tokens"),
            func.sum(Trace.output_tokens).label("output_tokens"),
            func.sum(Trace.retries).label("retries"),
            func.max(Trace.created_at).label("last_request_at"),
            func.max(case((is_error, Trace.created_at), else_=None)).label("last_error_at"),
        )
        .select_from(Trace)
        .join(AIConfiguration, AIConfiguration.id == Trace.config_id)
        .join(AIModel, AIModel.id == AIConfiguration.model_id)
        .where(AIModel.workspace_id == workspace_id, Trace.status != "pending", _model_call())
        .group_by(group_col)
    )
    if since is not None:
        q = q.where(Trace.created_at >= since)
    return q


def _empty_stats() -> dict[str, Any]:
    return {"requests": 0, "errors": 0, "error_rate": None, "rate_limited": 0, "known_cost_usd": None,
            "cost_known_requests": 0, "cost_unknown_requests": 0, "avg_latency_ms": None, "p95_latency_ms": None,
            "input_tokens": None, "output_tokens": None, "retries": 0, "last_request_at": None, "last_error_at": None,
            "sources": {}}


def _stats_out(r) -> dict[str, Any]:
    requests = int(r.requests or 0)
    errors = int(r.errors or 0)
    known = int(r.cost_known_requests or 0)
    return {
        "requests": requests,
        "errors": errors,
        "error_rate": (errors / requests) if requests else None,
        "rate_limited": int(r.rate_limited or 0),
        "known_cost_usd": float(r.known_cost_usd) if known and r.known_cost_usd is not None else None,
        "cost_known_requests": known,
        "cost_unknown_requests": requests - known,
        "avg_latency_ms": round(float(r.avg_latency_ms), 1) if r.avg_latency_ms is not None else None,
        "p95_latency_ms": round(float(r.p95_latency_ms), 1) if r.p95_latency_ms is not None else None,
        "input_tokens": int(r.input_tokens) if r.input_tokens is not None else None,
        "output_tokens": int(r.output_tokens) if r.output_tokens is not None else None,
        "retries": int(r.retries or 0),
        "last_request_at": _iso(r.last_request_at),
        "last_error_at": _iso(r.last_error_at),
        "sources": {},
    }


def _collect(db, group_col, workspace_id: str, since) -> dict[str, dict[str, Any]]:
    out = {r.key: _stats_out(r) for r in db.execute(_stats_query(group_col, workspace_id, since))}
    src = (
        select(group_col.label("key"), Trace.source, func.count(Trace.id))
        .select_from(Trace)
        .join(AIConfiguration, AIConfiguration.id == Trace.config_id)
        .join(AIModel, AIModel.id == AIConfiguration.model_id)
        .where(AIModel.workspace_id == workspace_id, Trace.status != "pending", _model_call())
        .group_by(group_col, Trace.source)
    )
    if since is not None:
        src = src.where(Trace.created_at >= since)
    for key, source, n in db.execute(src):
        if key in out:
            out[key]["sources"][source] = int(n)
    return out


def _health(p: Provider, s: dict[str, Any]) -> dict[str, Any]:
    """Classify a provider from its recorded traffic and its most recent connection test."""
    last_req = datetime.fromisoformat(s["last_request_at"]) if s["last_request_at"] else None
    test_newer = bool(p.last_test_at and (last_req is None or p.last_test_at > last_req))
    if not p.enabled:
        return {"status": "disabled", "reason": "Provider is disabled. Its models are kept for history."}
    if p.last_test_status == "error" and test_newer:
        return {"status": "failing", "reason": "The most recent connection test failed."}
    if not s["requests"]:
        if p.last_test_status == "ok":
            return {"status": "idle", "reason": "No requests in this window. The last connection test passed."}
        return {"status": "untested", "reason": "No requests in this window and no successful connection test yet."}
    rate = s["error_rate"] or 0.0
    detail = f"{s['errors']} of {s['requests']} requests errored"
    if s["rate_limited"]:
        detail += f" ({s['rate_limited']} rate limited)"
    if rate >= FAILING_ERROR_RATE:
        return {"status": "failing", "reason": detail + "."}
    if rate >= DEGRADED_ERROR_RATE:
        return {"status": "degraded", "reason": detail + "."}
    return {"status": "healthy", "reason": detail + "." if s["errors"] else f"All {s['requests']} requests completed without errors."}


def _since(window_hours: int | None):
    return utcnow() - timedelta(hours=window_hours) if window_hours else None


def _provider(ctx: Ctx, provider_id: str) -> Provider:
    p = ctx.db.get(Provider, provider_id)
    if not p or p.workspace_id != ctx.workspace_id:
        raise HTTPException(404, "Provider not found")
    return p


def _config_counts(ctx: Ctx) -> dict[str, dict[str, int]]:
    q = (select(AIConfiguration.model_id, AIConfiguration.archived, func.count(AIConfiguration.id))
         .join(AIModel, AIModel.id == AIConfiguration.model_id)
         .where(AIModel.workspace_id == ctx.workspace_id)
         .group_by(AIConfiguration.model_id, AIConfiguration.archived))
    out: dict[str, dict[str, int]] = {}
    for mid, archived, n in ctx.db.execute(q):
        d = out.setdefault(mid, {"active": 0, "archived": 0})
        d["archived" if archived else "active"] += int(n)
    return out


# ---------------------------------------------------------------- usage and health

@router.get("/provider-hub/usage")
def provider_usage(
    window_hours: int | None = Query(None, ge=1, le=8760, description="Look-back window in hours. Omit for all time."),
    ctx: Ctx = Depends(current_ctx),
):
    """Per-provider health and per-model usage computed from recorded traces."""
    since = _since(window_hours)
    by_provider = _collect(ctx.db, AIModel.provider_id, ctx.workspace_id, since)
    by_model = _collect(ctx.db, AIModel.id, ctx.workspace_id, since)
    cfg = _config_counts(ctx)
    providers = ctx.db.scalars(select(Provider).where(Provider.workspace_id == ctx.workspace_id).order_by(Provider.created_at)).all()
    models = ctx.db.scalars(select(AIModel).where(AIModel.workspace_id == ctx.workspace_id).order_by(AIModel.created_at)).all()

    prov_out = []
    for p in providers:
        s = by_provider.get(p.id) or _empty_stats()
        prov_out.append({
            "provider_id": p.id, "name": p.name, "kind": p.kind, "enabled": p.enabled,
            "spend_limit_usd": p.spend_limit_usd, "last_test_status": p.last_test_status,
            "last_test_at": _iso(p.last_test_at), "health": _health(p, s), **s,
        })
    model_out = []
    for m in models:
        s = by_model.get(m.id) or _empty_stats()
        model_out.append({"model_id": m.id, "provider_id": m.provider_id, "provider_model_id": m.model_id,
                          "display_name": m.display_name, "enabled": m.enabled,
                          "configurations": cfg.get(m.id, {"active": 0, "archived": 0}), **s})
    return {"window_hours": window_hours, "generated_at": _iso(utcnow()), "providers": prov_out, "models": model_out,
            "notes": ["Error rate counts model or system errors only; evaluation failures are not provider errors.",
                      "Known cost sums only requests whose cost was recorded. Requests without a price stay unknown.",
                      "Latency excludes errored requests. Judge-model calls are not attributed to the judged model."]}


@router.get("/providers/{provider_id}/health")
def provider_health(
    provider_id: str,
    window_hours: int = Query(24, ge=1, le=8760),
    all_time: bool = Query(False, description="Ignore window_hours and use every recorded trace."),
    ctx: Ctx = Depends(current_ctx),
):
    """Health of one provider over a recent window (or all time), with its latest errors."""
    p = _provider(ctx, provider_id)
    since = None if all_time else _since(window_hours)
    s = _collect(ctx.db, AIModel.provider_id, ctx.workspace_id, since).get(p.id) or _empty_stats()
    errors_q = (
        select(Trace.id, Trace.project_id, Trace.source, Trace.error, Trace.created_at, AIModel.id, AIModel.display_name)
        .join(AIConfiguration, AIConfiguration.id == Trace.config_id)
        .join(AIModel, AIModel.id == AIConfiguration.model_id)
        .where(AIModel.provider_id == p.id, AIModel.workspace_id == ctx.workspace_id, Trace.status == "error", _model_call())
        .order_by(Trace.created_at.desc())
        .limit(10)
    )
    if since is not None:
        errors_q = errors_q.where(Trace.created_at >= since)
    recent = [{"trace_id": tid, "project_id": pid, "source": src, "model_id": mid, "model": mname,
               "error": (err or "Unknown error").splitlines()[0][:300], "created_at": _iso(at)}
              for tid, pid, src, err, at, mid, mname in ctx.db.execute(errors_q)]
    return {"provider_id": p.id, "name": p.name, "kind": p.kind, "enabled": p.enabled, "has_key": bool(p.api_key_enc),
            "window_hours": None if all_time else window_hours, "health": _health(p, s), "stats": s, "recent_errors": recent,
            "last_test": {"status": p.last_test_status, "message": p.last_test_message, "at": _iso(p.last_test_at)}}


# ---------------------------------------------------------------- bulk model registration

class HubModelIn(BaseModel):
    model_id: str = Field(min_length=1, max_length=200)
    display_name: str | None = Field(None, max_length=200)
    capabilities: list[str] = Field(default_factory=lambda: ["text"])
    context_window: int | None = Field(None, ge=1, le=100_000_000)
    input_cost_per_mtok: float | None = Field(None, ge=0, le=100_000)
    output_cost_per_mtok: float | None = Field(None, ge=0, le=100_000)
    enabled: bool = True

    @field_validator("model_id")
    @classmethod
    def _strip_id(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("model_id must not be blank")
        if any(c.isspace() for c in v):
            raise ValueError("model_id must not contain whitespace")
        return v

    @field_validator("display_name")
    @classmethod
    def _strip_name(cls, v: str | None) -> str | None:
        return (v or "").strip() or None

    @field_validator("capabilities")
    @classmethod
    def _caps(cls, v: list[str]) -> list[str]:
        unknown = sorted(set(v) - set(CAPABILITIES))
        if unknown:
            raise ValueError(f"unknown capabilities {unknown}; allowed: {CAPABILITIES}")
        caps = [c for c in CAPABILITIES if c in v]
        if not caps:
            raise ValueError("select at least one capability")
        return caps


class BulkModelsIn(BaseModel):
    models: list[HubModelIn] = Field(min_length=1, max_length=200)


@router.post("/providers/{provider_id}/models/bulk")
def add_models(provider_id: str, body: BulkModelsIn, ctx: Ctx = Depends(role("admin"))):
    """Register one or more models on a provider. Existing model ids are skipped, never overwritten."""
    p = _provider(ctx, provider_id)
    existing = set(ctx.db.scalars(select(AIModel.model_id).where(AIModel.provider_id == p.id)))
    created, skipped, seen = [], [], set()
    for item in body.models:
        if item.model_id in existing:
            skipped.append({"model_id": item.model_id, "reason": "already registered on this provider"})
            continue
        if item.model_id in seen:
            skipped.append({"model_id": item.model_id, "reason": "listed more than once"})
            continue
        seen.add(item.model_id)
        m = AIModel(workspace_id=ctx.workspace_id, provider_id=p.id, model_id=item.model_id,
                    display_name=item.display_name or item.model_id, capabilities=item.capabilities,
                    context_window=item.context_window, input_cost_per_mtok=item.input_cost_per_mtok,
                    output_cost_per_mtok=item.output_cost_per_mtok, enabled=item.enabled)
        ctx.db.add(m)
        ctx.db.flush()
        ctx.audit("model.create", "model", m.id, model_id=m.model_id, provider_id=p.id, via="provider_hub")
        created.append(m)
    ctx.db.commit()
    return {"created": [row(m) for m in created], "skipped": skipped}


# ---------------------------------------------------------------- integration summary

_FS_CACHE: dict[str, Any] = {"at": 0.0, "value": None}
_FS_CACHE_TTL_S = 30.0


def _flagsmith_details() -> dict[str, Any]:
    """Read-only Flagsmith details, cached briefly so polling pages do not add load to Flagsmith."""
    now = time.monotonic()
    if _FS_CACHE["value"] is not None and now - _FS_CACHE["at"] < _FS_CACHE_TTL_S:
        return _FS_CACHE["value"]
    value = _read_flagsmith_details()
    _FS_CACHE.update(at=now, value=value)
    return value


def _read_flagsmith_details() -> dict[str, Any]:
    """Best-effort read-only details from Flagsmith: version, project and environment names, flag count."""
    s = get_settings()
    out: dict[str, Any] = {"version": None, "experimentation_enabled": None, "project_name": None,
                           "environment_name": None, "feature_count": None, "errors": []}
    root = s.flagsmith_api_url.rstrip("/")
    if root.endswith("/api/v1"):
        root = root[: -len("/api/v1")]
    try:
        r = httpx.get(f"{root}/version/", timeout=4)
        if r.status_code == 200:
            v = r.json()
            out["version"] = v.get("image_tag") or (v.get("package_versions") or {}).get(".")
            out["experimentation_enabled"] = v.get("experimentation_enabled")
    except Exception as e:  # cloud deployments may not expose /version/
        out["errors"].append(f"version: {str(e)[:120]}")
    if not s.flagsmith_management_api_key:
        out["errors"].append("Management API key is not configured.")
        return out
    try:
        mc = ManagementClient()
        mc.http.timeout = httpx.Timeout(6)
        if s.flagsmith_project_id:
            out["project_name"] = (mc.call("GET", f"/projects/{s.flagsmith_project_id}/") or {}).get("name")
            feats = mc.call("GET", f"/projects/{s.flagsmith_project_id}/features/", params={"page_size": 1})
            if isinstance(feats, dict) and "count" in feats:
                out["feature_count"] = feats["count"]
        if s.flagsmith_environment_api_key:
            out["environment_name"] = (mc.call("GET", f"/environments/{s.flagsmith_environment_api_key}/") or {}).get("name")
    except Exception as e:
        out["errors"].append(str(e)[:300])
    return out


@router.get("/integrations/summary")
def integrations_summary(ctx: Ctx = Depends(current_ctx)):
    """ModelXpert-side view of the integrations: event delivery, Flagsmith-linked flags and provider connections."""
    db = ctx.db
    project_ids = select(Project.id).where(Project.workspace_id == ctx.workspace_id)
    exp_ids = select(Experiment.id).where(Experiment.project_id.in_(project_ids))
    trace_ids = select(Trace.id).where(Trace.project_id.in_(project_ids))
    scope = or_(EventOutbox.experiment_id.in_(exp_ids), EventOutbox.trace_id.in_(trace_ids))

    counts = {st: int(n) for st, n in db.execute(select(EventOutbox.status, func.count(EventOutbox.id)).where(scope)
                                                    .group_by(EventOutbox.status))}
    last_delivered = db.scalar(select(func.max(EventOutbox.delivered_at)).where(scope, EventOutbox.status == "delivered"))
    oldest_pending = db.scalar(select(func.min(EventOutbox.created_at)).where(scope, EventOutbox.status == "pending"))
    last_err = db.execute(select(EventOutbox.last_error, EventOutbox.created_at).where(scope, EventOutbox.last_error.is_not(None))
                          .order_by(EventOutbox.created_at.desc()).limit(1)).first()
    outbox = {"pending": counts.get("pending", 0), "delivered": counts.get("delivered", 0), "failed": counts.get("failed", 0),
              "total": sum(counts.values()), "last_delivered_at": _iso(last_delivered),
              "oldest_pending_at": _iso(oldest_pending),
              "last_error": last_err[0][:300] if last_err else None, "last_error_at": _iso(last_err[1]) if last_err else None}

    flags = []
    pnames = dict(db.execute(select(Project.id, Project.name).where(Project.workspace_id == ctx.workspace_id)).all())
    for e in db.scalars(select(Experiment).where(Experiment.project_id.in_(project_ids)).order_by(Experiment.created_at.desc())):
        fs = e.flagsmith or {}
        if fs.get("feature_name"):
            flags.append({"kind": "experiment", "id": e.id, "name": e.name, "status": e.status, "project_id": e.project_id,
                          "project_name": pnames.get(e.project_id), "feature_name": fs["feature_name"],
                          "flagsmith_experiment_id": fs.get("experiment_id"), "metrics": len(fs.get("metric_ids") or {})})
    for d in db.scalars(select(Deployment).where(Deployment.project_id.in_(project_ids))):
        fs = d.flagsmith or {}
        names = [v for k, v in fs.items() if k.endswith("feature_name") and isinstance(v, str)]
        for n in names:
            flags.append({"kind": "deployment", "id": d.id, "name": pnames.get(d.project_id) or d.project_id, "status": d.status,
                          "project_id": d.project_id, "project_name": pnames.get(d.project_id), "feature_name": n,
                          "flagsmith_experiment_id": None, "metrics": 0})

    providers = db.scalars(select(Provider).where(Provider.workspace_id == ctx.workspace_id)).all()
    mstats = db.execute(select(func.count(AIModel.id), func.sum(cast(AIModel.enabled, Integer)))
                        .where(AIModel.workspace_id == ctx.workspace_id)).one()
    tests: dict[str, int] = {}
    for p in providers:
        k = p.last_test_status or "untested"
        tests[k] = tests.get(k, 0) + 1
    provider_summary = {"total": len(providers), "enabled": sum(1 for p in providers if p.enabled),
                        "with_key": sum(1 for p in providers if p.api_key_enc), "models": int(mstats[0] or 0),
                        "models_enabled": int(mstats[1] or 0), "last_test": tests,
                        "kinds": sorted({p.kind for p in providers})}
    return {"outbox": outbox, "flags": flags, "providers": provider_summary, "flagsmith": _flagsmith_details()}
