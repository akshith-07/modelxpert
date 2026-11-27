"""Deployment Center: release requests with experiment evidence, human approval, Flagsmith-backed rollouts,
rollback, kill switch, identity overrides and history.

Nothing is promoted automatically. Every production change is an explicit action by an authorised person, is
pushed to Flagsmith first (if Flagsmith rejects it, nothing changes in ModelXpert), and is written to the
deployment history and the audit log.
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import func, select

from app.api.build import config_out
from app.api.deps import Ctx, current_ctx, role
from app.api.serialize import row
from app.config import get_settings
from app.db import utcnow
from app.models import AIConfiguration, Deployment, DeploymentEvent, Experiment, Project, ReleaseRequest, User
from app.services.deployments import (STRATEGIES, DeploymentError, RoutingFlags, advance_stage, apply_release,
                                      effective_routing, flag_names, get_deployment, project_config, promote,
                                      push_or_fail, record_event, rollback, rollout_state, save_fs, set_candidate_pct,
                                      validate_segment, validate_stages)
from app.services.experiments.provision import flag_name as experiment_flag_name

router = APIRouter()

MIN_OVERRIDE_NOTE = 10


def _err(e: DeploymentError) -> HTTPException:
    return HTTPException(e.status, e.detail)


def _names(ctx: Ctx, ids) -> dict[str, str]:
    """Display names for the user ids referenced by this workspace's records (former members keep their names)."""
    wanted = {i for i in ids if i}
    if not wanted:
        return {}
    return {u.id: u.name for u in ctx.db.scalars(select(User).where(User.id.in_(wanted)))}


def _cfg(ctx: Ctx, cid: str | None) -> dict | None:
    if not cid:
        return None
    c = ctx.db.get(AIConfiguration, cid)
    return config_out(c) if c else {"id": cid, "name": "(missing configuration)"}


def _cfg_name(ctx: Ctx, cid: str | None) -> str | None:
    if not cid:
        return None
    c = ctx.db.get(AIConfiguration, cid)
    return c.name if c else "(missing configuration)"


def deployment_out(ctx: Ctx, project: Project, dep: Deployment | None) -> dict[str, Any]:
    names = flag_names(project, dep)
    base = {"project": {"id": project.id, "name": project.name, "slug": project.slug},
            "flag_names": names, "flagsmith_dashboard_url": get_settings().flagsmith_dashboard_url,
            "effective": effective_routing(dep),
            "pending_releases": ctx.db.scalar(select(func.count()).select_from(ReleaseRequest).where(
                ReleaseRequest.project_id == project.id, ReleaseRequest.status == "pending"))}
    if dep is None:
        return {**base, "exists": False, "deployment": None, "stable": None, "candidate": None, "rollout": {},
                "overrides": [], "live_experiment": None, "provisioned": False, "last_sync": None, "stable_history": []}
    fs = dep.flagsmith or {}
    ro = rollout_state(dep)
    stages = ro.get("stages") or []
    next_stage = next((s for s in stages if s > float(dep.candidate_pct or 0)), None) if dep.candidate_config_id else None
    exp = ctx.db.get(Experiment, dep.live_experiment_id) if dep.live_experiment_id else None
    users = _names(ctx, [o.get("by") for o in (fs.get("overrides") or {}).values()])
    overrides = [{"identity": ident, **o, "config_name": _cfg_name(ctx, o.get("config_id")),
                  "by_name": users.get(o.get("by"))}
                 for ident, o in sorted((fs.get("overrides") or {}).items())]
    return {
        **base, "exists": True, "deployment": row(dep),
        "stable": _cfg(ctx, dep.stable_config_id), "candidate": _cfg(ctx, dep.candidate_config_id),
        "rollout": {**ro, "next_stage": next_stage}, "overrides": overrides,
        "live_experiment": {"id": exp.id, "name": exp.name, "status": exp.status, "mode": exp.mode,
                            "flag_name": experiment_flag_name(exp)} if exp else None,
        "provisioned": bool(fs.get("route_feature_id") and fs.get("force_stable_feature_id") and fs.get("enabled_feature_id")),
        "last_sync": fs.get("last_sync"),
        "stable_history": [{"config_id": c, "name": _cfg_name(ctx, c)} for c in reversed(fs.get("stable_history") or [])],
    }


def _locked(ctx: Ctx, project: Project, create: bool = False) -> Deployment:
    dep = get_deployment(ctx.db, project, create=create, lock=True)
    if dep is None:
        raise HTTPException(404, "This project has no deployment yet. Create and approve a release first.")
    return dep


def _commit_change(ctx: Ctx, project: Project, dep: Deployment, action: str, audit_action: str, **details) -> dict:
    """Push to Flagsmith, then record history + audit and commit. Rolls back everything if Flagsmith fails."""
    try:
        push_or_fail(ctx.db, project, dep)
    except DeploymentError as e:
        raise _err(e)
    record_event(ctx.db, dep, action, ctx.user.id, **details)
    ctx.audit(audit_action, "deployment", dep.id, project_id=project.id, **details)
    ctx.db.commit()
    ctx.db.refresh(dep)
    return deployment_out(ctx, project, dep)


# ---------------------------------------------------------------- read

@router.get("/projects/{project_id}/deployment")
def get_deployment_view(project_id: str, ctx: Ctx = Depends(current_ctx)):
    p = ctx.project(project_id)
    return deployment_out(ctx, p, get_deployment(ctx.db, p))


@router.get("/projects/{project_id}/deployment/flagsmith")
def verify_flagsmith(project_id: str, ctx: Ctx = Depends(current_ctx)):
    """Read the routing flags back from Flagsmith and compare them with what ModelXpert recorded."""
    p = ctx.project(project_id)
    dep = get_deployment(ctx.db, p)
    if dep is None:
        return {"provisioned": False, "in_sync": False, "differences": ["No deployment yet."]}
    try:
        return RoutingFlags().read(p, dep)
    except Exception as e:
        raise HTTPException(502, f"Could not read the routing flags from Flagsmith: {str(e)[:300]}")


@router.get("/projects/{project_id}/deployment/events")
def deployment_events(project_id: str, limit: int = 100, ctx: Ctx = Depends(current_ctx)):
    p = ctx.project(project_id)
    dep = get_deployment(ctx.db, p)
    if dep is None:
        return {"items": [], "config_names": {}}
    evs = list(ctx.db.scalars(select(DeploymentEvent).where(DeploymentEvent.deployment_id == dep.id)
                              .order_by(DeploymentEvent.created_at.desc()).limit(max(1, min(limit, 500)))))
    users = _names(ctx, [e.actor_id for e in evs])
    cfg_names = {c.id: c.name for c in ctx.db.scalars(select(AIConfiguration).where(AIConfiguration.project_id == p.id))}
    return {"items": [{**row(e), "actor_name": users.get(e.actor_id) if e.actor_id else None} for e in evs],
            "config_names": cfg_names}


# ---------------------------------------------------------------- release requests

class SegmentCondition(BaseModel):
    property: str
    operator: str = "EQUAL"
    value: str | int | float | bool | None = None


class SegmentIn(BaseModel):
    conditions: list[SegmentCondition] = Field(min_length=1, max_length=5)


class ReleaseIn(BaseModel):
    config_id: str
    experiment_id: str | None = None
    strategy: str = "canary"
    target_pct: float | None = None  # validated per strategy in create_release (NaN fails every range check)
    stages: list[float] | None = None
    segment: SegmentIn | None = None
    note: str = Field(default="", max_length=2000)


def _variant_subset(m: dict | None) -> dict | None:
    if not m:
        return None
    keys = ("n", "passed", "failed", "errors", "unknown", "success_rate", "decided_success_rate", "error_rate",
            "quality_mean", "latency_mean_ms", "latency_p95_ms", "cost_mean_usd", "cost_unknown_count",
            "cost_per_success_usd")
    return {k: m.get(k) for k in keys}


def evidence_snapshot(ctx: Ctx, exp: Experiment, config_id: str) -> dict[str, Any]:
    from app.services.experiments.results import _guardrails, full_report

    variant = next((v for v in exp.variants if v.config_id == config_id), None)
    if variant is None:
        raise HTTPException(400, "This configuration is not a variant of the selected experiment.")
    control = next((v for v in exp.variants if v.is_control), None)
    report = full_report(ctx.db, exp)
    decision = report["decision"]
    ours = report["variants"]
    fs = report["flagsmith"]
    primary = (fs.get("metrics") or {}).get("success") or {}
    warnings: list[str] = []
    if variant.is_control:
        warnings.append("The selected configuration is the experiment's control variant.")
    if decision.get("recommendation") != "promote_candidate":
        warnings.append(f"The experiment does not recommend promoting a challenger: {decision.get('label')}.")
    elif decision.get("best_variant") != variant.key:
        warnings.append(f"The experiment's best variant is {decision.get('best_variant')!r}, not {variant.key!r}.")
    if exp.status not in ("completed", "analysing"):
        warnings.append(f"The experiment is still {exp.status}: results may change.")
    return {
        "captured_at": utcnow().isoformat(),
        "experiment": {"id": exp.id, "name": exp.name, "slug": exp.slug, "status": exp.status, "type": exp.type,
                       "mode": exp.mode, "hypothesis": exp.hypothesis, "min_effect": exp.min_effect},
        "variant": {"key": variant.key, "name": variant.name, "is_control": variant.is_control},
        "control": {"key": control.key, "config_id": control.config_id} if control else None,
        "decision": decision,
        "integrity_issues": decision.get("integrity_issues") or [],
        "guardrails": exp.guardrails or {},
        "guardrail_violations": _guardrails(exp, ours, variant.key, control.key) if control and not variant.is_control else [],
        "sample_size": {"traces": report["totals"]["traces"], "assigned": report["totals"]["assigned"],
                        "per_variant": {k: (m or {}).get("n") for k, m in ours.items()},
                        "exposed_identities": fs.get("exposed_identities") or {}},
        "metrics": {"candidate": _variant_subset(ours.get(variant.key)),
                    "control": _variant_subset(ours.get(control.key)) if control else None},
        "flagsmith": {"as_of": fs.get("as_of"), "srm_p_value": fs.get("srm_p_value"),
                      "primary_inference": (primary.get("inference") or {}).get(variant.key)},
        "results_at": exp.last_results_at.isoformat() if exp.last_results_at else None,
        "warnings": warnings,
    }


def release_out(ctx: Ctx, r: ReleaseRequest, users: dict[str, str] | None = None) -> dict:
    users = users if users is not None else _names(ctx, [r.requested_by, r.decided_by])
    c = ctx.db.get(AIConfiguration, r.config_id)
    return {**row(r), "config": config_out(c) if c else None, "requested_by_name": users.get(r.requested_by),
            "decided_by_name": users.get(r.decided_by), "plan": (r.evidence or {}).get("plan") or {}}


@router.get("/projects/{project_id}/releases")
def list_releases(project_id: str, status: str | None = None, ctx: Ctx = Depends(current_ctx)):
    ctx.project(project_id)
    q = select(ReleaseRequest).where(ReleaseRequest.project_id == project_id)
    if status:
        q = q.where(ReleaseRequest.status == status)
    items = list(ctx.db.scalars(q.order_by(ReleaseRequest.created_at.desc()).limit(200)))
    users = _names(ctx, [x for r in items for x in (r.requested_by, r.decided_by)])
    return [release_out(ctx, r, users) for r in items]


@router.post("/projects/{project_id}/releases")
def create_release(project_id: str, body: ReleaseIn, ctx: Ctx = Depends(role("engineer"))):
    p = ctx.project(project_id)
    if body.strategy not in STRATEGIES:
        raise HTTPException(400, f"strategy must be one of {', '.join(STRATEGIES)}")
    try:
        cfg = project_config(ctx.db, p, body.config_id)
    except DeploymentError as e:
        raise _err(e)
    if cfg.archived:
        raise HTTPException(400, "Archived configurations cannot be released.")
    plan: dict[str, Any] = {"strategy": body.strategy}
    try:
        if body.strategy == "full":
            if body.target_pct not in (None, 100):
                raise HTTPException(400, "A full release always targets 100% of traffic.")
            plan["target_pct"] = 100.0
        elif body.strategy == "canary":
            pct = 10.0 if body.target_pct is None else float(body.target_pct)
            if not 0 < pct < 100:
                raise HTTPException(400, "A canary targets more than 0% and less than 100% of traffic. Use full for 100%.")
            plan["target_pct"] = pct
        elif body.strategy == "gradual":
            plan["stages"] = validate_stages(body.stages)
            plan["target_pct"] = 100.0
        else:
            plan["segment"] = validate_segment(body.segment.model_dump() if body.segment else None)
            plan["target_pct"] = None
    except DeploymentError as e:
        raise _err(e)

    dep = get_deployment(ctx.db, p, create=True)
    if cfg.id == dep.stable_config_id:
        raise HTTPException(409, "This configuration is already the stable configuration.")
    if body.strategy != "full" and not dep.stable_config_id:
        raise HTTPException(409, "There is no stable configuration yet. The first release must use the full strategy.")
    dup = ctx.db.scalar(select(ReleaseRequest.id).where(ReleaseRequest.project_id == p.id, ReleaseRequest.status == "pending",
                                                        ReleaseRequest.config_id == cfg.id))
    if dup:
        raise HTTPException(409, f"A pending release request for this configuration already exists ({dup}).")

    if body.experiment_id:
        exp = ctx.db.get(Experiment, body.experiment_id)
        if not exp or exp.project_id != p.id:
            raise HTTPException(400, "Experiment not found in this project.")
        if exp.status in ("draft", "validating", "ready", "cancelled", "failed"):
            raise HTTPException(400, f"Experiment is {exp.status}: it has no usable evidence.")
        evidence = evidence_snapshot(ctx, exp, cfg.id)
    else:
        evidence = {"captured_at": utcnow().isoformat(), "experiment": None, "decision": None, "integrity_issues": [],
                    "warnings": ["No experiment evidence is attached to this release. The approver must justify it."]}
    evidence["plan"] = plan
    if body.note.strip():
        evidence["request_note"] = body.note.strip()
    r = ReleaseRequest(project_id=p.id, experiment_id=body.experiment_id, config_id=cfg.id, strategy=body.strategy,
                       target_pct=plan.get("target_pct") if plan.get("target_pct") is not None else 0.0,
                       evidence=evidence, status="pending", requested_by=ctx.user.id, created_at=utcnow())
    ctx.db.add(r)
    ctx.db.flush()
    record_event(ctx.db, dep, "request", ctx.user.id, release_id=r.id, config_id=cfg.id, strategy=body.strategy,
                 plan=plan, experiment_id=body.experiment_id)
    ctx.audit("release.request", "release_request", r.id, project_id=p.id, config_id=cfg.id, strategy=body.strategy,
              experiment_id=body.experiment_id)
    ctx.db.commit()
    return release_out(ctx, r)


def _release(ctx: Ctx, release_id: str) -> tuple[ReleaseRequest, Project]:
    r = ctx.db.get(ReleaseRequest, release_id)
    if not r:
        raise HTTPException(404, "Release request not found")
    return r, ctx.project(r.project_id)


@router.get("/releases/{release_id}")
def get_release(release_id: str, ctx: Ctx = Depends(current_ctx)):
    r, _ = _release(ctx, release_id)
    return release_out(ctx, r)


class ApproveIn(BaseModel):
    note: str = Field(default="", max_length=2000)
    override_integrity: bool = False
    override_note: str = Field(default="", max_length=2000)


@router.post("/releases/{release_id}/approve")
def approve_release(release_id: str, body: ApproveIn, ctx: Ctx = Depends(role("admin"))):
    """Approve and apply: Flagsmith routing is updated, then history and audit are written."""
    r, p = _release(ctx, release_id)
    if r.status != "pending":
        raise HTTPException(409, f"This release request is already {r.status}.")
    ev = dict(r.evidence or {})
    plan = ev.get("plan") or {"strategy": r.strategy, "target_pct": r.target_pct}

    # re-check integrity with the latest experiment data, not only the snapshot taken at request time
    issues = list(ev.get("integrity_issues") or [])
    if r.experiment_id:
        exp = ctx.db.get(Experiment, r.experiment_id)
        if exp is not None:
            from app.services.experiments.results import full_report

            issues = list((full_report(ctx.db, exp)["decision"] or {}).get("integrity_issues") or [])
        else:
            issues.append("The experiment this release was requested from no longer exists: its evidence cannot be re-checked.")
    blocking = list(issues)
    if not r.experiment_id:
        blocking.append("No experiment evidence is attached to this release.")
    if blocking:
        if not body.override_integrity or len(body.override_note.strip()) < MIN_OVERRIDE_NOTE:
            raise HTTPException(409, {"message": "Approval is blocked until these issues are resolved, or explicitly "
                                                 f"overridden with a note of at least {MIN_OVERRIDE_NOTE} characters explaining why.",
                                      "integrity_issues": blocking})

    dep = _locked(ctx, p, create=True)
    try:
        cfg = project_config(ctx.db, p, r.config_id)
        if cfg.archived:
            raise DeploymentError(409, "This configuration was archived after the release was requested. Reject the "
                                       "request, or unarchive the configuration first.")
        change = apply_release(ctx.db, p, dep, plan, cfg.id)
    except DeploymentError as e:
        ctx.db.rollback()
        raise _err(e)
    try:
        push_or_fail(ctx.db, p, dep)
    except DeploymentError as e:
        raise _err(e)

    r = ctx.db.get(ReleaseRequest, release_id)
    now = utcnow()
    r.status, r.decided_by, r.decided_at = "approved", ctx.user.id, now
    r.decision_note = body.note.strip()
    approval = {"by": ctx.user.id, "at": now.isoformat(), "integrity_issues_at_approval": issues,
                "override": bool(blocking), "override_note": body.override_note.strip() if blocking else None,
                "self_approved": r.requested_by == ctx.user.id}
    r.evidence = {**ev, "approval": approval}
    record_event(ctx.db, dep, "approve", ctx.user.id, release_id=r.id, config_id=r.config_id, strategy=plan["strategy"],
                 note=r.decision_note, override=approval["override"], override_note=approval["override_note"])
    record_event(ctx.db, dep, change.action, ctx.user.id, release_id=r.id, **change.details)
    if r.experiment_id:
        exp = ctx.db.get(Experiment, r.experiment_id)
        if exp is not None:
            exp.decision = {**(exp.decision or {}), "release": {"release_id": r.id, "status": "approved",
                                                                "config_id": r.config_id, "by": ctx.user.id,
                                                                "at": now.isoformat(), "strategy": plan["strategy"]}}
    ctx.audit("release.approve", "release_request", r.id, project_id=p.id, config_id=r.config_id,
              strategy=plan["strategy"], override=approval["override"], override_note=approval["override_note"],
              note=r.decision_note)
    ctx.db.commit()
    ctx.db.refresh(dep)
    return {"release": release_out(ctx, r), "deployment": deployment_out(ctx, p, dep)}


class RejectIn(BaseModel):
    note: str = Field(min_length=3, max_length=2000)


@router.post("/releases/{release_id}/reject")
def reject_release(release_id: str, body: RejectIn, ctx: Ctx = Depends(role("admin"))):
    r, p = _release(ctx, release_id)
    if r.status != "pending":
        raise HTTPException(409, f"This release request is already {r.status}.")
    r.status, r.decided_by, r.decided_at, r.decision_note = "rejected", ctx.user.id, utcnow(), body.note.strip()
    dep = get_deployment(ctx.db, p, create=True)
    record_event(ctx.db, dep, "reject", ctx.user.id, release_id=r.id, config_id=r.config_id, note=r.decision_note)
    ctx.audit("release.reject", "release_request", r.id, project_id=p.id, note=r.decision_note)
    ctx.db.commit()
    return release_out(ctx, r)


# ---------------------------------------------------------------- rollout controls (admin)

class ReasonIn(BaseModel):
    reason: str = Field(default="", max_length=1000)


class RolloutIn(BaseModel):
    # range (0-100) and NaN are checked in set_candidate_pct: a Field constraint would echo a NaN input back in
    # the 422 body, which cannot be rendered as JSON
    pct: float
    reason: str = Field(default="", max_length=1000)


class RequiredReasonIn(BaseModel):
    reason: str = Field(min_length=3, max_length=1000)


@router.post("/projects/{project_id}/deployment/rollout")
def set_rollout(project_id: str, body: RolloutIn, ctx: Ctx = Depends(role("admin"))):
    p = ctx.project(project_id)
    dep = _locked(ctx, p)
    try:
        change = set_candidate_pct(dep, body.pct)
    except DeploymentError as e:
        ctx.db.rollback()
        raise _err(e)
    return _commit_change(ctx, p, dep, "rollout", "deployment.rollout", reason=body.reason, **change.details)


@router.post("/projects/{project_id}/deployment/advance")
def advance(project_id: str, body: ReasonIn, ctx: Ctx = Depends(role("admin"))):
    p = ctx.project(project_id)
    dep = _locked(ctx, p)
    try:
        change = advance_stage(dep)
    except DeploymentError as e:
        ctx.db.rollback()
        raise _err(e)
    return _commit_change(ctx, p, dep, "advance", "deployment.advance", reason=body.reason, **change.details)


@router.post("/projects/{project_id}/deployment/promote")
def promote_candidate(project_id: str, body: ReasonIn, ctx: Ctx = Depends(role("admin"))):
    p = ctx.project(project_id)
    dep = _locked(ctx, p)
    try:
        change = promote(dep)
    except DeploymentError as e:
        ctx.db.rollback()
        raise _err(e)
    return _commit_change(ctx, p, dep, "promote", "deployment.promote", reason=body.reason, **change.details)


@router.post("/projects/{project_id}/deployment/rollback")
def rollback_deployment(project_id: str, body: RequiredReasonIn, ctx: Ctx = Depends(role("admin"))):
    p = ctx.project(project_id)
    dep = _locked(ctx, p)
    try:
        change = rollback(dep)
    except DeploymentError as e:
        ctx.db.rollback()
        raise _err(e)
    return _commit_change(ctx, p, dep, "rollback", "deployment.rollback", reason=body.reason, **change.details)


class KillIn(BaseModel):
    on: bool
    reason: str = Field(min_length=3, max_length=1000)


@router.post("/projects/{project_id}/deployment/kill-switch")
def kill_switch(project_id: str, body: KillIn, ctx: Ctx = Depends(role("engineer"))):
    """Engineers can turn the kill switch on in an emergency; turning it off again needs an admin."""
    if not body.on:
        ctx.require("admin")
    p = ctx.project(project_id)
    dep = _locked(ctx, p)
    if not dep.stable_config_id:
        raise HTTPException(409, "There is no stable configuration to force.")
    if dep.kill_switch == body.on:
        raise HTTPException(409, f"The kill switch is already {'on' if body.on else 'off'}.")
    dep.kill_switch = body.on
    action = "kill_switch_on" if body.on else "kill_switch_off"
    return _commit_change(ctx, p, dep, action, f"deployment.{action}", reason=body.reason, stable=dep.stable_config_id)


class EnabledIn(BaseModel):
    enabled: bool
    reason: str = Field(min_length=3, max_length=1000)


@router.post("/projects/{project_id}/deployment/enabled")
def set_enabled(project_id: str, body: EnabledIn, ctx: Ctx = Depends(role("admin"))):
    p = ctx.project(project_id)
    dep = _locked(ctx, p)
    if not dep.stable_config_id:
        raise HTTPException(409, "Deploy a stable configuration first.")
    if dep.enabled == body.enabled:
        raise HTTPException(409, f"The project is already {'enabled' if body.enabled else 'disabled'}.")
    dep.enabled = body.enabled
    action = "enable" if body.enabled else "disable"
    return _commit_change(ctx, p, dep, action, f"deployment.{action}", reason=body.reason)


@router.post("/projects/{project_id}/deployment/sync")
def sync(project_id: str, ctx: Ctx = Depends(role("admin"))):
    """Push the recorded deployment state to Flagsmith again (creates missing flags, repairs drift)."""
    p = ctx.project(project_id)
    dep = _locked(ctx, p)
    if not dep.stable_config_id:
        raise HTTPException(409, "Deploy a stable configuration first.")
    return _commit_change(ctx, p, dep, "sync", "deployment.sync", stable=dep.stable_config_id,
                          candidate=dep.candidate_config_id, candidate_pct=dep.candidate_pct)


# ---------------------------------------------------------------- identity overrides

class OverrideIn(BaseModel):
    identity: str = Field(min_length=1, max_length=200)
    config_id: str
    note: str = Field(default="", max_length=1000)


@router.post("/projects/{project_id}/deployment/overrides")
def add_override(project_id: str, body: OverrideIn, ctx: Ctx = Depends(role("admin"))):
    """Pin one identity (for example an internal tester) to a configuration with a Flagsmith identity override."""
    p = ctx.project(project_id)
    dep = _locked(ctx, p)
    if not (dep.flagsmith or {}).get("route_feature_id"):
        raise HTTPException(409, "The routing flags do not exist yet: approve a first release.")
    try:
        cfg = project_config(ctx.db, p, body.config_id)
    except DeploymentError as e:
        raise _err(e)
    ident = body.identity.strip()
    overrides = dict((dep.flagsmith or {}).get("overrides") or {})
    if len(overrides) >= 100 and ident not in overrides:
        raise HTTPException(409, "At most 100 identity overrides per project.")
    try:
        ids = RoutingFlags().set_identity_override(dep, ident, cfg.id)
    except Exception as e:
        raise HTTPException(502, f"Flagsmith identity override failed: {str(e)[:300]}")
    overrides[ident] = {"config_id": cfg.id, "by": ctx.user.id, "at": utcnow().isoformat(), "note": body.note.strip(), **ids}
    save_fs(dep, overrides=overrides)
    record_event(ctx.db, dep, "override_set", ctx.user.id, identity=ident, config_id=cfg.id, note=body.note.strip())
    ctx.audit("deployment.override_set", "deployment", dep.id, project_id=p.id, identity=ident, config_id=cfg.id)
    ctx.db.commit()
    return deployment_out(ctx, p, dep)


@router.delete("/projects/{project_id}/deployment/overrides")
def remove_override(project_id: str, identity: str, ctx: Ctx = Depends(role("admin"))):
    p = ctx.project(project_id)
    dep = _locked(ctx, p)
    overrides = dict((dep.flagsmith or {}).get("overrides") or {})
    if identity not in overrides:
        raise HTTPException(404, "No override for this identity.")
    try:
        RoutingFlags().remove_identity_override(dep, identity)
    except Exception as e:
        raise HTTPException(502, f"Flagsmith identity override removal failed: {str(e)[:300]}")
    removed = overrides.pop(identity)
    save_fs(dep, overrides=overrides)
    record_event(ctx.db, dep, "override_removed", ctx.user.id, identity=identity, config_id=removed.get("config_id"))
    ctx.audit("deployment.override_removed", "deployment", dep.id, project_id=p.id, identity=identity)
    ctx.db.commit()
    return deployment_out(ctx, p, dep)


# ---------------------------------------------------------------- live experiment link

class LiveExperimentIn(BaseModel):
    experiment_id: str | None = None
    reason: str = Field(default="", max_length=1000)


@router.post("/projects/{project_id}/deployment/live-experiment")
def link_live_experiment(project_id: str, body: LiveExperimentIn, ctx: Ctx = Depends(role("admin"))):
    """Send gateway traffic through a running live experiment first (Flagsmith decides enrollment and variant)."""
    p = ctx.project(project_id)
    dep = _locked(ctx, p, create=True)
    if body.experiment_id:
        exp = ctx.db.get(Experiment, body.experiment_id)
        if not exp or exp.project_id != p.id:
            raise HTTPException(400, "Experiment not found in this project.")
        if exp.mode != "live":
            raise HTTPException(400, "Only live-mode experiments can receive gateway traffic; offline experiments run on datasets.")
        if exp.status != "running":
            raise HTTPException(409, f"The experiment is {exp.status}; launch it first.")
    if dep.live_experiment_id == body.experiment_id:
        raise HTTPException(409, "No change.")
    before = dep.live_experiment_id
    dep.live_experiment_id = body.experiment_id
    action = "live_experiment_linked" if body.experiment_id else "live_experiment_unlinked"
    record_event(ctx.db, dep, action, ctx.user.id, experiment_id=body.experiment_id, previous=before, reason=body.reason)
    ctx.audit(f"deployment.{action}", "deployment", dep.id, project_id=p.id, experiment_id=body.experiment_id, previous=before)
    ctx.db.commit()
    return deployment_out(ctx, p, dep)
