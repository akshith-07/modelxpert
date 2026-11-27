"""Plugin-style evaluators.

Every evaluator is a pure function of (output, expected, context) that returns a standard result:
    {"evaluator_id", "type", "score" (0..1 or None), "status" (passed|failed|unknown|skipped), "details"}

Evaluators are identical for every variant of an experiment (the suite is frozen with the experiment),
so a comparison is never biased by evaluation. "unknown" means the evaluation could not be completed
(missing reference, infrastructure error) and is never counted as a pass or a fail.
"""

from __future__ import annotations

import json
import math
import re
import unicodedata
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

import httpx
import jsonschema

QUALITY_EXCLUDED = {"latency", "cost"}  # operational checks are not part of the quality score


@dataclass
class EvalContext:
    latency_ms: int | None = None
    cost_usd: float | None = None
    input_text: str | None = None
    output_schema: dict | None = None
    judge: Callable[[str], dict[str, Any]] | None = None  # returns {"ok", "text", "cost_usd"}
    judge_calls: int = 0
    judge_cost_usd: float | None = 0.0
    judge_cost_unknown: bool = False
    extra: dict[str, Any] = field(default_factory=dict)


def _result(ev: dict, status: str, score: float | None = None, **details: Any) -> dict[str, Any]:
    return {"evaluator_id": ev.get("id") or ev["type"], "type": ev["type"], "status": status,
            "score": None if score is None else round(float(score), 4), "details": details}


def get_path(obj: Any, path: str | None) -> Any:
    if not path:
        return obj
    cur = obj
    for part in path.split("."):
        if isinstance(cur, dict):
            cur = cur.get(part)
        elif isinstance(cur, list) and part.isdigit() and int(part) < len(cur):
            cur = cur[int(part)]
        else:
            return None
    return cur


def normalize(v: Any) -> str:
    s = v if isinstance(v, str) else json.dumps(v, sort_keys=True, ensure_ascii=False)
    s = unicodedata.normalize("NFKC", s).lower().strip()
    s = re.sub(r"[\s]+", " ", s)
    return re.sub(r"[^\w\s.@/-]", "", s)


def _num(v: Any) -> float | None:
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return float(v)
    if isinstance(v, str):
        s = re.sub(r"[^\d.\-]", "", v.replace(",", ""))
        try:
            return float(s) if s not in ("", "-", ".") else None
        except ValueError:
            return None
    return None


def _values_match(a: Any, b: Any, cfg: dict) -> bool:
    na, nb = _num(a), _num(b)
    if na is not None and nb is not None and (isinstance(b, (int, float)) or cfg.get("numeric_strings", True)):
        tol = float(cfg.get("abs_tol", 0.01))
        rel = float(cfg.get("rel_tol", 0.0))
        return math.isclose(na, nb, abs_tol=tol, rel_tol=rel)
    if a is None or b is None:
        return a is None and b is None
    return normalize(a) == normalize(b)


# ---------------------------------------------------------------- evaluators


def ev_json_schema(ev, output, expected, ctx: EvalContext):
    schema = ev.get("config", {}).get("schema") or ctx.output_schema
    if not schema:
        return _result(ev, "skipped", None, reason="no schema configured")
    if output is None or isinstance(output, str):
        return _result(ev, "failed", 0.0, reason="output is not valid JSON")
    errors = [e.message for e in jsonschema.Draft202012Validator(schema).iter_errors(output)]
    return _result(ev, "passed" if not errors else "failed", 1.0 if not errors else 0.0, errors=errors[:10])


def ev_exact(ev, output, expected, ctx):
    cfg = ev.get("config", {})
    exp = get_path(expected, cfg.get("expected_field"))
    if exp is None:
        return _result(ev, "unknown", None, reason="no expected output")
    out = get_path(output, cfg.get("output_field"))
    ok = out == exp
    return _result(ev, "passed" if ok else "failed", 1.0 if ok else 0.0, output=out, expected=exp)


def ev_normalized(ev, output, expected, ctx):
    cfg = ev.get("config", {})
    exp = get_path(expected, cfg.get("expected_field"))
    if exp is None:
        return _result(ev, "unknown", None, reason="no expected output")
    out = get_path(output, cfg.get("output_field"))
    ok = out is not None and normalize(out) == normalize(exp)
    return _result(ev, "passed" if ok else "failed", 1.0 if ok else 0.0, output=out, expected=exp)


def ev_field_accuracy(ev, output, expected, ctx):
    cfg = ev.get("config", {})
    if not isinstance(expected, dict):
        return _result(ev, "unknown", None, reason="expected output is not an object")
    if not isinstance(output, dict):
        return _result(ev, "failed", 0.0, reason="output is not an object")
    fields = cfg.get("fields") or list(expected.keys())
    critical = set(cfg.get("critical_fields") or [])
    correct, incorrect, missing = [], [], []
    for f in fields:
        exp_v = get_path(expected, f)
        out_v = get_path(output, f)
        if out_v is None and exp_v is not None:
            missing.append(f)
        elif _values_match(out_v, exp_v, cfg):
            correct.append(f)
        else:
            incorrect.append(f)
    unexpected = [k for k in output.keys() if k not in expected] if cfg.get("report_unexpected", True) else []
    score = len(correct) / len(fields) if fields else 0.0
    threshold = float(cfg.get("threshold", 1.0))
    critical_failed = [f for f in critical if f not in correct]
    ok = score >= threshold and not critical_failed
    return _result(ev, "passed" if ok else "failed", score, correct_fields=len(correct), incorrect_fields=incorrect,
                   missing_fields=missing, unexpected_fields=unexpected, critical_failed=critical_failed)


def ev_numeric_tolerance(ev, output, expected, ctx):
    cfg = ev.get("config", {})
    fields = cfg.get("fields") or ([cfg["field"]] if cfg.get("field") else [])
    if not fields:
        return _result(ev, "skipped", None, reason="no fields configured")
    checks, ok_n = {}, 0
    for f in fields:
        e, o = _num(get_path(expected, f)), _num(get_path(output, f))
        if e is None:
            checks[f] = "no reference"
            continue
        good = o is not None and math.isclose(o, e, abs_tol=float(cfg.get("abs_tol", 0.01)), rel_tol=float(cfg.get("rel_tol", 0.0)))
        checks[f] = "ok" if good else f"expected {e}, got {o}"
        ok_n += good
    scored = [f for f in fields if checks.get(f) != "no reference"]
    if not scored:
        return _result(ev, "unknown", None, reason="no reference values", checks=checks)
    score = ok_n / len(scored)
    return _result(ev, "passed" if score == 1.0 else "failed", score, checks=checks)


def ev_classification(ev, output, expected, ctx):
    cfg = ev.get("config", {})
    exp = get_path(expected, cfg.get("expected_field")) if isinstance(expected, dict) else expected
    if exp is None:
        return _result(ev, "unknown", None, reason="no expected label")
    out = get_path(output, cfg.get("output_field")) if isinstance(output, dict) else output
    if isinstance(out, str):
        label = out.strip().splitlines()[0] if out.strip() else ""
        label = re.sub(r"^(label|category|class)\s*[:=]\s*", "", label, flags=re.I).strip(" .\"'`*")
    else:
        label = out
    labels = cfg.get("labels")
    if labels and label is not None and normalize(label) not in {normalize(x) for x in labels}:
        return _result(ev, "failed", 0.0, predicted=label, expected=exp, reason="label not in allowed set")
    ok = label is not None and normalize(label) == normalize(exp)
    return _result(ev, "passed" if ok else "failed", 1.0 if ok else 0.0, predicted=label, expected=exp)


def ev_regex(ev, output, expected, ctx):
    cfg = ev.get("config", {})
    pattern = cfg.get("pattern")
    if not pattern:
        return _result(ev, "skipped", None, reason="no pattern")
    target = get_path(output, cfg.get("output_field"))
    s = target if isinstance(target, str) else json.dumps(target)
    matched = re.search(pattern, s or "", re.S | (re.I if cfg.get("ignore_case") else 0)) is not None
    ok = matched if cfg.get("must_match", True) else not matched
    return _result(ev, "passed" if ok else "failed", 1.0 if ok else 0.0, matched=matched)


def ev_keyword_coverage(ev, output, expected, ctx):
    cfg = ev.get("config", {})
    keywords = cfg.get("keywords") or (get_path(expected, cfg.get("expected_field") or "keywords") if isinstance(expected, dict) else None)
    if not keywords:
        return _result(ev, "unknown", None, reason="no keywords configured or in expected output")
    text = normalize(output if isinstance(output, str) else json.dumps(output))
    found = [k for k in keywords if normalize(k) in text]
    score = len(found) / len(keywords)
    ok = score >= float(cfg.get("threshold", 0.8))
    return _result(ev, "passed" if ok else "failed", score, found=found, missing=[k for k in keywords if k not in found])


def ev_latency(ev, output, expected, ctx):
    max_ms = ev.get("config", {}).get("max_ms")
    if ctx.latency_ms is None or max_ms is None:
        return _result(ev, "unknown", None, reason="latency or limit unknown")
    ok = ctx.latency_ms <= float(max_ms)
    return _result(ev, "passed" if ok else "failed", 1.0 if ok else 0.0, latency_ms=ctx.latency_ms, max_ms=max_ms)


def ev_cost(ev, output, expected, ctx):
    max_usd = ev.get("config", {}).get("max_usd")
    if ctx.cost_usd is None:
        return _result(ev, "unknown", None, reason="cost unknown for this model")
    if max_usd is None:
        return _result(ev, "skipped", None, reason="no limit")
    ok = ctx.cost_usd <= float(max_usd)
    return _result(ev, "passed" if ok else "failed", 1.0 if ok else 0.0, cost_usd=ctx.cost_usd, max_usd=max_usd)


JUDGE_INSTRUCTIONS = """You are an impartial evaluator. Score the RESPONSE against the RUBRIC.
Return only JSON: {"score": <number between 0 and 1>, "reason": "<one sentence>"}."""


def ev_llm_judge(ev, output, expected, ctx: EvalContext):
    cfg = ev.get("config", {})
    if ctx.judge is None:
        return _result(ev, "unknown", None, reason="no judge model configured")
    prompt = (f"RUBRIC:\n{cfg.get('rubric', 'Is the response correct, complete and faithful to the input?')}\n\n"
              f"INPUT:\n{(ctx.input_text or '')[:6000]}\n\n"
              f"REFERENCE (may be empty):\n{json.dumps(expected) if expected is not None else ''}\n\n"
              f"RESPONSE:\n{output if isinstance(output, str) else json.dumps(output)}")
    res = ctx.judge(JUDGE_INSTRUCTIONS + "\n\n" + prompt)
    ctx.judge_calls += 1
    if res.get("cost_usd") is None:
        ctx.judge_cost_unknown = True
    else:
        ctx.judge_cost_usd = (ctx.judge_cost_usd or 0.0) + res["cost_usd"]
    if not res.get("ok"):
        return _result(ev, "unknown", None, reason="judge call failed", error=res.get("error"))
    from app.services.prompts import parse_output

    parsed, err = parse_output(res.get("text"), "json")
    score = _num(parsed.get("score")) if isinstance(parsed, dict) else None
    if score is None:
        return _result(ev, "unknown", None, reason="judge returned no score", raw=(res.get("text") or "")[:300])
    score = max(0.0, min(1.0, score))
    ok = score >= float(cfg.get("threshold", 0.7))
    return _result(ev, "passed" if ok else "failed", score, reason=parsed.get("reason"))


def ev_human_review(ev, output, expected, ctx):
    return _result(ev, "unknown", None, needs_review=True, reason="awaiting human review")


def ev_webhook(ev, output, expected, ctx):
    cfg = ev.get("config", {})
    url = cfg.get("url")
    if not url or not url.startswith("https://"):
        return _result(ev, "skipped", None, reason="webhook URL must be https")
    try:
        r = httpx.post(url, json={"output": output, "expected": expected, "input": (ctx.input_text or "")[:8000]},
                       timeout=float(cfg.get("timeout_s", 10)))
        r.raise_for_status()
        body = r.json()
        score = _num(body.get("score"))
        passed = body.get("passed")
        status = "passed" if passed is True else "failed" if passed is False else "unknown"
        return _result(ev, status, score, response=body)
    except Exception as e:
        return _result(ev, "unknown", None, reason="webhook error", error=str(e)[:300])


REGISTRY: dict[str, dict[str, Any]] = {
    "json_schema": {"fn": ev_json_schema, "label": "JSON schema", "needs_reference": False},
    "exact": {"fn": ev_exact, "label": "Exact match", "needs_reference": True},
    "normalized": {"fn": ev_normalized, "label": "Normalized match", "needs_reference": True},
    "field_accuracy": {"fn": ev_field_accuracy, "label": "Field accuracy", "needs_reference": True},
    "numeric_tolerance": {"fn": ev_numeric_tolerance, "label": "Numeric tolerance", "needs_reference": True},
    "classification": {"fn": ev_classification, "label": "Classification accuracy", "needs_reference": True},
    "regex": {"fn": ev_regex, "label": "Regex validation", "needs_reference": False},
    "keyword_coverage": {"fn": ev_keyword_coverage, "label": "Keyword coverage", "needs_reference": False},
    "llm_judge": {"fn": ev_llm_judge, "label": "LLM-as-a-judge", "needs_reference": False},
    "human_review": {"fn": ev_human_review, "label": "Human review", "needs_reference": False},
    "webhook": {"fn": ev_webhook, "label": "Custom webhook", "needs_reference": False},
    "latency": {"fn": ev_latency, "label": "Latency", "needs_reference": False},
    "cost": {"fn": ev_cost, "label": "Cost", "needs_reference": False},
}


@dataclass
class SuiteOutcome:
    results: list[dict[str, Any]]
    success: bool | None  # None = unknown (a required evaluator could not decide)
    quality_score: float | None
    needs_review: bool
    unknown_evaluations: int


def run_suite(evaluators: list[dict], policy: dict | None, output: Any, expected: Any, ctx: EvalContext,
              output_error: str | None = None) -> SuiteOutcome:
    results: list[dict[str, Any]] = []
    for ev in evaluators:
        spec = REGISTRY.get(ev.get("type"))
        if not spec:
            results.append(_result(ev, "unknown", None, reason=f"unknown evaluator type {ev.get('type')}"))
            continue
        try:
            results.append(spec["fn"](ev, output, expected, ctx))
        except Exception as e:  # evaluator infrastructure failure: never a pass or a fail
            results.append(_result(ev, "unknown", None, reason="evaluator error", error=str(e)[:300]))
    by_id = {r["evaluator_id"]: r for r in results}
    required = [by_id[e.get("id") or e["type"]] for e in evaluators if e.get("required", True)]
    if output_error and output is None:
        success: bool | None = False
    elif any(r["status"] == "failed" for r in required):
        success = False
    elif any(r["status"] == "unknown" for r in required):
        success = None
    else:
        success = True
    weights = {e.get("id") or e["type"]: float(e.get("weight", 1.0)) for e in evaluators}
    scored = [(r["score"], weights.get(r["evaluator_id"], 1.0)) for r in results
              if r["score"] is not None and r["type"] not in QUALITY_EXCLUDED]
    quality = sum(s * w for s, w in scored) / sum(w for _, w in scored) if scored and sum(w for _, w in scored) else None
    min_score = (policy or {}).get("min_score")
    if success is True and min_score is not None and quality is not None and quality < float(min_score):
        success = False
    return SuiteOutcome(
        results=results, success=success, quality_score=None if quality is None else round(quality, 4),
        needs_review=any(r["details"].get("needs_review") for r in results),
        unknown_evaluations=sum(1 for r in results if r["status"] == "unknown"),
    )
