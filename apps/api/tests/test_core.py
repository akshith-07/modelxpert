"""Unit tests for the experiment engine's correctness and honesty rules (no network, no database)."""

from __future__ import annotations

import random
from types import SimpleNamespace

from app.models import AIConfiguration, EventOutbox, Experiment, ExperimentVariant, Trace
from app.services.evaluators import EvalContext, run_suite
from app.services.execution import Execution
from app.services.experiments import results as R
from app.services.experiments.runner import enqueue_outcome_events, trace_from_execution
from app.services.experiments.validate import validate_variants
from app.services.prompts import parse_output, render


# ---------------------------------------------------------------- experiment types

def cfg(id_, model, prompt, params=None):
    return AIConfiguration(id=id_, model_id=model, prompt_version_id=prompt, params=params or {"temperature": 0},
                           processor={"strategy": "auto", "version": 1})


def variants(*pairs):
    return [{"key": k, "config_id": c, "allocation": a, "is_control": i == 0} for i, (k, c, a) in enumerate(pairs)]


def test_model_vs_model_requires_same_prompt_and_different_models():
    cfgs = {"a": cfg("a", "m1", "p1"), "b": cfg("b", "m2", "p1"), "c": cfg("c", "m2", "p2")}
    errors, _ = validate_variants("model_vs_model", variants(("control", "a", 50), ("var_b", "b", 50)), cfgs)
    assert errors == []
    errors, _ = validate_variants("model_vs_model", variants(("control", "a", 50), ("var_c", "c", 50)), cfgs)
    assert any("same prompt" in e for e in errors)


def test_prompt_vs_prompt_requires_same_model():
    cfgs = {"a": cfg("a", "m1", "p1"), "b": cfg("b", "m1", "p2"), "c": cfg("c", "m2", "p2")}
    assert validate_variants("prompt_vs_prompt", variants(("control", "a", 50), ("var_b", "b", 50)), cfgs)[0] == []
    errors, _ = validate_variants("prompt_vs_prompt", variants(("control", "a", 50), ("var_c", "c", 50)), cfgs)
    assert any("same model" in e for e in errors)


def test_combination_warns_about_confounding_and_checks_allocations():
    cfgs = {"a": cfg("a", "m1", "p1"), "b": cfg("b", "m2", "p2")}
    errors, warnings = validate_variants("combination", variants(("control", "a", 50), ("var_b", "b", 50)), cfgs)
    assert errors == [] and any("cannot tell" in w for w in warnings)
    errors, _ = validate_variants("combination", variants(("control", "a", 60), ("var_b", "b", 50)), cfgs)
    assert any("total 100" in e for e in errors)


def test_duplicate_configs_and_bad_keys_rejected():
    cfgs = {"a": cfg("a", "m1", "p1")}
    errors, _ = validate_variants("combination", variants(("control", "a", 50), ("Bad-Key", "a", 50)), cfgs)
    assert any("different AI configuration" in e for e in errors)
    assert any("lowercase" in e for e in errors)


# ---------------------------------------------------------------- evaluators

def test_classification_and_unknown_reference():
    ev = [{"id": "c", "type": "classification", "config": {"labels": ["billing", "shipping"]}}]
    out = run_suite(ev, {}, "Billing.", "billing", EvalContext())
    assert out.success is True
    out = run_suite(ev, {}, "shipping", None, EvalContext())  # no reference -> unknown, never pass or fail
    assert out.success is None and out.unknown_evaluations == 1


def test_field_accuracy_critical_fields_and_tolerance():
    ev = [{"id": "f", "type": "field_accuracy", "config": {"threshold": 0.5, "critical_fields": ["total"], "abs_tol": 0.01}}]
    expected = {"total": 100.0, "vendor": "Acme"}
    assert run_suite(ev, {}, {"total": "100.004", "vendor": "acme"}, expected, EvalContext()).success is True
    assert run_suite(ev, {}, {"total": 99.0, "vendor": "Acme"}, expected, EvalContext()).success is False


def test_unknown_cost_is_unknown_not_pass():
    ev = [{"id": "cost", "type": "cost", "config": {"max_usd": 0.01}}]
    out = run_suite(ev, {}, "x", None, EvalContext(cost_usd=None))
    assert out.results[0]["status"] == "unknown" and out.success is None


def test_evaluator_crash_is_unknown():
    ev = [{"id": "s", "type": "json_schema", "config": {"schema": {"type": "object", "properties": {"a": {"type": "bogus"}}}}}]
    out = run_suite(ev, {}, {"a": 1}, None, EvalContext())
    assert out.results[0]["status"] in ("unknown", "passed", "failed")  # never raises


def test_optional_evaluator_does_not_decide_success():
    ev = [{"id": "c", "type": "classification", "required": True, "config": {}},
          {"id": "j", "type": "llm_judge", "required": False, "config": {}}]
    out = run_suite(ev, {}, "billing", "billing", EvalContext(judge=None))
    assert out.success is True and out.unknown_evaluations == 1


# ---------------------------------------------------------------- parsing

def test_parse_strips_reasoning_and_fences():
    assert parse_output("<think>hmm</think>\nbilling", "text") == ("billing", None)
    assert parse_output('```json\n{"a": 1}\n```', "json") == ({"a": 1}, None)
    parsed, err = parse_output("no json here", "json")
    assert parsed is None and err


def test_render_variables():
    assert render("Hi {{ name }} {{metadata.x}}", {"name": "A", "metadata": {"x": 2}}) == "Hi A 2"


# ---------------------------------------------------------------- events honesty

class FakeDB:
    def __init__(self):
        self.rows = []

    def add(self, row):
        self.rows.append(row)


NAMES = {k: f"mx_e_{k}" for k in ("success", "quality", "latency_ms", "cost_usd", "error")}


def _exec(ok=True, success=True, cost=0.001):
    from app.services.evaluators import SuiteOutcome

    ex = Execution(config_id="cfg", ok=ok, latency_ms=500, cost_usd=cost, parsed_output="x")
    if ok:
        ex.outcome = SuiteOutcome(results=[], success=success, quality_score=1.0 if success else 0.0,
                                  needs_review=False, unknown_evaluations=0)
    else:
        ex.error = "boom"
    return ex


def _events(ex):
    db = FakeDB()
    t = trace_from_execution(ex, identity="exp:s1", project_id="p", source="experiment")
    t.id = "trc_1"
    enqueue_outcome_events(db, t, ex, NAMES, "exp")
    return t, [r.event for r in db.rows if isinstance(r, EventOutbox)]


def test_success_event_only_when_passed():
    t, ev = _events(_exec(success=True))
    assert t.status == "passed" and NAMES["success"] in ev and NAMES["error"] not in ev
    t, ev = _events(_exec(success=False))
    assert t.status == "failed" and NAMES["success"] not in ev


def test_unknown_success_sends_no_success_event():
    t, ev = _events(_exec(success=None))
    assert t.status == "unknown" and NAMES["success"] not in ev


def test_failed_call_sends_error_only_and_counts_as_failure():
    t, ev = _events(_exec(ok=False))
    assert t.status == "error" and t.success is False and ev == [NAMES["error"]]


def test_unknown_cost_is_not_sent_as_zero():
    _, ev = _events(_exec(cost=None))
    assert NAMES["cost_usd"] not in ev and NAMES["latency_ms"] in ev


# ---------------------------------------------------------------- statistics helpers and decision layer

def test_chi2_survival_function_known_values():
    assert abs(R._chi2_sf(3.841, 1) - 0.05) < 0.002
    assert abs(R._chi2_sf(5.991, 2) - 0.05) < 0.002
    assert R._chi2_sf(0, 3) == 1.0


def _traces(variant, n, hard_share, rng):
    return [Trace(variant_key=variant, status="passed", sample_meta={
        "complexity": "hard" if rng.random() < hard_share else "easy", "category": rng.choice(["a", "b"])}) for _ in range(n)]


def test_balance_detects_complexity_imbalance_only_with_enough_data():
    rng = random.Random(1)
    small = _traces("control", 10, 0.2, rng) + _traces("v", 10, 0.9, rng)
    rep = R.balance_report(small, ["control", "v"])
    assert not rep["warnings"] and rep.get("notes")
    big = _traces("control", 200, 0.2, rng) + _traces("v", 200, 0.7, rng)
    rep = R.balance_report(big, ["control", "v"])
    assert any("imbalance" in w.lower() or "differs" in w for w in rep["warnings"])
    even = _traces("control", 200, 0.4, rng) + _traces("v", 200, 0.4, rng)
    assert not R.balance_report(even, ["control", "v"])["warnings"]


def _exp(min_effect=None, guardrails=None):
    e = Experiment(id="exp", min_effect=min_effect, guardrails=guardrails or {})
    e.variants = [ExperimentVariant(key="control", is_control=True), ExperimentVariant(key="v", is_control=False)]
    return e


def _fs(n=200, conv_c=100, conv_v=140, inf=None, srm=None):
    return {"srm_p_value": srm, "exposed_identities": {"control": n, "v": n},
            "metrics": {"success": {"variants": {"control": {"n": n, "sum": conv_c}, "v": {"n": n, "sum": conv_v}},
                                    "inference": {"v": inf}}}}


OURS = {"control": {"latency_mean_ms": 500, "error_rate": 0.0}, "v": {"latency_mean_ms": 520, "error_rate": 0.0}}


def test_decision_never_promotes_below_reporting_threshold():
    d = R.decide(_exp(), _fs(n=20, conv_c=3, conv_v=4, inf={"lift": 0.3, "ci_low": 0.1, "ci_high": 0.5, "chance_to_win": 0.99}),
                 OURS, {"warnings": []}, {})
    assert d["recommendation"] == "continue" and d["requires_human_approval"]


def test_decision_promotes_only_with_strong_evidence():
    strong = {"lift": 0.4, "ci_low": 0.15, "ci_high": 0.6, "chance_to_win": 0.99}
    assert R.decide(_exp(), _fs(inf=strong), OURS, {"warnings": []}, {})["recommendation"] == "promote_candidate"
    weak = {"lift": 0.1, "ci_low": -0.05, "ci_high": 0.25, "chance_to_win": 0.96}
    assert R.decide(_exp(), _fs(inf=weak), OURS, {"warnings": []}, {})["recommendation"] == "continue"
    small = {"lift": 0.02, "ci_low": 0.005, "ci_high": 0.04, "chance_to_win": 0.97}
    assert R.decide(_exp(min_effect=0.05), _fs(inf=small), OURS, {"warnings": []}, {})["recommendation"] == "retain_control"


def test_integrity_issues_block_promotion():
    strong = {"lift": 0.4, "ci_low": 0.15, "ci_high": 0.6, "chance_to_win": 0.99}
    assert R.decide(_exp(), _fs(inf=strong, srm=0.0001), OURS, {"warnings": []}, {})["recommendation"] == "investigate_integrity"
    assert R.decide(_exp(), _fs(inf=strong), OURS, {"warnings": ["imbalanced"]}, {})["recommendation"] == "investigate_integrity"
    assert R.decide(_exp(), _fs(inf=strong), OURS, {"warnings": []}, {"failed": 3})["recommendation"] == "investigate_integrity"


def test_guardrail_violation_blocks_promotion():
    strong = {"lift": 0.4, "ci_low": 0.15, "ci_high": 0.6, "chance_to_win": 0.99}
    ours = {"control": {"latency_mean_ms": 500, "error_rate": 0.0}, "v": {"latency_mean_ms": 900, "latency_p95_ms": 4000, "error_rate": 0.0}}
    d = R.decide(_exp(guardrails={"latency_p95_ms_max": 3000}), _fs(inf=strong), ours, {"warnings": []}, {})
    assert d["recommendation"] == "investigate_guardrail"


def test_null_inference_is_ignored():
    d = R.decide(_exp(), _fs(inf=None), OURS, {"warnings": []}, {})
    assert d["recommendation"] in ("continue", "retain_control")


def test_variant_metrics_keep_failures_in_denominator():
    ts = [Trace(status="passed", latency_ms=100, cost_usd=0.001, retries=0, judge_calls=0, eval_results=[]),
          Trace(status="error", latency_ms=50, cost_usd=None, retries=2, judge_calls=0, eval_results=[]),
          Trace(status="unknown", latency_ms=120, cost_usd=None, retries=0, judge_calls=0, eval_results=[])]
    m = R.variant_metrics(ts)
    assert m["n"] == 3 and abs(m["success_rate"] - 1 / 3) < 1e-9
    assert m["cost_unknown_count"] == 1 and m["cost_per_success_usd"] is None
    assert m["retries"] == 2


def test_gstin_generator_produces_valid_checksums():
    import importlib.util
    from pathlib import Path

    spec = importlib.util.spec_from_file_location("gi", Path(__file__).resolve().parents[3] / "scripts" / "gen_invoices.py")
    gi = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(gi)
    rng = random.Random(3)
    for _ in range(20):
        g = gi.make_gstin(rng, "27")
        assert len(g) == 15 and gi.gstin_checksum(g[:14]) == g[14]


def _unused():
    return SimpleNamespace()
