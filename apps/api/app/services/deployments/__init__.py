"""Production routing through Flagsmith.

Every project with a deployment owns three Flagsmith flags, separate from experiment flags:

  mx_route_<slug>         multivariate. Environment value = the STABLE configuration id. One keyed option,
                          "candidate", whose value is the CANDIDATE configuration id and whose percentage
                          allocation is the candidate rollout %. Identity overrides and an optional segment
                          override also live on this flag.
  mx_force_stable_<slug>  boolean kill switch. Enabled = every request is served by the stable configuration.
  mx_enabled_<slug>       boolean. Disabled = the gateway refuses requests for the project.

The database row (Deployment) mirrors what was pushed, so the gateway can fall back to the stable configuration
as an explicitly recorded "last_known_good" route when Flagsmith is unreachable. Nothing here promotes a
configuration on its own: every change is an explicit, audited human action.

Verified behaviour of self-hosted Flagsmith (see notes in the deployments API module):
  * PUT /environments/{env}/featurestates/{id}/ with feature, environment, enabled, feature_state_value and
    multivariate_feature_state_values[{id, multivariate_feature_option, percentage_allocation}] updates the value
    and the weights. A PATCH with the same body updates the value but silently ignores the weights.
  * PATCH on an mv option returns 500; PUT /projects/{p}/features/{f}/mv-options/{id}/ with the full option works.
  * Identity overrides: POST /environments/{env}/identities/{pk}/featurestates/ {feature, enabled,
    feature_state_value}; the SDK then reports reason "TARGETING_MATCH; segment=identity_overrides".
  * Segment overrides: POST /environments/{env}/features/{f}/create-segment-override/; update with
    PATCH /features/featurestates/{id}/; remove with DELETE /features/feature-segments/{id}/.
"""

from __future__ import annotations

import logging
import math
import time
from dataclasses import dataclass
from typing import Any

import httpx
from sqlalchemy import select
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified

from app.db import utcnow
from app.models import AIConfiguration, Deployment, DeploymentEvent, Experiment, Project
from app.services.flagsmith import FlagsmithError, ManagementClient

log = logging.getLogger(__name__)

STRATEGIES = ("full", "canary", "gradual", "segment")
DEFAULT_STAGES = [5.0, 25.0, 50.0, 100.0]
CANDIDATE_KEY = "candidate"
SEGMENT_OPERATORS = ("EQUAL", "NOT_EQUAL", "IN", "CONTAINS", "NOT_CONTAINS", "GREATER_THAN", "LESS_THAN",
                     "GREATER_THAN_INCLUSIVE", "LESS_THAN_INCLUSIVE", "REGEX", "IS_SET", "IS_NOT_SET")


class DeploymentError(Exception):
    def __init__(self, status: int, message: Any):
        super().__init__(message if isinstance(message, str) else str(message))
        self.status = status
        self.detail = message


# ---------------------------------------------------------------- names and rows

def default_flag_names(project: Project) -> dict[str, str]:
    return {"route": f"mx_route_{project.slug}", "force_stable": f"mx_force_stable_{project.slug}",
            "enabled": f"mx_enabled_{project.slug}"}


def flag_names(project: Project, dep: Deployment | None) -> dict[str, str]:
    names = ((dep.flagsmith or {}).get("flags") if dep else None) or {}
    return {**default_flag_names(project), **names}


def get_deployment(db: Session, project: Project, *, create: bool = False, lock: bool = False) -> Deployment | None:
    q = select(Deployment).where(Deployment.project_id == project.id)
    if lock:
        q = q.with_for_update()
    dep = db.scalar(q)
    if dep is None and create:
        dep = Deployment(project_id=project.id, flagsmith={}, status="inactive", candidate_pct=0.0)
        db.add(dep)
        db.flush()
    return dep


def fs_state(dep: Deployment) -> dict[str, Any]:
    return dict(dep.flagsmith or {})


def save_fs(dep: Deployment, **updates) -> None:
    dep.flagsmith = {**(dep.flagsmith or {}), **updates}
    flag_modified(dep, "flagsmith")


def rollout_state(dep: Deployment) -> dict[str, Any]:
    return dict((dep.flagsmith or {}).get("rollout") or {})


def record_event(db: Session, dep: Deployment, action: str, actor_id: str | None, **details) -> DeploymentEvent:
    ev = DeploymentEvent(deployment_id=dep.id, action=action, actor_id=actor_id, details=details, created_at=utcnow())
    db.add(ev)
    return ev


def project_config(db: Session, project: Project, config_id: str | None) -> AIConfiguration:
    c = db.get(AIConfiguration, config_id) if config_id else None
    if not c or c.project_id != project.id:
        raise DeploymentError(400, f"Configuration {config_id!r} was not found in this project")
    return c


def effective_routing(dep: Deployment | None) -> dict[str, Any]:
    """What production traffic gets right now, according to what was last pushed to Flagsmith."""
    if dep is None or not dep.stable_config_id:
        return {"mode": "not_deployed", "stable_pct": None, "candidate_pct": None,
                "summary": "No stable configuration yet: approve a full release to start serving traffic."}
    if not dep.enabled:
        return {"mode": "disabled", "stable_pct": 0.0, "candidate_pct": 0.0,
                "summary": "The project is disabled: the gateway refuses requests."}
    if dep.kill_switch:
        return {"mode": "kill_switch", "stable_pct": 100.0, "candidate_pct": 0.0,
                "summary": "Kill switch is on: every request is served by the stable configuration."}
    ro = rollout_state(dep)
    cand = dep.candidate_pct if dep.candidate_config_id else 0.0
    out: dict[str, Any] = {"mode": "rollout" if dep.candidate_config_id else "stable",
                           "stable_pct": round(100.0 - cand, 4), "candidate_pct": round(cand, 4)}
    if dep.candidate_config_id and ro.get("segment"):
        out["mode"] = "segment"
        out["segment"] = ro["segment"]
        out["summary"] = "Identities matching the segment get the candidate; everyone else gets the stable configuration."
    elif dep.candidate_config_id:
        out["summary"] = f"{cand:g}% of identities get the candidate, {100 - cand:g}% the stable configuration."
    else:
        out["summary"] = "Every identity gets the stable configuration."
    if dep.live_experiment_id:
        out["live_experiment_id"] = dep.live_experiment_id
        out["summary"] += " Identities enrolled in the linked live experiment are routed by the experiment first."
    overrides = (dep.flagsmith or {}).get("overrides") or {}
    if overrides:
        out["identity_overrides"] = len(overrides)
    return out


# ---------------------------------------------------------------- Flagsmith side

def _marker(project: Project) -> str:
    return f"[modelxpert project {project.id}]"


class RoutingFlags:
    """Provision and update the three production routing flags of a project."""

    IDEMPOTENT = ("GET", "PUT", "PATCH", "DELETE")

    def __init__(self, mc: ManagementClient | None = None):
        self.mc = mc or ManagementClient()

    def _retry(self, fn, *args, **kw):
        """One retry on timeouts / connection errors, for idempotent requests only."""
        try:
            return fn(*args, **kw)
        except (httpx.TimeoutException, httpx.TransportError):
            time.sleep(1.0)
            return fn(*args, **kw)

    def _call(self, method: str, path: str, **kw):
        if method.upper() in self.IDEMPOTENT:
            return self._retry(self.mc.call, method, path, **kw)
        return self.mc.call(method, path, **kw)

    def _feature_state(self, feature_id: int) -> dict:
        return self._retry(self.mc.feature_state, feature_id)

    # -- provisioning (idempotent: finds existing flags by name and project marker, never duplicates)
    def _ensure_feature(self, project: Project, base: str, *, multivariate: bool, initial_value: str | None,
                        default_enabled: bool, description: str) -> dict:
        marker = _marker(project)
        name = base
        f = self._retry(self.mc.find_feature, name)
        if f and marker not in (f.get("description") or ""):
            # same name already used by another project (or by hand): use a project-specific name
            name = f"{base}_{project.id[-6:]}"
            f = self._retry(self.mc.find_feature, name)
        if not f:
            f = self.mc.create_feature(name, multivariate=multivariate, initial_value=initial_value,
                                       description=f"{description} {marker}", default_enabled=default_enabled)
        return f

    def provision(self, project: Project, dep: Deployment) -> dict[str, Any]:
        if not dep.stable_config_id:
            raise DeploymentError(409, "A stable configuration is needed before the routing flags can be created.")
        fs = fs_state(dep)
        names = dict(fs.get("flags") or {})
        base = default_flag_names(project)

        if not fs.get("route_feature_id"):
            f = self._ensure_feature(project, base["route"], multivariate=True, initial_value=dep.stable_config_id,
                                     default_enabled=True,
                                     description=f"ModelXpert production routing for {project.name}: value is the AI configuration id.")
            names["route"] = f["name"]
            save_fs(dep, route_feature_id=f["id"], flags={**base, **names})
        route_id = dep.flagsmith["route_feature_id"]
        if not (dep.flagsmith or {}).get("candidate_option_id"):
            options = {o.get("key"): o for o in self._retry(self.mc.list_mv_options, route_id)}
            opt = options.get(CANDIDATE_KEY) or self.mc.create_mv_option(
                route_id, CANDIDATE_KEY, dep.candidate_config_id or dep.stable_config_id)
            save_fs(dep, candidate_option_id=opt["id"], candidate_option_value=opt.get("string_value"))
        if not (dep.flagsmith or {}).get("force_stable_feature_id"):
            f = self._ensure_feature(project, base["force_stable"], multivariate=False, initial_value=None,
                                     default_enabled=False,
                                     description=f"ModelXpert kill switch for {project.name}: enabled = always serve the stable configuration.")
            names["force_stable"] = f["name"]
            save_fs(dep, force_stable_feature_id=f["id"], flags={**base, **names})
        if not (dep.flagsmith or {}).get("enabled_feature_id"):
            f = self._ensure_feature(project, base["enabled"], multivariate=False, initial_value=None,
                                     default_enabled=True,
                                     description=f"ModelXpert gateway switch for {project.name}: disabled = refuse requests.")
            names["enabled"] = f["name"]
            save_fs(dep, enabled_feature_id=f["id"], flags={**base, **names})
        save_fs(dep, provisioned_at=(dep.flagsmith or {}).get("provisioned_at") or utcnow().isoformat())
        return dep.flagsmith

    # -- low-level writes (verified endpoints)
    def _put_route_state(self, feature_id: int, option_id: int, stable_value: str, candidate_pct: float) -> dict:
        state = self._feature_state(feature_id)
        existing = {v["multivariate_feature_option"]: v for v in state.get("multivariate_feature_state_values") or []}
        mv = {"multivariate_feature_option": option_id, "percentage_allocation": float(candidate_pct)}
        if option_id in existing:
            mv["id"] = existing[option_id]["id"]
        body = {"feature": feature_id, "environment": state["environment"], "enabled": True,
                "feature_state_value": stable_value, "multivariate_feature_state_values": [mv]}
        return self._call("PUT", f"/environments/{self.mc.env_key}/featurestates/{state['id']}/", json=body)

    def _put_option_value(self, feature_id: int, option_id: int, value: str) -> dict:
        return self._call("PUT", f"/projects/{self.mc.project_id}/features/{feature_id}/mv-options/{option_id}/", json={
            "type": "unicode", "string_value": value, "key": CANDIDATE_KEY, "default_percentage_allocation": 0,
            "feature": feature_id})

    def _set_boolean(self, feature_id: int, enabled: bool) -> dict:
        state = self._feature_state(feature_id)
        if bool(state.get("enabled")) == enabled:
            return state
        return self._call("PATCH", f"/environments/{self.mc.env_key}/featurestates/{state['id']}/", json={"enabled": enabled})

    # -- segment override on the route flag
    def _remove_segment(self, dep: Deployment) -> None:
        seg = (dep.flagsmith or {}).get("segment") or {}
        if seg.get("feature_segment_id"):
            try:
                self._call("DELETE", f"/features/feature-segments/{seg['feature_segment_id']}/")
            except FlagsmithError as e:
                if e.status != 404:
                    raise
        if seg.get("segment_id"):
            try:
                self._call("DELETE", f"/projects/{self.mc.project_id}/segments/{seg['segment_id']}/")
            except FlagsmithError as e:
                if e.status != 404:
                    raise
        save_fs(dep, segment={})

    def _apply_segment(self, project: Project, dep: Deployment, rule: dict, value: str) -> None:
        seg = (dep.flagsmith or {}).get("segment") or {}
        if seg.get("rule") != rule:
            self._remove_segment(dep)
            seg = {}
        route_id = dep.flagsmith["route_feature_id"]
        if not seg.get("segment_id"):
            name = f"mx_seg_{(dep.flagsmith.get('flags') or {}).get('route', 'route')}"[:200]
            body = {"name": name, "description": f"ModelXpert candidate segment {_marker(project)}",
                    "rules": [{"type": "ALL", "conditions": [], "rules": [
                        {"type": "ALL", "rules": [], "conditions": [
                            {"operator": c["operator"], "property": c["property"],
                             "value": None if c.get("value") is None else str(c["value"])}
                            for c in rule["conditions"]]}]}]}
            created = self._call("POST", f"/projects/{self.mc.project_id}/segments/", json=body)
            seg = {"segment_id": created["id"], "segment_name": name, "rule": rule}
            save_fs(dep, segment=seg)
        if not seg.get("override_featurestate_id"):
            so = self._call("POST", f"/environments/{self.mc.env_key}/features/{route_id}/create-segment-override/", json={
                "feature_segment": {"segment": seg["segment_id"]}, "enabled": True,
                "feature_state_value": {"type": "unicode", "string_value": value}})
            seg = {**seg, "override_featurestate_id": so["id"],
                   "feature_segment_id": (so.get("feature_segment") or {}).get("id"), "value": value}
            save_fs(dep, segment=seg)
        elif seg.get("value") != value:
            self._call("PATCH", f"/features/featurestates/{seg['override_featurestate_id']}/", json={
                "enabled": True, "feature_state_value": {"type": "unicode", "string_value": value}})
            save_fs(dep, segment={**seg, "value": value})

    # -- push the whole mirrored state
    def push(self, project: Project, dep: Deployment) -> dict[str, Any]:
        """Make Flagsmith match the Deployment row. Ordered so that no identity is ever routed to a stale value:
        when the candidate option changes, its weight is first set to 0, then the value, then the final weight."""
        self.provision(project, dep)
        fs = dep.flagsmith
        route_id, opt_id = fs["route_feature_id"], fs["candidate_option_id"]
        candidate_value = dep.candidate_config_id or dep.stable_config_id
        pct = float(dep.candidate_pct or 0.0) if dep.candidate_config_id else 0.0
        segment = rollout_state(dep).get("segment") if dep.candidate_config_id else None
        if segment:
            pct = 0.0  # segment releases do not send random traffic to the candidate

        # 1. kill switch and enabled first when they make routing safer
        if dep.kill_switch:
            self._set_boolean(fs["force_stable_feature_id"], True)
        # 2. route flag
        if fs.get("candidate_option_value") != candidate_value:
            self._put_route_state(route_id, opt_id, dep.stable_config_id, 0.0)
            self._put_option_value(route_id, opt_id, candidate_value)
            save_fs(dep, candidate_option_value=candidate_value)
        self._put_route_state(route_id, opt_id, dep.stable_config_id, pct)
        # 3. segment override
        if segment:
            self._apply_segment(project, dep, segment, candidate_value)
        elif (dep.flagsmith or {}).get("segment"):
            self._remove_segment(dep)
        # 4. booleans
        if not dep.kill_switch:
            self._set_boolean(fs["force_stable_feature_id"], False)
        self._set_boolean(fs["enabled_feature_id"], bool(dep.enabled))
        save_fs(dep, last_sync={"at": utcnow().isoformat(), "ok": True, "error": None})
        return dep.flagsmith

    # -- read back for verification
    def read(self, project: Project, dep: Deployment) -> dict[str, Any]:
        fs = dep.flagsmith or {}
        if not fs.get("route_feature_id"):
            return {"provisioned": False, "in_sync": False, "differences": ["Routing flags have not been created yet."]}
        route = self._feature_state(fs["route_feature_id"])
        options = {o["id"]: o for o in self._retry(self.mc.list_mv_options, fs["route_feature_id"])}
        opt = options.get(fs.get("candidate_option_id")) or {}
        weights = {v["multivariate_feature_option"]: v["percentage_allocation"]
                   for v in route.get("multivariate_feature_state_values") or []}
        ks = self._feature_state(fs["force_stable_feature_id"])
        en = self._feature_state(fs["enabled_feature_id"])
        live = {"route_enabled": route.get("enabled"), "stable_value": route.get("feature_state_value"),
                "candidate_value": opt.get("string_value"),
                "candidate_pct": weights.get(fs.get("candidate_option_id"), 0.0),
                "kill_switch": bool(ks.get("enabled")), "enabled": bool(en.get("enabled"))}
        expected_pct = 0.0
        if dep.candidate_config_id and not rollout_state(dep).get("segment"):
            expected_pct = float(dep.candidate_pct or 0.0)
        diffs = []
        if live["stable_value"] != dep.stable_config_id:
            diffs.append(f"Flagsmith stable value is {live['stable_value']!r}, expected {dep.stable_config_id!r}.")
        if dep.candidate_config_id and live["candidate_value"] != dep.candidate_config_id:
            diffs.append(f"Flagsmith candidate value is {live['candidate_value']!r}, expected {dep.candidate_config_id!r}.")
        if abs(float(live["candidate_pct"] or 0) - expected_pct) > 1e-6:
            diffs.append(f"Flagsmith candidate weight is {live['candidate_pct']}%, expected {expected_pct:g}%.")
        if live["kill_switch"] != bool(dep.kill_switch):
            diffs.append(f"Kill switch is {'on' if live['kill_switch'] else 'off'} in Flagsmith, "
                         f"{'on' if dep.kill_switch else 'off'} in ModelXpert.")
        if live["enabled"] != bool(dep.enabled):
            diffs.append(f"Project is {'enabled' if live['enabled'] else 'disabled'} in Flagsmith, "
                         f"{'enabled' if dep.enabled else 'disabled'} in ModelXpert.")
        if not route.get("enabled"):
            diffs.append("The routing flag itself is disabled in Flagsmith.")
        return {"provisioned": True, "in_sync": not diffs, "differences": diffs, "flagsmith": live,
                "checked_at": utcnow().isoformat()}

    # -- identity overrides (core identities; self-hosted Flagsmith)
    def _identity_pk(self, identifier: str, create: bool) -> int | None:
        data = self._call("GET", f"/environments/{self.mc.env_key}/identities/", params={"q": identifier, "page_size": 100})
        for r in (data.get("results", data) if isinstance(data, dict) else data):
            if r.get("identifier") == identifier:
                return r["id"]
        if not create:
            return None
        return self._call("POST", f"/environments/{self.mc.env_key}/identities/", json={"identifier": identifier})["id"]

    def _identity_states(self, pk: int, feature_id: int) -> list[dict]:
        data = self._call("GET", f"/environments/{self.mc.env_key}/identities/{pk}/featurestates/")
        return [r for r in (data.get("results", data) if isinstance(data, dict) else data) if r.get("feature") == feature_id]

    def set_identity_override(self, dep: Deployment, identifier: str, config_id: str) -> dict:
        feature_id = dep.flagsmith["route_feature_id"]
        pk = self._identity_pk(identifier, create=True)
        for st in self._identity_states(pk, feature_id):
            self._call("DELETE", f"/environments/{self.mc.env_key}/identities/{pk}/featurestates/{st['id']}/")
        created = self._call("POST", f"/environments/{self.mc.env_key}/identities/{pk}/featurestates/", json={
            "feature": feature_id, "enabled": True, "feature_state_value": config_id})
        return {"identity_pk": pk, "featurestate_id": created.get("id")}

    def remove_identity_override(self, dep: Deployment, identifier: str) -> bool:
        feature_id = dep.flagsmith["route_feature_id"]
        pk = self._identity_pk(identifier, create=False)
        if pk is None:
            return False
        removed = False
        for st in self._identity_states(pk, feature_id):
            self._call("DELETE", f"/environments/{self.mc.env_key}/identities/{pk}/featurestates/{st['id']}/")
            removed = True
        return removed


# ---------------------------------------------------------------- applying changes

def push_or_fail(db: Session, project: Project, dep: Deployment, flags: RoutingFlags | None = None) -> None:
    """Push the in-memory deployment state to Flagsmith. On failure the caller's transaction is rolled back and the
    failure is recorded, so ModelXpert never shows a routing that Flagsmith does not have."""
    try:
        (flags or RoutingFlags()).push(project, dep)
    except DeploymentError:
        raise
    except Exception as e:  # Flagsmith unreachable or rejected the change
        msg = str(e)[:500]
        dep_id = dep.id
        db.rollback()
        d = db.get(Deployment, dep_id)
        if d is not None:
            save_fs(d, last_sync={"at": utcnow().isoformat(), "ok": False, "error": msg})
            record_event(db, d, "sync_failed", None, error=msg)
            db.commit()
        raise DeploymentError(502, f"Flagsmith update failed, nothing was changed in ModelXpert: {msg}. "
                                   "Flagsmith may be partially updated: use Sync to push the recorded state again.")


def validate_segment(rule: dict | None) -> dict:
    if not rule or not isinstance(rule, dict):
        raise DeploymentError(400, "Segment releases need a segment: {\"conditions\": [{\"property\", \"operator\", \"value\"}]}")
    conds = rule.get("conditions")
    if conds is None and rule.get("property"):
        conds = [{k: rule.get(k) for k in ("property", "operator", "value")}]
    if not isinstance(conds, list) or not 1 <= len(conds) <= 5:
        raise DeploymentError(400, "A segment needs between 1 and 5 conditions (all must match).")
    out = []
    import re

    for c in conds:
        prop = str((c or {}).get("property") or "").strip()
        op = str((c or {}).get("operator") or "EQUAL").strip().upper()
        val = (c or {}).get("value")
        if not re.fullmatch(r"[A-Za-z0-9_.\-]{1,100}", prop):
            raise DeploymentError(400, f"Invalid trait name {prop!r}: use letters, digits, '_', '-' or '.'.")
        if op not in SEGMENT_OPERATORS:
            raise DeploymentError(400, f"Operator must be one of {', '.join(SEGMENT_OPERATORS)}.")
        if op not in ("IS_SET", "IS_NOT_SET") and (val is None or str(val) == ""):
            raise DeploymentError(400, f"Condition on {prop!r} needs a value.")
        if val is not None and len(str(val)) > 1000:
            raise DeploymentError(400, "Condition values are limited to 1000 characters.")
        out.append({"property": prop, "operator": op, "value": None if val is None else str(val)})
    return {"conditions": out}


def validate_stages(stages: list[float] | None) -> list[float]:
    if not stages:
        return list(DEFAULT_STAGES)
    vals = [float(s) for s in stages]
    if not all(math.isfinite(v) for v in vals):
        raise DeploymentError(400, "Stages must be finite percentages.")
    if len(vals) > 10:
        raise DeploymentError(400, "At most 10 rollout stages.")
    if any(v <= 0 or v > 100 for v in vals) or any(b <= a for a, b in zip(vals, vals[1:])):
        raise DeploymentError(400, "Stages must be strictly increasing percentages between 0 (exclusive) and 100.")
    if vals[-1] != 100:
        raise DeploymentError(400, "The last stage must be 100%. Promotion to stable is still a separate explicit step.")
    return vals


@dataclass
class Change:
    action: str
    details: dict[str, Any]


def apply_release(db: Session, project: Project, dep: Deployment, plan: dict[str, Any], config_id: str) -> Change:
    """Mutate the deployment in memory for an approved release. The caller pushes to Flagsmith and commits."""
    strategy = plan["strategy"]
    before = {"stable": dep.stable_config_id, "candidate": dep.candidate_config_id, "candidate_pct": dep.candidate_pct,
              "strategy": dep.strategy, "status": dep.status}
    if dep.candidate_config_id:
        raise DeploymentError(409, "A candidate rollout is already in progress. Promote it or roll it back before "
                                   "applying another release.")
    if config_id == dep.stable_config_id:
        raise DeploymentError(409, "This configuration is already the stable configuration.")
    ro = rollout_state(dep)
    history = list((dep.flagsmith or {}).get("stable_history") or [])
    if strategy == "full":
        if dep.stable_config_id:
            history.append(dep.stable_config_id)
        dep.stable_config_id = config_id
        dep.candidate_config_id, dep.candidate_pct = None, 0.0
        dep.status = "active"
        ro = {}
    else:
        if not dep.stable_config_id:
            raise DeploymentError(409, "There is no stable configuration yet. The first release must use the full strategy.")
        dep.candidate_config_id = config_id
        dep.status = "rolling_out"
        if strategy == "canary":
            dep.candidate_pct = float(plan["target_pct"])
            ro = {"strategy": "canary"}
        elif strategy == "gradual":
            stages = plan["stages"]
            dep.candidate_pct = stages[0]
            ro = {"strategy": "gradual", "stages": stages, "stage_index": 0}
        elif strategy == "segment":
            dep.candidate_pct = 0.0
            ro = {"strategy": "segment", "segment": plan["segment"]}
    dep.strategy = strategy
    save_fs(dep, rollout=ro, stable_history=history[-20:])
    after = {"stable": dep.stable_config_id, "candidate": dep.candidate_config_id, "candidate_pct": dep.candidate_pct,
             "strategy": dep.strategy, "status": dep.status}
    return Change("rollout", {"before": before, "after": after, "rollout": ro})


def set_candidate_pct(dep: Deployment, pct: float) -> Change:
    if not dep.candidate_config_id:
        raise DeploymentError(409, "There is no candidate in rollout.")
    ro = rollout_state(dep)
    if ro.get("segment"):
        raise DeploymentError(409, "Segment releases route by segment membership, not by percentage.")
    if not 0 <= pct <= 100:
        raise DeploymentError(400, "Rollout percentage must be between 0 and 100.")
    before = dep.candidate_pct
    dep.candidate_pct = float(pct)
    if ro.get("strategy") == "gradual":
        stages = ro.get("stages") or DEFAULT_STAGES
        # keep the stage pointer on the highest stage reached so "advance" continues from there
        idx = max([i for i, s in enumerate(stages) if s <= pct] or [0])
        save_fs(dep, rollout={**ro, "stage_index": idx})
    return Change("rollout", {"candidate_pct_before": before, "candidate_pct_after": dep.candidate_pct,
                              "candidate": dep.candidate_config_id})


def advance_stage(dep: Deployment) -> Change:
    ro = rollout_state(dep)
    if not dep.candidate_config_id or ro.get("strategy") != "gradual":
        raise DeploymentError(409, "Only a gradual rollout in progress can be advanced.")
    stages = ro.get("stages") or DEFAULT_STAGES
    idx = int(ro.get("stage_index", 0))
    nxt = next((i for i, s in enumerate(stages) if s > float(dep.candidate_pct or 0)), None)
    if nxt is None:
        raise DeploymentError(409, "The rollout is at its final stage (100%). Promote the candidate to make it stable.")
    before = dep.candidate_pct
    dep.candidate_pct = stages[nxt]
    save_fs(dep, rollout={**ro, "stage_index": nxt})
    return Change("advance", {"stage_before": idx, "stage_after": nxt, "candidate_pct_before": before,
                              "candidate_pct_after": dep.candidate_pct, "stages": stages,
                              "candidate": dep.candidate_config_id})


def promote(dep: Deployment) -> Change:
    if not dep.candidate_config_id:
        raise DeploymentError(409, "There is no candidate to promote.")
    history = list((dep.flagsmith or {}).get("stable_history") or [])
    prev = dep.stable_config_id
    if prev:
        history.append(prev)
    dep.stable_config_id = dep.candidate_config_id
    dep.candidate_config_id, dep.candidate_pct = None, 0.0
    dep.status = "active"
    dep.strategy = "full"  # no rollout in progress any more
    save_fs(dep, rollout={}, stable_history=history[-20:])
    return Change("promote", {"previous_stable": prev, "stable": dep.stable_config_id})


def rollback(dep: Deployment) -> Change:
    if dep.candidate_config_id:
        cand, pct = dep.candidate_config_id, dep.candidate_pct
        dep.candidate_config_id, dep.candidate_pct = None, 0.0
        dep.status = "rolled_back"
        dep.strategy = "full"  # no rollout in progress any more
        save_fs(dep, rollout={})
        return Change("rollback", {"kind": "candidate_removed", "candidate": cand, "candidate_pct_before": pct,
                                   "stable": dep.stable_config_id})
    history = list((dep.flagsmith or {}).get("stable_history") or [])
    if not history:
        raise DeploymentError(409, "Nothing to roll back: there is no candidate and no previous stable configuration.")
    current = dep.stable_config_id
    dep.stable_config_id = history.pop()
    dep.status = "rolled_back"
    save_fs(dep, stable_history=history, rollout={})
    return Change("rollback", {"kind": "stable_restored", "from": current, "to": dep.stable_config_id})


def live_experiment(db: Session, dep: Deployment) -> Experiment | None:
    if not dep.live_experiment_id:
        return None
    return db.get(Experiment, dep.live_experiment_id)
