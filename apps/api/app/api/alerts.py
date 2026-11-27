"""Alert rules and alert events (health monitoring over traces and Flagsmith event delivery)."""

from __future__ import annotations

import logging
from typing import Literal
from urllib.parse import urlparse

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import func, select

from app.api.deps import Ctx, current_ctx, role
from app.api.serialize import row
from app.db import utcnow
from app.models import ROLES, AlertEvent, AlertRule, AuditLog, User
from app.services import alerts as svc

log = logging.getLogger(__name__)


def _clean_name(v: str | None) -> str | None:
    if v is None:
        return v
    v = v.strip()
    if not v:
        raise ValueError("name cannot be blank")
    return v

router = APIRouter()

Metric = Literal["success_rate", "error_rate", "p95_latency_ms", "avg_cost_usd", "event_delivery_failures",
                 "unknown_cost_rate"]


class RuleIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    metric: Metric
    comparator: Literal["lt", "gt"]
    threshold: float
    window_minutes: int = Field(default=60, ge=1, le=10080)
    min_requests: int = Field(default=20, ge=1, le=1_000_000)
    enabled: bool = True
    webhook_url: str | None = Field(default=None, max_length=500)

    @field_validator("name")
    @classmethod
    def _name(cls, v):
        return _clean_name(v)


class RulePatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    metric: Metric | None = None
    comparator: Literal["lt", "gt"] | None = None
    threshold: float | None = None
    window_minutes: int | None = Field(default=None, ge=1, le=10080)
    min_requests: int | None = Field(default=None, ge=1, le=1_000_000)
    enabled: bool | None = None
    webhook_url: str | None = Field(default=None, max_length=500)

    @field_validator("name")
    @classmethod
    def _name(cls, v):
        return _clean_name(v)


def _check(metric: str, threshold: float, webhook_url: str | None) -> str | None:
    try:
        svc.validate_threshold(metric, threshold)
        if webhook_url is not None and webhook_url.strip():
            return svc.validate_webhook_url(webhook_url)
    except ValueError as e:
        raise HTTPException(400, str(e))
    return None


def _rule(ctx: Ctx, rule_id: str) -> AlertRule:
    r = ctx.db.get(AlertRule, rule_id)
    if not r:
        raise HTTPException(404, "Alert rule not found")
    ctx.project(r.project_id)
    return r


def _event(ctx: Ctx, event_id: str) -> AlertEvent:
    e = ctx.db.get(AlertEvent, event_id)
    if not e:
        raise HTTPException(404, "Alert event not found")
    ctx.project(e.project_id)
    return e


def _mask_webhook(url: str | None) -> str | None:
    """Webhook URLs often carry a secret token in the path or query; only engineers+ see them in full."""
    if not url:
        return url
    p = urlparse(url)
    return f"{p.scheme}://{p.hostname}/…"


def rule_out(ctx: Ctx, r: AlertRule, with_status: bool = True) -> dict:
    d = row(r)
    if ROLES.index(ctx.membership.role) < ROLES.index("engineer"):
        d["webhook_url"] = _mask_webhook(r.webhook_url)
    d["metric_label"] = svc.METRICS.get(r.metric, {}).get("label", r.metric)
    d["unit"] = svc.METRICS.get(r.metric, {}).get("unit")
    active = ctx.db.scalar(select(AlertEvent).where(AlertEvent.rule_id == r.id, AlertEvent.status.in_(svc.ACTIVE_STATUSES))
                           .order_by(AlertEvent.created_at.desc()).limit(1))
    d["active_event"] = row(active) if active else None
    d["event_count"] = ctx.db.scalar(select(func.count()).select_from(AlertEvent).where(AlertEvent.rule_id == r.id))
    if with_status:
        sp = ctx.db.begin_nested()  # a failed metric query must not abort the request's transaction
        try:
            d["current"] = svc.rule_status(ctx.db, r)
            sp.commit()
        except Exception:
            sp.rollback()
            log.exception("alert rule %s: current value failed", r.id)
            d["current"] = {"error": "The current value could not be computed; see the API logs."}
    return d


# ---------------------------------------------------------------- metadata

@router.get("/alert-metrics")
def alert_metrics(ctx: Ctx = Depends(current_ctx)):
    return {"metrics": [{"key": k, **v} for k, v in svc.METRICS.items()], "comparators": svc.COMPARATORS,
            "scheduler": svc.scheduler_state(), "counted_sources": list(svc.COUNTED_SOURCES)}


# ---------------------------------------------------------------- rules

@router.get("/projects/{project_id}/alert-rules")
def list_rules(project_id: str, ctx: Ctx = Depends(current_ctx)):
    ctx.project(project_id)
    rules = ctx.db.scalars(select(AlertRule).where(AlertRule.project_id == project_id).order_by(AlertRule.created_at))
    return [rule_out(ctx, r) for r in rules]


@router.post("/projects/{project_id}/alert-rules")
def create_rule(project_id: str, body: RuleIn, ctx: Ctx = Depends(role("engineer"))):
    ctx.project(project_id)
    url = _check(body.metric, body.threshold, body.webhook_url)
    r = AlertRule(project_id=project_id, **{**body.model_dump(), "name": body.name.strip(), "webhook_url": url})
    ctx.db.add(r)
    ctx.db.flush()
    ctx.audit("alert_rule.create", "alert_rule", r.id, name=r.name, metric=r.metric, comparator=r.comparator,
              threshold=r.threshold, window_minutes=r.window_minutes, min_requests=r.min_requests,
              webhook=bool(url))
    ctx.db.commit()
    return rule_out(ctx, r)


@router.get("/alert-rules/{rule_id}")
def get_rule(rule_id: str, ctx: Ctx = Depends(current_ctx)):
    return rule_out(ctx, _rule(ctx, rule_id))


@router.patch("/alert-rules/{rule_id}")
def update_rule(rule_id: str, body: RulePatch, ctx: Ctx = Depends(role("engineer"))):
    r = _rule(ctx, rule_id)
    changes = body.model_dump(exclude_unset=True)
    if not changes:
        raise HTTPException(400, "Nothing to update")
    for k in ("name", "metric", "comparator", "threshold", "window_minutes", "min_requests", "enabled"):
        if k in changes and changes[k] is None:
            raise HTTPException(400, f"{k} cannot be null")
    metric = changes.get("metric", r.metric)
    threshold = changes.get("threshold", r.threshold)
    if "webhook_url" in changes:
        changes["webhook_url"] = _check(metric, threshold, changes["webhook_url"])
    else:
        _check(metric, threshold, None)
    if "name" in changes:
        changes["name"] = changes["name"].strip()
    before = {k: getattr(r, k) for k in changes}
    for k, v in changes.items():
        setattr(r, k, v)
    ctx.audit("alert_rule.update", "alert_rule", r.id,
              changes={k: {"from": before[k] if k != "webhook_url" else bool(before[k]),
                           "to": v if k != "webhook_url" else bool(v)} for k, v in changes.items()})
    ctx.db.commit()
    return rule_out(ctx, r)


@router.delete("/alert-rules/{rule_id}")
def delete_rule(rule_id: str, ctx: Ctx = Depends(role("engineer"))):
    r = _rule(ctx, rule_id)
    n_events = ctx.db.scalar(select(func.count()).select_from(AlertEvent).where(AlertEvent.rule_id == r.id))
    ctx.audit("alert_rule.delete", "alert_rule", r.id, name=r.name, metric=r.metric, events_deleted=n_events)
    for ev in ctx.db.scalars(select(AlertEvent).where(AlertEvent.rule_id == r.id)):
        ctx.db.delete(ev)
    ctx.db.delete(r)
    ctx.db.commit()
    return {"ok": True, "events_deleted": n_events}


@router.post("/projects/{project_id}/alerts/evaluate")
def evaluate_now(project_id: str, ctx: Ctx = Depends(role("engineer"))):
    """Evaluate this project's enabled rules immediately (the background evaluator also runs every minute)."""
    ctx.project(project_id)
    out = svc.evaluate_alerts(project_id=project_id, wait_for_lock=True)
    fired = [r["event_id"] for r in out["results"] if r.get("fired")]
    ctx.audit("alerts.evaluate", "project", project_id, rules=len(out["results"]), fired=fired)
    ctx.db.commit()
    return out


# ---------------------------------------------------------------- events

def _event_history(ctx: Ctx, ids: list[str]) -> dict[str, list[dict]]:
    if not ids:
        return {}
    logs = ctx.db.scalars(select(AuditLog).where(AuditLog.workspace_id == ctx.workspace_id,
                                                 AuditLog.entity_type == "alert_event", AuditLog.entity_id.in_(ids))
                          .order_by(AuditLog.created_at))
    logs = list(logs)
    actor_ids = {l.actor_id for l in logs if l.actor_id}
    names = {u.id: u.name for u in ctx.db.scalars(select(User).where(User.id.in_(actor_ids)))} if actor_ids else {}
    out: dict[str, list[dict]] = {}
    for l in logs:
        out.setdefault(l.entity_id, []).append({"action": l.action, "at": l.created_at.isoformat(),
                                                "actor": names.get(l.actor_id) if l.actor_id else "system",
                                                "details": l.details})
    return out


@router.get("/projects/{project_id}/alert-events")
def list_events(project_id: str, status: str | None = None, rule_id: str | None = None, offset: int = 0,
                limit: int = 50, ctx: Ctx = Depends(current_ctx)):
    ctx.project(project_id)
    if status in ("", "all"):
        status = None
    if status and status not in ("open", "acknowledged", "resolved", "active"):
        raise HTTPException(400, "status must be open, acknowledged, resolved, active or all")
    if offset < 0 or limit < 1:
        raise HTTPException(400, "offset must be >= 0 and limit >= 1")
    q = select(AlertEvent).where(AlertEvent.project_id == project_id)
    if status == "active":
        q = q.where(AlertEvent.status.in_(svc.ACTIVE_STATUSES))
    elif status:
        q = q.where(AlertEvent.status == status)
    if rule_id:
        q = q.where(AlertEvent.rule_id == rule_id)
    total = ctx.db.scalar(select(func.count()).select_from(q.subquery()))
    items = list(ctx.db.scalars(q.order_by(AlertEvent.created_at.desc()).offset(offset).limit(min(limit, 200))))
    counts = dict(ctx.db.execute(select(AlertEvent.status, func.count()).where(AlertEvent.project_id == project_id)
                                 .group_by(AlertEvent.status)).all())
    rules = {r.id: r for r in ctx.db.scalars(select(AlertRule).where(AlertRule.project_id == project_id))}
    history = _event_history(ctx, [e.id for e in items])
    out = []
    for e in items:
        r = rules.get(e.rule_id)
        out.append({**row(e), "rule_name": r.name if r else None, "metric": r.metric if r else None,
                    "metric_label": svc.METRICS.get(r.metric, {}).get("label") if r else None,
                    "unit": svc.METRICS.get(r.metric, {}).get("unit") if r else None,
                    "threshold": r.threshold if r else None, "comparator": r.comparator if r else None,
                    "history": history.get(e.id, [])})
    return {"total": total, "counts": counts, "items": out}


@router.post("/alert-events/{event_id}/acknowledge")
def acknowledge(event_id: str, ctx: Ctx = Depends(role("engineer"))):
    e = _event(ctx, event_id)
    if e.status != "open":
        raise HTTPException(409, f"Only open alerts can be acknowledged (this one is {e.status}).")
    e.status = "acknowledged"
    ctx.audit("alert_event.acknowledge", "alert_event", e.id, rule_id=e.rule_id)
    ctx.db.commit()
    return row(e)


class ResolveIn(BaseModel):
    note: str = Field(default="", max_length=2000)


@router.post("/alert-events/{event_id}/resolve")
def resolve(event_id: str, body: ResolveIn | None = None, ctx: Ctx = Depends(role("engineer"))):
    e = _event(ctx, event_id)
    if e.status == "resolved":
        raise HTTPException(409, "This alert is already resolved.")
    prev = e.status
    e.status, e.resolved_at = "resolved", utcnow()
    ctx.audit("alert_event.resolve", "alert_event", e.id, rule_id=e.rule_id, previous_status=prev,
              note=(body.note if body else ""))
    ctx.db.commit()
    return row(e)


def startup() -> None:
    svc.start_scheduler()
