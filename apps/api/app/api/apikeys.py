"""Project API keys for the AI Gateway. The full key is shown once, at creation; only its SHA-256 hash and a short
prefix are stored."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import func, select

from app.api.deps import Ctx, current_ctx, role
from app.db import utcnow
from app.models import ApiKey, AuditLog, User
from app.models_ext_deployments import GatewayCall
from app.security import generate_api_key

router = APIRouter()

MAX_ACTIVE_KEYS = 20


class KeyIn(BaseModel):
    name: str = Field(min_length=1, max_length=100)


def _out(ctx: Ctx, keys: list[ApiKey]) -> list[dict]:
    ids = [k.id for k in keys]
    if not ids:
        return []
    calls = dict(ctx.db.execute(select(GatewayCall.api_key_id, func.count()).where(GatewayCall.api_key_id.in_(ids))
                                .group_by(GatewayCall.api_key_id)).all())
    logs = list(ctx.db.scalars(select(AuditLog).where(AuditLog.entity_type == "api_key", AuditLog.entity_id.in_(ids),
                                                      AuditLog.workspace_id == ctx.workspace_id)))
    creators: dict[str, str | None] = {}
    revokers: dict[str, dict] = {}
    actor_ids = {log.actor_id for log in logs if log.actor_id}
    names = {u.id: u.name for u in ctx.db.scalars(select(User).where(User.id.in_(actor_ids)))} if actor_ids else {}
    for log in logs:
        if log.action == "api_key.create":
            creators[log.entity_id] = names.get(log.actor_id)
        elif log.action == "api_key.revoke":
            revokers[log.entity_id] = {"by": names.get(log.actor_id), "at": log.created_at.isoformat() if log.created_at else None}
    return [{
        "id": k.id, "project_id": k.project_id, "name": k.name, "prefix": k.prefix, "revoked": k.revoked,
        "created_at": k.created_at.isoformat() if k.created_at else None,
        "last_used_at": k.last_used_at.isoformat() if k.last_used_at else None,
        "requests": calls.get(k.id, 0), "created_by": creators.get(k.id),
        "revoked_by": (revokers.get(k.id) or {}).get("by"), "revoked_at": (revokers.get(k.id) or {}).get("at"),
    } for k in keys]


@router.get("/projects/{project_id}/api-keys")
def list_keys(project_id: str, ctx: Ctx = Depends(current_ctx)):
    ctx.project(project_id)
    keys = list(ctx.db.scalars(select(ApiKey).where(ApiKey.project_id == project_id)
                               .order_by(ApiKey.revoked, ApiKey.created_at.desc())))
    return _out(ctx, keys)


@router.post("/projects/{project_id}/api-keys")
def create_key(project_id: str, body: KeyIn, ctx: Ctx = Depends(role("admin"))):
    """Admins create keys: a key can spend model budget in production."""
    p = ctx.project(project_id)
    name = body.name.strip()
    if not name:
        raise HTTPException(422, "Name must not be blank")
    active = ctx.db.scalar(select(func.count()).select_from(ApiKey).where(ApiKey.project_id == p.id, ApiKey.revoked.is_(False)))
    if active >= MAX_ACTIVE_KEYS:
        raise HTTPException(409, f"This project already has {MAX_ACTIVE_KEYS} active keys. Revoke unused keys first.")
    if ctx.db.scalar(select(ApiKey.id).where(ApiKey.project_id == p.id, ApiKey.revoked.is_(False),
                                             func.lower(ApiKey.name) == name.lower())):
        raise HTTPException(409, f"An active key named {name!r} already exists in this project.")
    full, prefix, digest = generate_api_key()
    k = ApiKey(project_id=p.id, name=name, prefix=prefix, key_hash=digest, revoked=False, created_at=utcnow())
    ctx.db.add(k)
    ctx.db.flush()
    ctx.audit("api_key.create", "api_key", k.id, project_id=p.id, name=name, prefix=prefix)
    ctx.db.commit()
    return {**_out(ctx, [k])[0], "key": full,
            "warning": "Copy this key now. It is not stored and cannot be shown again."}


@router.delete("/api-keys/{key_id}")
def revoke_key(key_id: str, ctx: Ctx = Depends(role("engineer"))):
    """Engineers can revoke (for example a leaked key); creating keys needs an admin."""
    k = ctx.db.get(ApiKey, key_id)
    if not k:
        raise HTTPException(404, "API key not found")
    ctx.project(k.project_id)
    if k.revoked:
        raise HTTPException(409, "This key is already revoked.")
    k.revoked = True
    ctx.audit("api_key.revoke", "api_key", k.id, project_id=k.project_id, name=k.name, prefix=k.prefix)
    ctx.db.commit()
    return _out(ctx, [k])[0]
