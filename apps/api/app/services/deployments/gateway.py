"""AI Gateway: route one production request through Flagsmith, execute exactly one model call, record a trace.

Routing order (first match wins):
  1. project disabled (mx_enabled_<slug> off)          -> refused, no model call
  2. kill switch on (mx_force_stable_<slug> on)        -> stable configuration ("kill_switch")
  3. linked live experiment running and the identity
     is enrolled by Flagsmith                           -> the experiment variant ("experiment"), with exposure and
                                                           outcome events sent through the outbox, like the runner
  4. mx_route_<slug> for the identity                   -> stable / candidate / identity override / segment
If Flagsmith cannot be reached, the deployment's stable configuration is used and the route is recorded as
"last_known_good". An experiment assignment is never invented.
"""

from __future__ import annotations

import hashlib
import json
import logging
from dataclasses import dataclass, field
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import AIConfiguration, Deployment, EvaluationSuite, Experiment, Project, Trace
from app.models_ext_deployments import GatewayCall
from app.services import events as outbox
from app.services.deployments import flag_names
from app.services.execution import Execution, execute
from app.services.experiments.provision import event_names
from app.services.experiments.provision import flag_name as experiment_flag_name
from app.services.experiments.runner import enqueue_outcome_events, trace_from_execution
from app.services.flagsmith import EXPOSURE_EVENT, sdk

log = logging.getLogger(__name__)


class GatewayError(Exception):
    def __init__(self, status: int, message: str, **extra):
        super().__init__(message)
        self.status = status
        self.message = message
        self.extra = extra


@dataclass
class FlagView:
    exists: bool
    enabled: bool = False
    value: str | None = None
    variant: str | None = None
    reason: str | None = None
    in_experiment: bool = False
    flagsmith_experiment_id: int | None = None


def _flag(flags, name: str) -> FlagView:
    try:
        f = flags.get_flag(name)
    except Exception:
        return FlagView(exists=False)
    if getattr(f, "is_default", False):
        return FlagView(exists=False)
    exp = getattr(f, "experiment", None)
    return FlagView(exists=True, enabled=bool(f.enabled), value=None if f.value is None else str(f.value),
                    variant=getattr(f, "variant", None), reason=getattr(f, "reason", None),
                    in_experiment=bool(exp and exp.in_experiment),
                    flagsmith_experiment_id=getattr(exp, "id", None) if exp else None)


@dataclass
class Route:
    decision: str  # experiment | deployment | override | segment | kill_switch | last_known_good
    config_id: str
    variant: str | None
    details: dict[str, Any] = field(default_factory=dict)
    experiment: Experiment | None = None


def request_hash(identity: str, inp: Any, metadata: dict, traits: dict) -> str:
    raw = json.dumps({"identity": identity, "input": inp, "metadata": metadata, "traits": traits}, sort_keys=True,
                     default=str)
    return hashlib.sha256(raw.encode()).hexdigest()


def _experiment_spent(db: Session, exp_id: str) -> float:
    return float(db.scalar(select(func.coalesce(func.sum(Trace.cost_usd), 0.0)).where(Trace.experiment_id == exp_id)) or 0.0)


def resolve_route(db: Session, project: Project, dep: Deployment, identity: str, traits: dict[str, Any]) -> Route:
    names = flag_names(project, dep)
    base = {"deployment_id": dep.id, "route_flag": names["route"], "notes": []}
    exp = db.get(Experiment, dep.live_experiment_id) if dep.live_experiment_id else None
    exp_ok = bool(exp and exp.project_id == project.id and exp.mode == "live" and exp.status == "running")
    try:
        flags = sdk().get_identity_flags(identity, traits=traits or {})
    except Exception as e:
        # Flagsmith unreachable: serve the recorded stable configuration, and say so.
        if not dep.enabled:
            raise GatewayError(503, "This project is disabled (last known state; Flagsmith is unreachable).")
        if not dep.stable_config_id:
            raise GatewayError(503, f"Flagsmith is unreachable and the project has no stable configuration: {str(e)[:200]}")
        details = {**base, "flagsmith_error": str(e)[:300], "source": "modelxpert_mirror"}
        if exp_ok:
            details["notes"].append("Live experiment skipped: Flagsmith assignment unavailable, no assignment was invented.")
        return Route("kill_switch" if dep.kill_switch else "last_known_good", dep.stable_config_id, "stable", details)

    enabled = _flag(flags, names["enabled"])
    if enabled.exists and not enabled.enabled:
        raise GatewayError(503, f"This project is disabled in Flagsmith ({names['enabled']}).")
    if not enabled.exists and not dep.enabled:
        raise GatewayError(503, "This project is disabled.")

    kill = _flag(flags, names["force_stable"])
    if (kill.enabled if kill.exists else dep.kill_switch):
        if not dep.stable_config_id:
            raise GatewayError(503, "Kill switch is on but the project has no stable configuration.")
        return Route("kill_switch", dep.stable_config_id, "stable",
                     {**base, "kill_switch_flag": names["force_stable"],
                      "source": "flagsmith" if kill.exists else "modelxpert_mirror"})

    if exp is not None and not exp_ok:
        base["notes"].append(f"Linked experiment {exp.id} is {exp.status} ({exp.mode}); production routing used.")
    if exp_ok:
        budget = exp.cost_budget_usd
        if budget is not None and _experiment_spent(db, exp.id) >= budget:
            base["notes"].append("Live experiment cost budget reached; production routing used.")
        else:
            ef = _flag(flags, experiment_flag_name(exp))
            if not ef.exists:
                base["notes"].append(f"Experiment flag {experiment_flag_name(exp)} not found in Flagsmith; production routing used.")
            elif not ef.in_experiment:
                base["notes"].append("Identity not enrolled in the live experiment (outside its rollout).")
            else:
                variants = {v.key: v for v in exp.variants}
                v = variants.get(ef.variant or "")
                if v is None or ef.value != v.config_id:
                    base["notes"].append(f"Flagsmith returned variant {ef.variant!r} / value {ef.value!r} that does not "
                                         "match the experiment; production routing used.")
                else:
                    return Route("experiment", v.config_id, v.key,
                                 {**base, "experiment_id": exp.id, "experiment_flag": experiment_flag_name(exp),
                                  "flagsmith_experiment_id": ef.flagsmith_experiment_id, "reason": ef.reason,
                                  "source": "flagsmith"}, experiment=exp)

    route = _flag(flags, names["route"])
    if not route.exists or not route.value:
        if not dep.stable_config_id:
            raise GatewayError(409, "No stable configuration is deployed for this project yet. Approve a release first.")
        return Route("last_known_good", dep.stable_config_id, "stable",
                     {**base, "flagsmith_error": f"Routing flag {names['route']} not found in Flagsmith",
                      "source": "modelxpert_mirror"})
    reason = route.reason or ""
    decision, variant = "deployment", "stable" if route.variant in (None, "control") else route.variant
    overrides = (dep.flagsmith or {}).get("overrides") or {}
    if "identity_overrides" in reason:
        decision, variant = "override", "override"
    elif "segment=" in reason:
        decision, variant = "segment", "candidate" if route.value == dep.candidate_config_id else "segment"
    details = {**base, "reason": route.reason, "flagsmith_variant": route.variant, "source": "flagsmith"}
    expected = {dep.stable_config_id, dep.candidate_config_id}
    if identity in overrides:
        expected.add(overrides[identity].get("config_id"))
    if route.value not in expected:
        details["drift"] = True
        details["notes"].append("Flagsmith returned a configuration that differs from the deployment recorded in "
                                "ModelXpert (changed directly in Flagsmith?). It was served as returned and flagged.")
    return Route(decision, route.value, variant, details)


def response_body(trace: Trace, call: GatewayCall | None, config: AIConfiguration | None, *, replay: bool) -> dict[str, Any]:
    model = config.model if config else None
    output = trace.parsed_output if trace.parsed_output is not None else trace.raw_output
    return {
        "request_id": trace.id, "status": trace.status, "configuration_id": trace.config_id,
        "model": model.model_id if model else None, "provider": model.provider.name if model else None,
        "output": output, "error": trace.error,
        "evaluation": {"success": trace.success, "quality_score": trace.quality_score},
        "usage": {"input_tokens": trace.input_tokens, "output_tokens": trace.output_tokens,
                  "estimated_cost_usd": trace.cost_usd, "latency_ms": trace.latency_ms},
        "routing": {"decision": trace.routing, "variant": trace.variant_key, **((call.routing if call else None) or {})},
        "idempotent_replay": replay,
    }


def run(db: Session, project: Project, dep: Deployment, route: Route, *, identity: str, inp: dict[str, Any],
        metadata: dict[str, Any], api_key_id: str | None, idem_key: str | None, req_hash: str) -> tuple[Trace, GatewayCall, Execution]:
    config = db.get(AIConfiguration, route.config_id)
    if not config or config.project_id != project.id:
        raise GatewayError(502, f"Flagsmith routed to configuration {route.config_id!r}, which does not belong to this "
                                "project. Nothing was executed.", routing=route.details)
    exp = route.experiment
    suite = None
    if exp is not None:
        suite = db.get(EvaluationSuite, exp.suite_id)
    elif project.default_suite_id:
        s = db.get(EvaluationSuite, project.default_suite_id)
        # production requests make exactly one model call: suites that need an LLM judge are skipped here
        if s and s.project_id == project.id and not s.judge_model_id:
            suite = s
        elif s and s.judge_model_id:
            route.details["notes"].append("Default suite uses an LLM judge; skipped so the request makes one model call.")
    try:
        ex = execute(db, config, inp, metadata, None, suite)
    except Exception as e:  # never lose the request: record it as an error trace
        log.exception("gateway execution failed")
        ex = Execution(config_id=config.id, ok=False, error=f"execution failed: {e}", error_type=type(e).__name__)

    store = project.store_payloads
    trace = trace_from_execution(
        ex, project_id=project.id, experiment_id=exp.id if exp else None, deployment_id=dep.id, source="gateway",
        routing=route.decision, variant_key=route.variant, identity=identity,
        input_payload=inp if store else None, sample_meta=metadata or {},
        events_status="pending" if exp else "none")
    if not store:
        trace.rendered_prompt, trace.raw_output = [], None
    db.add(trace)
    db.flush()
    call = GatewayCall(project_id=project.id, trace_id=trace.id, api_key_id=api_key_id, identity=identity,
                       idempotency_key=idem_key, request_hash=req_hash,
                       routing={**route.details, "decision": route.decision, "variant": route.variant,
                                "configuration_id": config.id})
    db.add(call)
    if exp is not None:
        outbox.enqueue(db, identity=identity, event=EXPOSURE_EVENT, value=route.variant,
                       feature_name=experiment_flag_name(exp), trace_id=trace.id, experiment_id=exp.id,
                       metadata={"experiment_id": route.details.get("flagsmith_experiment_id"), "channel": "gateway"})
        enqueue_outcome_events(db, trace, ex, event_names(exp), exp.id)
    return trace, call, ex
