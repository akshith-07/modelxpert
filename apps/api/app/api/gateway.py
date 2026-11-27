"""AI Gateway.

Public (API key) endpoints, mounted at the root:
  POST /api/v1/execute   route one request through Flagsmith, make exactly one model call, return the output
  POST /api/v1/events    report an outcome for an earlier request (forwarded to Flagsmith for live experiments)

Signed-in endpoints (under /api):
  GET  /api/projects/{id}/gateway/calls    recent gateway requests with their routing decision and API key
  GET  /api/projects/{id}/gateway/events   recent outcome events
"""

from __future__ import annotations

import hmac
import math
import re
from typing import Any

from fastapi import APIRouter, BackgroundTasks, Depends, Header, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import Ctx, current_ctx
from app.api.serialize import row
from app.db import get_db, utcnow
from app.models import AIConfiguration, ApiKey, Experiment, Project, Trace
from app.models_ext_deployments import GatewayCall, GatewayEvent
from app.security import hash_api_key
from app.services import events as outbox
from app.services.deployments import get_deployment
from app.services.deployments.gateway import GatewayError, request_hash, resolve_route, response_body, run
from app.services.experiments.provision import METRICS, event_names

router = APIRouter()
public_router = APIRouter(prefix="/api/v1", tags=["gateway"])

MAX_TEXT = 100_000
EVENT_RE = re.compile(r"^[a-z][a-z0-9_]{1,62}$")
# metrics the gateway measures itself: clients cannot report them
MEASURED = {"latency_ms", "cost_usd"}
CLIENT_METRICS = {k for k in METRICS if k not in MEASURED}  # success, quality, error


# ---------------------------------------------------------------- auth

def api_key_auth(authorization: str | None = Header(default=None), db: Session = Depends(get_db)) -> tuple[ApiKey, Project]:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(401, "Missing API key. Send 'Authorization: Bearer mx_...' with a project API key.",
                            headers={"WWW-Authenticate": "Bearer"})
    raw = authorization.split(" ", 1)[1].strip()
    if not raw.startswith("mx_") or len(raw) < 20:
        raise HTTPException(401, "Malformed API key: project API keys start with 'mx_'.", headers={"WWW-Authenticate": "Bearer"})
    digest = hash_api_key(raw)
    key = next((k for k in db.scalars(select(ApiKey).where(ApiKey.prefix == raw[:10]))
                if hmac.compare_digest(k.key_hash, digest)), None)
    if key is None:
        raise HTTPException(401, "Invalid API key.", headers={"WWW-Authenticate": "Bearer"})
    if key.revoked:
        raise HTTPException(401, "This API key has been revoked.", headers={"WWW-Authenticate": "Bearer"})
    project = db.get(Project, key.project_id)
    if project is None:
        raise HTTPException(401, "The project for this API key no longer exists.")
    key.last_used_at = utcnow()
    db.commit()
    return key, project


# ---------------------------------------------------------------- execute

Scalar = str | int | float | bool


class ExecuteIn(BaseModel):
    project: str | None = Field(default=None, description="Optional project id or slug; must match the API key's project")
    identity: str = Field(min_length=1, max_length=200, description="Stable id of the end user / tenant / request subject")
    input: str | dict[str, Any]
    metadata: dict[str, Any] = Field(default_factory=dict)
    traits: dict[str, Scalar | None] = Field(default_factory=dict, description="Flagsmith traits, used by segment releases")


def _normalise_input(value: str | dict[str, Any]) -> dict[str, Any]:
    if isinstance(value, str):
        if not value.strip():
            raise HTTPException(422, "input must not be empty")
        if len(value) > MAX_TEXT:
            raise HTTPException(413, f"input is limited to {MAX_TEXT} characters")
        return {"type": "text", "text": value}
    if not value:
        raise HTTPException(422, "input must not be empty")
    if "type" not in value:
        if "text" in value:
            value = {"type": "text", **value}
        else:
            value = {"type": "structured", "structured_data": value}
    if len(str(value)) > MAX_TEXT * 2:
        raise HTTPException(413, "input is too large")
    return value


def _check_finite(value: Any, where: str, depth: int = 0) -> None:
    """JSON parsing accepts NaN / Infinity, which Postgres JSON columns and JSON responses reject. Refuse them up front,
    before any model call is made."""
    if depth > 32:
        raise HTTPException(422, f"{where} is nested too deeply")
    if isinstance(value, float) and not math.isfinite(value):
        raise HTTPException(422, f"{where} contains a non-finite number (NaN or Infinity)")
    if isinstance(value, dict):
        for k, v in value.items():
            _check_finite(v, where, depth + 1)
    elif isinstance(value, (list, tuple)):
        for v in value:
            _check_finite(v, where, depth + 1)


def _check_body(body: ExecuteIn, project: Project) -> None:
    _check_finite(body.input, "input")
    _check_finite(body.metadata, "metadata")
    _check_finite(body.traits, "traits")
    if body.project and body.project not in (project.id, project.slug):
        raise HTTPException(403, f"This API key belongs to project {project.slug!r}, not {body.project!r}.")
    if len(body.metadata) > 50 or len(str(body.metadata)) > 20_000:
        raise HTTPException(413, "metadata is limited to 50 keys and 20 000 characters")
    if len(body.traits) > 20:
        raise HTTPException(422, "At most 20 traits")
    for k in body.traits:
        if not re.fullmatch(r"[A-Za-z0-9_.\-]{1,100}", k):
            raise HTTPException(422, f"Invalid trait name {k!r}")


def _replay(db: Session, project: Project, idem: str, req_hash: str) -> dict | None:
    t = db.scalar(select(Trace).where(Trace.project_id == project.id, Trace.idempotency_key == idem))
    if t is None:
        return None
    call = db.scalar(select(GatewayCall).where(GatewayCall.trace_id == t.id))
    if call is not None and call.request_hash != req_hash:
        raise HTTPException(409, "This Idempotency-Key was already used with a different request body.")
    cfg = db.get(AIConfiguration, t.config_id) if t.config_id else None
    return response_body(t, call, cfg, replay=True)


@public_router.post("/execute")
def execute_request(body: ExecuteIn, background: BackgroundTasks,
                    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
                    auth: tuple[ApiKey, Project] = Depends(api_key_auth), db: Session = Depends(get_db)):
    """Route through Flagsmith, execute exactly one model call with the immutable configuration, record a trace."""
    key, project = auth
    _check_body(body, project)
    if idempotency_key is not None:
        idempotency_key = idempotency_key.strip()
        if not idempotency_key or len(idempotency_key) > 200:
            raise HTTPException(422, "Idempotency-Key must be 1-200 characters")
    inp = _normalise_input(body.input)
    traits = {k: v for k, v in body.traits.items() if v is not None}
    req_hash = request_hash(body.identity, inp, body.metadata, traits)
    if idempotency_key:
        replay = _replay(db, project, idempotency_key, req_hash)
        if replay is not None:
            return replay

    dep = get_deployment(db, project)
    if dep is None:
        raise HTTPException(409, "No deployment exists for this project yet. Approve a full release in the Deployment "
                                 "Center before sending production traffic.")
    try:
        route = resolve_route(db, project, dep, body.identity, traits)
        trace, call, ex = run(db, project, dep, route, identity=body.identity, inp=inp, metadata=body.metadata,
                              api_key_id=key.id, idem_key=idempotency_key, req_hash=req_hash)
    except GatewayError as e:
        db.rollback()
        return JSONResponse(status_code=e.status, content={"detail": e.message, **e.extra})

    # failed executions are not cached for idempotency, so the client can retry with the same key
    if idempotency_key and trace.status != "error":
        trace.idempotency_key = idempotency_key
    try:
        db.commit()
    except IntegrityError:  # a concurrent request with the same Idempotency-Key won the race
        db.rollback()
        replay = _replay(db, project, idempotency_key or "", req_hash)
        if replay is not None:
            return replay
        raise HTTPException(409, "Concurrent request with the same Idempotency-Key")
    if trace.experiment_id:
        background.add_task(outbox.deliver_pending, experiment_id=trace.experiment_id)
    cfg = db.get(AIConfiguration, trace.config_id)
    out = response_body(trace, call, cfg, replay=False)
    if trace.status == "error":
        return JSONResponse(status_code=502, content=out)
    return out


# ---------------------------------------------------------------- events

class EventIn(BaseModel):
    request_id: str = Field(min_length=1, max_length=40)
    event: str = Field(min_length=2, max_length=63)
    value: float | None = None  # finiteness checked in report_event
    metadata: dict[str, Any] = Field(default_factory=dict)


# outcome the gateway already sent to Flagsmith for a live-experiment trace, per client metric
def _auto_reported(t: Trace, name: str) -> bool:
    if name == "success":
        return t.success is True
    if name == "quality":
        return t.quality_score is not None
    if name == "error":
        return t.status == "error"
    return False


@public_router.post("/events")
def report_event(body: EventIn, background: BackgroundTasks, auth: tuple[ApiKey, Project] = Depends(api_key_auth),
                 db: Session = Depends(get_db)):
    """Record a business outcome (conversion, thumbs up, resolved, ...) for an earlier gateway request."""
    key, project = auth
    name = body.event.strip().lower()
    if not EVENT_RE.fullmatch(name):
        raise HTTPException(422, "event must be 2-63 characters: lowercase letters, digits and '_', starting with a letter")
    if name in MEASURED:
        raise HTTPException(422, f"'{name}' is measured by the gateway itself and cannot be reported.")
    _check_finite(body.value, "value")
    _check_finite(body.metadata, "metadata")
    if len(str(body.metadata)) > 5000:
        raise HTTPException(413, "metadata is limited to 5000 characters")
    t = db.get(Trace, body.request_id)
    if t is None or t.project_id != project.id or t.source != "gateway":
        raise HTTPException(404, "Unknown request_id for this project's gateway.")
    if name == "quality" and (body.value is None or not 0 <= body.value <= 1):
        raise HTTPException(422, "quality needs a value between 0 and 1")
    # experiment metrics are counted once per request: a repeat would inflate conversions and skew means
    if name in CLIENT_METRICS and db.scalar(select(GatewayEvent.id).where(GatewayEvent.trace_id == t.id,
                                                                          GatewayEvent.event == name)):
        raise HTTPException(409, f"'{name}' was already reported for request {t.id}.")

    exp = db.get(Experiment, t.experiment_id) if t.experiment_id else None
    note = None
    if name in CLIENT_METRICS and exp is not None:
        fs_name = event_names(exp)[name]
    else:
        fs_name = f"mx_{project.slug}_{name}"
    value = body.value if name not in ("success", "error") else None
    ev = GatewayEvent(project_id=project.id, trace_id=t.id, api_key_id=key.id, identity=t.identity or "",
                      event=name, flagsmith_event=fs_name, value=value, experiment_id=exp.id if exp else None,
                      meta=body.metadata, forwarded=False, created_at=utcnow())
    if exp is not None and name in CLIENT_METRICS and _auto_reported(t, name):
        note = (f"The gateway already sent '{name}' to Flagsmith from this request's evaluation: stored in ModelXpert "
                "only, so the experiment does not count it twice.")
    elif exp is not None and exp.status == "running":
        row_ = outbox.enqueue(db, identity=t.identity or "", event=fs_name, value=value, trace_id=t.id,
                              experiment_id=exp.id, metadata={**body.metadata, "channel": "gateway_event"})
        db.flush()
        ev.outbox_id, ev.forwarded = row_.id, True
        t.events_status = "pending"
    elif exp is not None:
        note = f"Experiment is {exp.status}: stored in ModelXpert only, not sent to Flagsmith."
    else:
        note = "Request was not part of a live experiment: stored in ModelXpert only."
    ev.note = note
    db.add(ev)
    db.commit()
    if ev.forwarded:
        background.add_task(outbox.deliver_pending, experiment_id=exp.id)
    return {"accepted": True, "event_id": ev.id, "request_id": t.id, "identity": t.identity, "event": name,
            "flagsmith_event": fs_name, "forwarded_to_flagsmith": ev.forwarded, "experiment_id": ev.experiment_id,
            "note": note}


# ---------------------------------------------------------------- signed-in views

@router.get("/projects/{project_id}/gateway/calls")
def recent_calls(project_id: str, limit: int = 50, offset: int = 0, routing: str | None = None,
                 ctx: Ctx = Depends(current_ctx)):
    ctx.project(project_id)
    q = (select(Trace, GatewayCall).outerjoin(GatewayCall, GatewayCall.trace_id == Trace.id)
         .where(Trace.project_id == project_id, Trace.source == "gateway"))
    if routing:
        q = q.where(Trace.routing == routing)
    items = ctx.db.execute(q.order_by(Trace.created_at.desc()).offset(max(0, offset)).limit(max(1, min(limit, 200)))).all()
    keys = {k.id: k for k in ctx.db.scalars(select(ApiKey).where(ApiKey.project_id == project_id))}
    configs = {c.id: c for c in ctx.db.scalars(select(AIConfiguration).where(AIConfiguration.project_id == project_id))}
    out = []
    for t, c in items:
        k = keys.get(c.api_key_id) if c else None
        cfg = configs.get(t.config_id)
        out.append({
            "request_id": t.id, "created_at": t.created_at.isoformat() if t.created_at else None, "status": t.status,
            "identity": t.identity, "routing": t.routing, "variant": t.variant_key, "experiment_id": t.experiment_id,
            "configuration_id": t.config_id, "configuration_name": cfg.name if cfg else None,
            "model": cfg.model.display_name if cfg else None, "latency_ms": t.latency_ms, "cost_usd": t.cost_usd,
            "input_tokens": t.input_tokens, "output_tokens": t.output_tokens, "error": t.error,
            "events_status": t.events_status, "idempotency_key": t.idempotency_key,
            "api_key": {"id": k.id, "name": k.name, "prefix": k.prefix} if k else None,
            "routing_details": c.routing if c else None,
        })
    return out


@router.get("/projects/{project_id}/gateway/events")
def recent_events(project_id: str, limit: int = 50, ctx: Ctx = Depends(current_ctx)):
    ctx.project(project_id)
    evs = ctx.db.scalars(select(GatewayEvent).where(GatewayEvent.project_id == project_id)
                         .order_by(GatewayEvent.created_at.desc()).limit(max(1, min(limit, 200))))
    return [row(e) for e in evs]
