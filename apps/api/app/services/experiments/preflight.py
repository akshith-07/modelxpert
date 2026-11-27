"""Preflight checks run before an experiment is launched. Any "fail" blocks the launch;
the engine never substitutes a different model, prompt or dataset to make a check pass."""

from __future__ import annotations

from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import AIConfiguration, DatasetVersion, EvaluationSuite, Experiment, Sample
from app.services.evaluators import REGISTRY
from app.services.experiments.results import REPORT_MIN_IDENTITIES
from app.services.experiments.validate import validate_variants
from app.services.flagsmith import ManagementClient, event_payload, post_events
from app.services.processors import required_capability
from app.services.providers.llm import call_model


def _check(cid: str, label: str, status: str, detail: str = "") -> dict[str, Any]:
    return {"id": cid, "label": label, "status": status, "detail": detail}


def run_preflight(db: Session, exp: Experiment, live_calls: bool = True) -> dict[str, Any]:
    checks: list[dict[str, Any]] = []
    variants = list(exp.variants)
    configs = {c.id: c for c in db.scalars(select(AIConfiguration).where(
        AIConfiguration.id.in_([v.config_id for v in variants]), AIConfiguration.archived.is_(False)))}

    errors, warnings = validate_variants(exp.type, [
        {"key": v.key, "config_id": v.config_id, "allocation": v.allocation, "is_control": v.is_control} for v in variants
    ], configs)
    checks.append(_check("variants", "Variants match the experiment type", "fail" if errors else ("warn" if warnings else "ok"),
                         " ".join(errors + warnings)))
    cfgs = list(configs.values())
    if errors or not cfgs:
        return {"ok": False, "checks": checks}

    unpublished = [c.name for c in cfgs if c.prompt_version.status != "published"]
    checks.append(_check("prompts_frozen", "Prompt versions are published (immutable)",
                         "fail" if unpublished else "ok", f"Unpublished: {', '.join(unpublished)}" if unpublished else ""))
    disabled = [c.model.display_name for c in cfgs if not c.model.enabled or not c.model.provider.enabled]
    checks.append(_check("models_enabled", "Models and providers are enabled", "fail" if disabled else "ok", ", ".join(disabled)))

    suite = db.get(EvaluationSuite, exp.suite_id)
    sample_count = 0
    if exp.mode == "offline":
        dv = db.get(DatasetVersion, exp.dataset_version_id) if exp.dataset_version_id else None
        if not dv:
            checks.append(_check("dataset", "Dataset version selected", "fail", "Offline experiments need a frozen dataset version."))
        else:
            sample_count = db.scalar(select(func.count()).select_from(Sample).where(Sample.dataset_version_id == dv.id)) or 0
            if exp.sample_target:
                sample_count = min(sample_count, exp.sample_target)
            checks.append(_check("dataset_frozen", "Dataset version is frozen", "ok" if dv.status == "frozen" else "fail",
                                 f"v{dv.version}, {sample_count} samples"))
            per_variant = {v.key: sample_count * v.allocation / 100 * exp.rollout_pct / 100 for v in variants}
            low = {k: round(n) for k, n in per_variant.items() if n < REPORT_MIN_IDENTITIES}
            checks.append(_check("sample_size", "Expected inputs per variant", "warn" if low else "ok",
                                 (f"Below Flagsmith's reporting threshold of {REPORT_MIN_IDENTITIES} per variant: {low}. "
                                  if low else "") + "Reporting thresholds are not a guarantee of statistical significance."))
            # modality compatibility
            mimes = {row[0] for row in db.execute(select(Sample.input["mime_type"].as_string()).where(
                Sample.dataset_version_id == dv.id).distinct())}
            incompatible = []
            for c in cfgs:
                strategy = (c.processor or {}).get("strategy", "auto")
                for m in mimes:
                    need = required_capability({"mime_type": m}, strategy)
                    if need != "text" and need not in (c.model.capabilities or []):
                        incompatible.append(f"{c.model.display_name} cannot read {m} ({need})")
            checks.append(_check("modalities", "Models support the dataset's input types", "fail" if incompatible else "ok",
                                 "; ".join(sorted(set(incompatible)))))
            # references for evaluators that need them
            if suite:
                needs_ref = [e for e in suite.evaluators if REGISTRY.get(e.get("type"), {}).get("needs_reference") and e.get("required", True)]
                if needs_ref:
                    missing = db.scalar(select(func.count()).select_from(Sample).where(
                        Sample.dataset_version_id == dv.id, Sample.expected_output.is_(None))) or 0
                    checks.append(_check("references", "Expected outputs for reference-based evaluators",
                                         "warn" if missing else "ok",
                                         f"{missing} samples have no expected output and will be evaluated as unknown." if missing else ""))

    if not suite or not suite.evaluators:
        checks.append(_check("suite", "Evaluation suite has evaluators", "fail", "Choose a suite with at least one evaluator."))
    else:
        bad = [e.get("type") for e in suite.evaluators if e.get("type") not in REGISTRY]
        checks.append(_check("suite", "Evaluation suite is valid", "fail" if bad else "ok", f"Unknown evaluators: {bad}" if bad else
                             f"{len(suite.evaluators)} evaluators, identical for every variant"))
        if any(e.get("type") == "llm_judge" for e in suite.evaluators):
            if not suite.judge_model_id:
                checks.append(_check("judge", "Independent judge model", "fail", "LLM-as-a-judge needs a judge model."))
            elif suite.judge_model_id in {c.model_id for c in cfgs}:
                checks.append(_check("judge", "Independent judge model", "fail",
                                     "The judge model is also a variant: choose a model that is not being compared."))
            else:
                checks.append(_check("judge", "Independent judge model", "ok", "Judge is fixed and not one of the variants."))
        if any(e.get("type") == "human_review" and e.get("required", True) for e in suite.evaluators):
            checks.append(_check("human_review", "Required human review", "warn",
                                 "Success stays unknown until each output is reviewed, so no success events are sent before review."))

    # cost estimate
    if sample_count:
        priced = [c for c in cfgs if c.model.input_cost_per_mtok is not None or c.model.provider.kind in ("ollama",)]
        if len(priced) < len(cfgs):
            checks.append(_check("cost", "Cost estimate", "warn", "Some models have no configured price: cost will be recorded "
                                 "from provider usage where available, otherwise as unknown."))
        else:
            est = 0.0
            for v in variants:
                c = configs[v.config_id]
                n = sample_count * v.allocation / 100
                est += n * ((800 * (c.model.input_cost_per_mtok or 0) + 300 * (c.model.output_cost_per_mtok or 0)) / 1e6)
            over = exp.cost_budget_usd is not None and est > exp.cost_budget_usd
            checks.append(_check("cost", "Estimated cost within budget", "fail" if over else "ok",
                                 f"~${est:.4f} estimated (≈800 input / 300 output tokens per call)"
                                 + (f", budget ${exp.cost_budget_usd}" if exp.cost_budget_usd is not None else "")))

    # live model credential checks: one tiny real request per distinct model
    if live_calls:
        for c in {c.model_id: c for c in cfgs}.values():
            r = call_model(c.model.provider, c.model, [{"role": "user", "content": "Reply with the single word OK."}],
                           {"temperature": 0, "max_tokens": 5})
            checks.append(_check(f"model_{c.model_id}", f"{c.model.display_name} responds",
                                 "ok" if r.ok else "fail", f"{r.latency_ms} ms" if r.ok else (r.error or "")[:300]))

    # Flagsmith readiness
    try:
        mc = ManagementClient()
        conns = mc.warehouse_status()
        connected = [c for c in conns if c.get("status") == "connected"]
        checks.append(_check("warehouse", "Flagsmith warehouse connected", "ok" if connected else "fail",
                             connected[0].get("name", "") if connected else "Connect a warehouse in Flagsmith environment settings."))
        status, body = post_events([event_payload("mx_preflight_probe", f"preflight:{exp.id}")])
        checks.append(_check("events", "Flagsmith accepts events", "ok" if status < 300 else "fail",
                             f"HTTP {status}" + ("" if status < 300 else f": {body}")))
    except Exception as e:
        checks.append(_check("flagsmith", "Flagsmith reachable", "fail", str(e)[:300]))

    return {"ok": not any(c["status"] == "fail" for c in checks), "checks": checks}
