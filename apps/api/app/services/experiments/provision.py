"""Create the Flagsmith resources for an experiment. Idempotent and resumable: every created id is
saved on the experiment as soon as it exists, and re-running finds existing resources instead of duplicating them."""

from __future__ import annotations

from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified

from app.models import Experiment
from app.services.flagsmith import ManagementClient

# event suffix -> (aggregation, direction, expected_direction, description)
METRICS: dict[str, tuple[str, str, str, str]] = {
    "success": ("occurrence", "up", "increase", "Task passed every required evaluation (primary metric)"),
    "quality": ("mean", "up", "increase", "Mean evaluator quality score (0-1)"),
    "latency_ms": ("mean", "down", "not_increase", "Model latency in milliseconds (guardrail)"),
    "cost_usd": ("mean", "down", "not_increase", "Model cost in USD when known (guardrail)"),
    "error": ("occurrence", "down", "decrease", "Model or provider execution error"),
}


def flag_name(exp: Experiment) -> str:
    return f"mx_exp_{exp.slug}"


def event_names(exp: Experiment) -> dict[str, str]:
    return {k: f"mx_{exp.slug}_{k}" for k in METRICS}


def _save(db: Session, exp: Experiment, **updates) -> None:
    exp.flagsmith = {**(exp.flagsmith or {}), **updates}
    flag_modified(exp, "flagsmith")
    db.commit()


def provision(db: Session, exp: Experiment, mc: ManagementClient | None = None) -> dict:
    mc = mc or ManagementClient()
    fs = dict(exp.flagsmith or {})
    variants = list(exp.variants)
    control = next(v for v in variants if v.is_control)
    name = flag_name(exp)

    # 1. multivariate flag; control value = control configuration id
    feature_id = fs.get("feature_id")
    if not feature_id:
        existing = mc.find_feature(name)
        feature = existing or mc.create_feature(
            name, multivariate=True, initial_value=control.config_id,
            description=f"ModelXpert experiment {exp.name}: value is the AI configuration id",
        )
        feature_id = feature["id"]
        _save(db, exp, feature_id=feature_id, feature_name=name)

    # 2. keyed variants (value = configuration id)
    options = {o.get("key"): o for o in mc.list_mv_options(feature_id)}
    for v in variants:
        if v.is_control:
            continue
        opt = options.get(v.key) or mc.create_mv_option(feature_id, v.key, v.config_id)
        if opt.get("string_value") not in (None, v.config_id):
            raise RuntimeError(f"Flagsmith option {v.key} points to {opt.get('string_value')}, expected {v.config_id}")
        v.flagsmith_option_id = opt["id"]
    db.commit()

    # 3. metrics with experiment-specific event names
    events = event_names(exp)
    metric_ids = dict(fs.get("metric_ids") or {})
    if len(metric_ids) < len(METRICS):
        by_name = {m["name"]: m for m in mc.list_metrics()}
        for key, (agg, direction, _exp_dir, desc) in METRICS.items():
            if key in metric_ids:
                continue
            m = by_name.get(events[key]) or mc.create_metric(events[key], events[key], agg, direction, desc)
            metric_ids[key] = m["id"]
            _save(db, exp, metric_ids=metric_ids, events=events)

    # 4. native experiment
    fs_exp_id = (exp.flagsmith or {}).get("experiment_id")
    if not fs_exp_id:
        title = f"{exp.name} ({exp.slug})"
        found = next((e for e in mc.list_experiments() if e.get("name") == title), None)
        if not found:
            body = {
                "feature": feature_id, "name": title, "hypothesis": exp.hypothesis,
                "metrics": [{"metric": str(metric_ids[k]), "expected_direction": METRICS[k][2]} for k in METRICS],
                "experiment_rollout": {
                    "enabled": True, "rollout_percentage": exp.rollout_pct,
                    "feature_state_value": {"type": "string", "value": control.config_id},
                    "multivariate_feature_state_values": [
                        {"multivariate_feature_option": v.flagsmith_option_id, "percentage_allocation": v.allocation}
                        for v in variants if not v.is_control
                    ],
                },
            }
            found = mc.create_experiment(body)
        fs_exp_id = found["id"]
        _save(db, exp, experiment_id=fs_exp_id, primary_metric_id=metric_ids["success"])

    # 5. start and confirm running
    state = mc.get_experiment(fs_exp_id)
    if state.get("status") == "created":
        state = mc.start_experiment(fs_exp_id)
    if state.get("status") != "running":
        state = mc.get_experiment(fs_exp_id)
    if state.get("status") != "running":
        raise RuntimeError(f"Flagsmith experiment {fs_exp_id} is {state.get('status')}, expected running")
    _save(db, exp, status="running")
    return exp.flagsmith
