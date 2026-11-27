"""Auth, workspace, team, projects, audit log."""

from __future__ import annotations

import math
import re
from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from jsonschema import Draft202012Validator
from jsonschema.exceptions import SchemaError
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.api.deps import COOKIE, Ctx, current_ctx, role
from app.api.serialize import row
from app.db import get_db
from app.models import ROLES, AuditLog, EvaluationSuite, Experiment, Membership, Project, Trace, User, Workspace
from app.security import create_token, hash_password, verify_password

router = APIRouter()

Email = Field(pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$", max_length=320)


class RegisterIn(BaseModel):
    email: str = Email
    name: str = Field(min_length=1, max_length=200)
    password: str = Field(min_length=8)
    workspace_name: str = "My Workspace"


class LoginIn(BaseModel):
    email: str = Email
    password: str


def _set_cookie(resp: Response, user_id: str) -> str:
    token = create_token(user_id)
    resp.set_cookie(COOKIE, token, httponly=True, samesite="lax", max_age=72 * 3600)
    return token


@router.post("/auth/register")
def register(body: RegisterIn, resp: Response, db: Session = Depends(get_db)):
    if db.scalar(select(User).where(func.lower(User.email) == body.email.lower())):
        raise HTTPException(409, "An account with this email already exists")
    user = User(email=body.email.lower(), name=body.name, password_hash=hash_password(body.password))
    ws = Workspace(name=body.workspace_name)
    db.add_all([user, ws])
    db.flush()
    db.add(Membership(workspace_id=ws.id, user_id=user.id, role="owner"))
    db.add(AuditLog(workspace_id=ws.id, actor_id=user.id, action="workspace.create", entity_type="workspace", entity_id=ws.id))
    db.commit()
    return {"token": _set_cookie(resp, user.id), "user": row(user, {"password_hash"}), "workspace": row(ws)}


@router.post("/auth/login")
def login(body: LoginIn, resp: Response, db: Session = Depends(get_db)):
    user = db.scalar(select(User).where(func.lower(User.email) == body.email.lower()))
    if not user or not verify_password(body.password, user.password_hash):
        raise HTTPException(401, "Invalid email or password")
    return {"token": _set_cookie(resp, user.id), "user": row(user, {"password_hash"})}


@router.post("/auth/logout")
def logout(resp: Response):
    resp.delete_cookie(COOKIE)
    return {"ok": True}


@router.get("/me")
def me(ctx: Ctx = Depends(current_ctx)):
    workspaces = ctx.db.execute(select(Workspace, Membership.role).join(Membership, Membership.workspace_id == Workspace.id)
                                .where(Membership.user_id == ctx.user.id)).all()
    return {"user": row(ctx.user, {"password_hash"}), "role": ctx.membership.role, "workspace_id": ctx.workspace_id,
            "workspaces": [{**row(w), "role": r} for w, r in workspaces]}


# ---------------------------------------------------------------- team

class MemberIn(BaseModel):
    email: str = Email
    name: str = "Teammate"
    role: str = "engineer"
    password: str | None = Field(default=None, min_length=8)


@router.get("/team")
def team(ctx: Ctx = Depends(current_ctx)):
    ms = ctx.db.scalars(select(Membership).where(Membership.workspace_id == ctx.workspace_id))
    return [{**row(m), "user": row(m.user, {"password_hash"})} for m in ms]


@router.post("/team")
def add_member(body: MemberIn, ctx: Ctx = Depends(role("admin"))):
    if body.role not in ROLES or (body.role == "owner" and ctx.membership.role != "owner"):
        raise HTTPException(400, "Invalid role")
    user = ctx.db.scalar(select(User).where(func.lower(User.email) == body.email.lower()))
    if not user:
        if not body.password:
            raise HTTPException(400, "New users need an initial password")
        user = User(email=body.email.lower(), name=body.name, password_hash=hash_password(body.password))
        ctx.db.add(user)
        ctx.db.flush()
    if ctx.db.scalar(select(Membership).where(Membership.workspace_id == ctx.workspace_id, Membership.user_id == user.id)):
        raise HTTPException(409, "Already a member")
    m = Membership(workspace_id=ctx.workspace_id, user_id=user.id, role=body.role)
    ctx.db.add(m)
    ctx.audit("team.add", "membership", user.id, role=body.role)
    ctx.db.commit()
    return row(m)


class RoleIn(BaseModel):
    role: str


def _role_holders(ctx: Ctx, roles: tuple[str, ...], exclude_id: str) -> int:
    """Members of this workspace (other than `exclude_id`) holding one of `roles`. Rows are locked so two
    concurrent demotions cannot both pass the check."""
    ids = ctx.db.scalars(select(Membership.id).where(Membership.workspace_id == ctx.workspace_id,
                                                     Membership.role.in_(roles), Membership.id != exclude_id)
                         .with_for_update()).all()
    return len(ids)


def check_role_change(current: str, new: str | None, other_owners: int, other_admins_or_owners: int) -> str | None:
    """Why changing a member from `current` to `new` (None = removing them) is not allowed, or None if it is.
    The workspace must always keep at least one owner and at least one admin-or-owner."""
    if current == "owner" and new != "owner" and other_owners == 0:
        return ("The last owner cannot be removed" if new is None
                else "The last owner cannot be demoted. Make another member an owner first.")
    if current in ("admin", "owner") and new not in ("admin", "owner") and other_admins_or_owners == 0:
        return "The workspace must keep at least one admin or owner."
    return None


@router.patch("/team/{membership_id}")
def change_role(membership_id: str, body: RoleIn, ctx: Ctx = Depends(role("admin"))):
    m = ctx.db.get(Membership, membership_id)
    if not m or m.workspace_id != ctx.workspace_id:
        raise HTTPException(404, "Not found")
    if body.role not in ROLES:
        raise HTTPException(400, f"Invalid role {body.role!r}. Use one of: {', '.join(ROLES)}.")
    if m.role == "owner" or body.role == "owner":
        ctx.require("owner")
    if m.role != body.role:
        reason = check_role_change(m.role, body.role, _role_holders(ctx, ("owner",), m.id),
                                   _role_holders(ctx, ("admin", "owner"), m.id))
        if reason:
            raise HTTPException(400, reason)
    m.role = body.role
    ctx.audit("team.role", "membership", m.user_id, role=body.role)
    ctx.db.commit()
    return row(m)


@router.delete("/team/{membership_id}")
def remove_member(membership_id: str, ctx: Ctx = Depends(role("admin"))):
    m = ctx.db.get(Membership, membership_id)
    if not m or m.workspace_id != ctx.workspace_id:
        raise HTTPException(404, "Not found")
    if m.role == "owner":
        ctx.require("owner")
    reason = check_role_change(m.role, None, _role_holders(ctx, ("owner",), m.id),
                               _role_holders(ctx, ("admin", "owner"), m.id))
    if reason:
        raise HTTPException(400, reason)
    ctx.db.delete(m)
    ctx.audit("team.remove", "membership", m.user_id)
    ctx.db.commit()
    return {"ok": True}


# ---------------------------------------------------------------- projects

TASK_TYPES = ("extraction", "classification", "generation", "summarization", "qa", "other")


class ProjectIn(BaseModel):
    name: str
    description: str = ""
    task_type: str = "generation"
    input_schema: dict | None = None
    output_schema: dict | None = None
    budget_usd: float | None = None
    data_retention_days: int | None = None
    store_payloads: bool = True
    default_suite_id: str | None = None


class ProjectPatch(BaseModel):
    """Partial update: only the fields that are sent are changed."""
    name: str | None = None
    description: str | None = None
    task_type: str | None = None
    input_schema: dict | None = None
    output_schema: dict | None = None
    budget_usd: float | None = None
    data_retention_days: int | None = None
    store_payloads: bool | None = None
    default_suite_id: str | None = None


MAX_RETENTION_DAYS = 3650  # same limit as the project form; larger values would also overflow the integer column


def _has_non_finite(v: Any) -> bool:
    """True if a parsed JSON value contains NaN/Infinity (Python's json accepts them, Postgres JSON does not)."""
    if isinstance(v, float):
        return not math.isfinite(v)
    if isinstance(v, dict):
        return any(_has_non_finite(x) for x in v.values())
    if isinstance(v, list):
        return any(_has_non_finite(x) for x in v)
    return False


def validate_project_fields(data: dict[str, Any]) -> dict[str, Any]:
    """Check and normalise the project fields present in `data` (400 with a clear message on bad input).
    `default_suite_id` ownership is checked separately because it needs the database."""
    out = dict(data)
    if "name" in out:
        name = (out["name"] or "").strip()
        if not name:
            raise HTTPException(400, "Project name cannot be blank.")
        if len(name) > 200:
            raise HTTPException(400, "Project name must be at most 200 characters.")
        out["name"] = name
    if "description" in out:
        out["description"] = out["description"] or ""
    if "task_type" in out and out["task_type"] not in TASK_TYPES:
        got = "cannot be null" if out["task_type"] is None else f"{out['task_type']!r} is not valid"
        raise HTTPException(400, f"task_type {got}. Use one of: {', '.join(TASK_TYPES)}.")
    if "store_payloads" in out and out["store_payloads"] is None:
        raise HTTPException(400, "store_payloads must be true or false.")
    if out.get("budget_usd") is not None:
        b = out["budget_usd"]
        if not math.isfinite(b) or b < 0:
            raise HTTPException(400, "budget_usd must be a number >= 0 (or null for no budget).")
    if out.get("data_retention_days") is not None and not 1 <= out["data_retention_days"] <= MAX_RETENTION_DAYS:
        raise HTTPException(400, f"data_retention_days must be between 1 and {MAX_RETENTION_DAYS} "
                                 "(or null to keep data indefinitely).")
    for key in ("input_schema", "output_schema"):
        if out.get(key) is not None:
            if _has_non_finite(out[key]):
                raise HTTPException(400, f"{key} contains NaN or Infinity, which is not valid JSON.")
            try:
                Draft202012Validator.check_schema(out[key])
            except SchemaError as e:
                where = "/".join(str(x) for x in e.path) or "(root)"
                raise HTTPException(400, f"{key} is not a valid JSON Schema at {where}: {e.message}") from None
    return out


def _check_default_suite(ctx: Ctx, project_id: str | None, suite_id: str | None) -> None:
    if suite_id is None:
        return
    if project_id is None:
        raise HTTPException(400, "default_suite_id must be null when creating a project; "
                                 "create an evaluation suite in the project first, then set it as the default.")
    s = ctx.db.get(EvaluationSuite, suite_id)
    if not s or s.project_id != project_id:
        raise HTTPException(400, "default_suite_id must be an evaluation suite of this project.")


def slugify(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", s.lower()).strip("_")[:40] or "project"


@router.get("/projects")
def list_projects(ctx: Ctx = Depends(current_ctx)):
    ps = ctx.db.scalars(select(Project).where(Project.workspace_id == ctx.workspace_id).order_by(Project.created_at))
    out = []
    for p in ps:
        n_exp = ctx.db.scalar(select(func.count()).select_from(Experiment).where(Experiment.project_id == p.id))
        n_tr = ctx.db.scalar(select(func.count()).select_from(Trace).where(Trace.project_id == p.id))
        out.append({**row(p), "experiments": n_exp, "requests": n_tr})
    return out


@router.post("/projects")
def create_project(body: ProjectIn, ctx: Ctx = Depends(role("engineer"))):
    data = validate_project_fields(body.model_dump())
    _check_default_suite(ctx, None, data.get("default_suite_id"))
    p = Project(workspace_id=ctx.workspace_id, slug=slugify(data["name"]), **data)
    ctx.db.add(p)
    ctx.db.flush()
    ctx.audit("project.create", "project", p.id, name=p.name)
    ctx.db.commit()
    return row(p)


@router.get("/projects/{project_id}")
def get_project(project_id: str, ctx: Ctx = Depends(current_ctx)):
    return row(ctx.project(project_id))


@router.patch("/projects/{project_id}")
def update_project(project_id: str, body: ProjectPatch, ctx: Ctx = Depends(role("engineer"))):
    p = ctx.project(project_id)
    data = validate_project_fields(body.model_dump(exclude_unset=True))
    if "default_suite_id" in data:
        _check_default_suite(ctx, p.id, data["default_suite_id"])
    for k, v in data.items():
        setattr(p, k, v)
    ctx.audit("project.update", "project", p.id, fields=sorted(data))
    ctx.db.commit()
    return row(p)


@router.get("/audit-logs")
def audit_logs(limit: int = 200,
               action: str | None = Query(None, description="Only actions starting with this prefix, e.g. 'project.'"),
               entity_type: str | None = None, actor_id: str | None = None,
               since: datetime | None = Query(None, description="ISO datetime; only entries at or after it"),
               ctx: Ctx = Depends(role("admin"))):
    q = select(AuditLog).where(AuditLog.workspace_id == ctx.workspace_id)
    if action:
        esc = action.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        q = q.where(AuditLog.action.like(esc + "%", escape="\\"))
    if entity_type:
        q = q.where(AuditLog.entity_type == entity_type)
    if actor_id:
        q = q.where(AuditLog.actor_id == actor_id)
    if since:
        q = q.where(AuditLog.created_at >= (since if since.tzinfo else since.replace(tzinfo=UTC)))
    logs = ctx.db.scalars(q.order_by(AuditLog.created_at.desc()).limit(max(1, min(limit, 1000)))).all()
    actor_ids = {l.actor_id for l in logs if l.actor_id}
    users = {u.id: u.name for u in ctx.db.scalars(select(User).where(User.id.in_(actor_ids)))} if actor_ids else {}
    return [{**row(l), "actor_name": users.get(l.actor_id)} for l in logs]
