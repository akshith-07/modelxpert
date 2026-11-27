from __future__ import annotations

from dataclasses import dataclass

from fastapi import Cookie, Depends, Header, HTTPException, Path
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db import get_db
from app.models import ROLES, AuditLog, Membership, Project, User
from app.security import decode_token

COOKIE = "mx_session"


@dataclass
class Ctx:
    user: User
    membership: Membership
    db: Session

    @property
    def workspace_id(self) -> str:
        return self.membership.workspace_id

    def require(self, role: str) -> None:
        if ROLES.index(self.membership.role) < ROLES.index(role):
            raise HTTPException(403, f"Requires role {role} or higher (you are {self.membership.role}).")

    def audit(self, action: str, entity_type: str, entity_id: str | None = None, **details) -> None:
        self.db.add(AuditLog(workspace_id=self.workspace_id, actor_id=self.user.id, action=action,
                             entity_type=entity_type, entity_id=entity_id, details=details))

    def project(self, project_id: str) -> Project:
        p = self.db.get(Project, project_id)
        if not p or p.workspace_id != self.workspace_id:
            raise HTTPException(404, "Project not found")
        return p


def current_ctx(
    db: Session = Depends(get_db),
    mx_session: str | None = Cookie(default=None),
    authorization: str | None = Header(default=None),
    x_workspace: str | None = Header(default=None),
) -> Ctx:
    token = mx_session
    if authorization and authorization.lower().startswith("bearer "):
        token = authorization.split(" ", 1)[1]
    uid = decode_token(token) if token else None
    user = db.get(User, uid) if uid else None
    if not user:
        raise HTTPException(401, "Not signed in")
    q = select(Membership).where(Membership.user_id == user.id)
    if x_workspace:
        q = q.where(Membership.workspace_id == x_workspace)
    m = db.scalars(q.order_by(Membership.created_at)).first()
    if not m:
        raise HTTPException(403, "No access to this workspace")
    return Ctx(user=user, membership=m, db=db)


def role(min_role: str):
    def dep(ctx: Ctx = Depends(current_ctx)) -> Ctx:
        ctx.require(min_role)
        return ctx

    return dep


def project_ctx(min_role: str = "viewer"):
    def dep(project_id: str = Path(...), ctx: Ctx = Depends(current_ctx)) -> tuple[Ctx, Project]:
        ctx.require(min_role)
        return ctx, ctx.project(project_id)

    return dep
