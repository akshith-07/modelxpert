"""Experiment analytics.

Statistical results (lift, credible interval, chance to beat control, sample-ratio check) come from
Flagsmith's native experimentation engine. ModelXpert adds AI-specific operational metrics computed from
its own traces, input-balance checks, and a decision layer that never declares a winner on weak evidence.
"""

from __future__ import annotations

import math
from collections import Counter, defaultdict
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.db import SessionLocal, utcnow
from app.models import Experiment, Trace
from app.services.events import outbox_stats
from app.services.flagsmith import ManagementClient

REPORT_MIN_IDENTITIES = 50  # Flagsmith shows results from here: a reporting threshold, not significance
REPORT_MIN_CONVERSIONS = 5
WIN_PROB = 0.95
SRM_P = 0.001
COMPLEXITY_KEYS = ("complexity", "difficulty")
MIN_BALANCE_N = 30  # inputs per variant before balance warnings are meaningful
COMPLEXITY_ORDER = {"easy": 1, "simple": 1, "low": 1, "medium": 2, "moderate": 2, "hard": 3, "complex": 3, "high": 3}


# ---------------------------------------------------------------- Flagsmith results

def refresh_results(exp_id: str, force: bool = True) -> dict | None:
    with SessionLocal() as db:
        exp = db.get(Experiment, exp_id)
        fs_id = (exp.flagsmith or {}).get("experiment_id")
        if not fs_id:
            return None
        mc = ManagementClient()
        if force:
            mc.refresh_results(fs_id)
        data = mc.get_results(fs_id)
        # refresh is asynchronous on some deployments: poll briefly for a fresh payload
        import time

        for _ in range(10):
            res = data.get("results") or {}
            if res.get("payload") is not None or res.get("last_error_at"):
                break
            time.sleep(1)
            data = mc.get_results(fs_id)
        exp.last_results = data
        exp.last_results_at = utcnow()
        db.commit()
        return data


def flagsmith_summary(exp: Experiment) -> dict[str, Any]:
    """Parse the native Flagsmith payload into per-metric, per-variant numbers."""
    data = exp.last_results or {}
    res = (data.get("results") or {})
    payload = res.get("payload") or {}
    fs = exp.flagsmith or {}
    metric_ids = fs.get("metric_ids") or {}
    by_id = {v: k for k, v in metric_ids.items()}
    metrics: dict[str, Any] = {}
    for m in payload.get("metrics", []):
        key = by_id.get(m.get("metric_id"), str(m.get("metric_id")))
        metrics[key] = {"variants": m.get("variants", {}), "inference": m.get("inference", {})}
    exposures = (data.get("exposures") or {}).get("payload") or {}
    exposed: Counter = Counter()
    for p in (exposures.get("timeseries") or {}).get("points", []):
        exposed.update(p.get("new_identities", {}))
    return {
        "as_of": res.get("as_of"), "last_error_at": res.get("last_error_at"), "is_final": res.get("is_final"),
        "srm_p_value": payload.get("srm_p_value"), "metrics": metrics,
        "exposed_identities": dict(exposed), "excluded_identities": exposures.get("excluded_identities"),
        "dashboard_url": None,
    }


# ---------------------------------------------------------------- ModelXpert metrics

def _pct(values: list[float], q: float) -> float | None:
    if not values:
        return None
    s = sorted(values)
    k = (len(s) - 1) * q
    f, c = math.floor(k), math.ceil(k)
    return s[f] if f == c else s[f] + (s[c] - s[f]) * (k - f)


def variant_metrics(traces: list[Trace]) -> dict[str, Any]:
    n = len(traces)
    by = Counter(t.status for t in traces)
    passed, failed, errors, unknown = by["passed"], by["failed"], by["error"], by["unknown"]
    lat = [t.latency_ms for t in traces if t.latency_ms is not None and t.status != "error"]
    known_cost = [t.cost_usd for t in traces if t.cost_usd is not None]
    unknown_cost = sum(1 for t in traces if t.cost_usd is None and t.status != "error")
    q = [t.quality_score for t in traces if t.quality_score is not None]
    schema_checks = [r for t in traces for r in (t.eval_results or []) if r.get("type") == "json_schema" and r.get("status") in ("passed", "failed")]
    total_cost = sum(known_cost) if known_cost else None
    return {
        "n": n, "passed": passed, "failed": failed, "errors": errors, "unknown": unknown,
        # denominator = every assigned input, matching Flagsmith's conversions / exposed identities
        "success_rate": passed / n if n else None,
        "decided_success_rate": passed / (passed + failed) if (passed + failed) else None,
        "error_rate": errors / n if n else None,
        "quality_mean": sum(q) / len(q) if q else None,
        "schema_validity": (sum(1 for r in schema_checks if r["status"] == "passed") / len(schema_checks)) if schema_checks else None,
        "latency_mean_ms": sum(lat) / len(lat) if lat else None,
        "latency_p50_ms": _pct(lat, 0.5), "latency_p95_ms": _pct(lat, 0.95), "latency_p99_ms": _pct(lat, 0.99),
        "input_tokens": sum(t.input_tokens or 0 for t in traces), "output_tokens": sum(t.output_tokens or 0 for t in traces),
        "cost_total_usd": total_cost, "cost_mean_usd": (total_cost / len(known_cost)) if known_cost else None,
        "cost_unknown_count": unknown_cost,
        "cost_per_success_usd": (total_cost / passed) if (total_cost is not None and passed and not unknown_cost) else None,
        "retries": sum(t.retries or 0 for t in traces),
        "judge_calls": sum(t.judge_calls or 0 for t in traces),
        "judge_cost_usd": sum(t.judge_cost_usd or 0 for t in traces) if any(t.judge_cost_usd for t in traces) else None,
        "unknown_evaluations": sum(1 for t in traces for r in (t.eval_results or []) if r.get("status") == "unknown"),
        "events": Counter(t.events_status for t in traces),
    }


def category_breakdown(traces: list[Trace], key: str) -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = defaultdict(dict)
    groups: dict[tuple[str, str], list[Trace]] = defaultdict(list)
    for t in traces:
        cat = (t.sample_meta or {}).get(key)
        if cat is None or isinstance(cat, (dict, list)):
            continue
        groups[(str(cat), t.variant_key or "?")].append(t)
    for (cat, var), ts in groups.items():
        passed = sum(1 for t in ts if t.status == "passed")
        out[cat][var] = {"n": len(ts), "passed": passed, "success_rate": passed / len(ts)}
    return dict(out)


# ---------------------------------------------------------------- balance checks

def _chi2_sf(x: float, k: int) -> float:
    """Survival function of the chi-square distribution (regularized upper incomplete gamma)."""
    if x <= 0 or k <= 0:
        return 1.0
    a, z = k / 2.0, x / 2.0
    if z < a + 1:  # series for the lower gamma, then complement
        term = summ = 1.0 / a
        for n in range(1, 500):
            term *= z / (a + n)
            summ += term
            if abs(term) < abs(summ) * 1e-12:
                break
        lower = summ * math.exp(-z + a * math.log(z) - math.lgamma(a))
        return max(0.0, 1.0 - lower)
    # continued fraction for the upper gamma
    b, c, d = z + 1 - a, 1e300, 1 / (z + 1 - a)
    h = d
    for i in range(1, 500):
        an = -i * (i - a)
        b += 2
        d = an * d + b
        d = 1e-300 if abs(d) < 1e-300 else d
        c = b + an / c
        c = 1e-300 if abs(c) < 1e-300 else c
        d = 1 / d
        delta = d * c
        h *= delta
        if abs(delta - 1) < 1e-12:
            break
    return math.exp(-z + a * math.log(z) - math.lgamma(a)) * h


def balance_report(traces: list[Trace], variants: list[str]) -> dict[str, Any]:
    """Compare the input mix each variant received, per metadata field."""
    fields: dict[str, Counter] = defaultdict(Counter)
    per: dict[str, dict[str, Counter]] = defaultdict(lambda: defaultdict(Counter))
    for t in traces:
        if t.status == "excluded" or not t.variant_key:
            continue
        for k, v in (t.sample_meta or {}).items():
            if isinstance(v, (dict, list)) or v is None:
                continue
            fields[k][str(v)] += 1
            per[k][t.variant_key][str(v)] += 1
    report: dict[str, Any] = {"fields": {}, "warnings": []}
    for k, totals in fields.items():
        cats = list(totals.keys())
        if len(cats) < 2 or len(cats) > 25:
            continue
        table = {var: {c: per[k][var][c] for c in cats} for var in variants}
        n = sum(totals.values())
        chi2 = 0.0
        for var in variants:
            row_n = sum(table[var].values())
            for c in cats:
                exp_n = row_n * totals[c] / n if n else 0
                if exp_n > 0:
                    chi2 += (table[var][c] - exp_n) ** 2 / exp_n
        dof = (len(variants) - 1) * (len(cats) - 1)
        p = _chi2_sf(chi2, dof) if dof > 0 else 1.0
        min_expected = min((sum(table[v].values()) * totals[c] / n) for v in variants for c in cats) if n else 0
        report["fields"][k] = {"categories": cats, "table": table, "chi2": round(chi2, 3), "p_value": p,
                               "reliable": min_expected >= 5}
        if p < 0.01 and min_expected >= 5:
            report["warnings"].append(f'Input mix differs between variants for "{k}" (p={p:.4f}). '
                                      "Compare category-level results before trusting the overall result.")
    for key in COMPLEXITY_KEYS:
        if key not in fields:
            continue
        means: dict[str, float | None] = {}
        values: dict[str, list[float]] = {}
        for var in variants:
            vals: list[float] = []
            for c, cnt in per[key][var].items():
                score = COMPLEXITY_ORDER.get(c.lower()) if not c.replace(".", "", 1).isdigit() else float(c)
                if score is not None:
                    vals += [score] * cnt
            values[var] = vals
            means[var] = sum(vals) / len(vals) if vals else None
        # Standardized mean difference (SMD) between each variant and the pooled sample. |SMD| > 0.2 is a
        # common imbalance threshold; it is only evaluated once every variant has enough inputs to be meaningful.
        pooled = [x for v in values.values() for x in v]
        sd = (sum((x - sum(pooled) / len(pooled)) ** 2 for x in pooled) / (len(pooled) - 1)) ** 0.5 if len(pooled) > 1 else 0.0
        smd = {v: ((means[v] - sum(pooled) / len(pooled)) / sd if sd and means[v] is not None else 0.0) for v in variants}
        min_n = min((len(v) for v in values.values()), default=0)
        report["complexity_means"] = {"field": key, "means": means, "smd": smd, "min_n": min_n,
                                      "checked": min_n >= MIN_BALANCE_N}
        if min_n < MIN_BALANCE_N:
            report.setdefault("notes", []).append(
                f'Too few inputs per variant (minimum {min_n}) to check "{key}" balance reliably; '
                f"it is checked from {MIN_BALANCE_N} per variant.")
        else:
            worst = max(smd, key=lambda v: abs(smd[v]))
            if abs(smd[worst]) > 0.2:
                direction = "harder" if smd[worst] > 0 else "easier"
                report["warnings"].append(
                    f'Complexity imbalance: variant "{worst}" received {direction} inputs than average '
                    f"(standardized difference {smd[worst]:+.2f}; means "
                    f"{', '.join(f'{v}: {m:.2f}' for v, m in means.items() if m is not None)}).")
    return report


# ---------------------------------------------------------------- decision layer

def decide(exp: Experiment, fs: dict[str, Any], ours: dict[str, dict], balance: dict, outbox: dict[str, int]) -> dict[str, Any]:
    """Recommendation only. Promotion always requires an authorised human to approve a release."""
    reasons: list[str] = []
    control = next((v.key for v in exp.variants if v.is_control), "control")
    exposed = fs.get("exposed_identities") or {}
    primary = (fs.get("metrics") or {}).get("success") or {}
    # Flagsmith returns null inference for a variant until it has enough data
    inference = {k: v for k, v in (primary.get("inference") or {}).items() if v}
    conv = {k: (v or {}).get("sum") for k, v in (primary.get("variants") or {}).items()}

    integrity_issues = []
    srm = fs.get("srm_p_value")
    if srm is not None and srm < SRM_P:
        integrity_issues.append(f"Flagsmith sample-ratio check failed (p={srm:.5f}): traffic split does not match the allocation.")
    if outbox.get("pending"):
        integrity_issues.append(f"{outbox['pending']} events are still waiting to reach Flagsmith.")
    if outbox.get("failed"):
        integrity_issues.append(f"{outbox['failed']} events failed to reach Flagsmith.")
    integrity_issues += balance.get("warnings", [])

    below = [k for k in [v.key for v in exp.variants] if (exposed.get(k) or 0) < REPORT_MIN_IDENTITIES
             or (conv.get(k) or 0) < REPORT_MIN_CONVERSIONS]
    if not fs.get("metrics"):
        return {"recommendation": "continue", "label": "No Flagsmith results yet",
                "reasons": ["Refresh results once events have been delivered."], "integrity_issues": integrity_issues,
                "best_variant": None, "requires_human_approval": True}
    if below:
        reasons.append(f"Below Flagsmith's reporting threshold ({REPORT_MIN_IDENTITIES} identities and "
                       f"{REPORT_MIN_CONVERSIONS} conversions per variant) for: {', '.join(below)}. "
                       "Reaching it only means results are shown, not that they are significant.")

    best, best_p = None, -1.0
    for var, inf in inference.items():
        p = inf.get("chance_to_win")
        if p is not None and p > best_p:
            best, best_p = var, p
    rec, label = "continue", "Inconclusive: continue collecting data"
    if integrity_issues:
        rec, label = "investigate_integrity", "Investigate experiment integrity before deciding"
        reasons += integrity_issues
    elif below:
        rec, label = "continue", "Collecting data"
    elif best is not None and best_p >= WIN_PROB:
        inf = inference[best]
        lift, ci_low = inf.get("lift"), inf.get("ci_low")
        guard = _guardrails(exp, ours, best, control)
        if ci_low is not None and ci_low <= 0:
            rec, label = "continue", "Inconclusive: credible interval still includes no improvement"
            reasons.append(f"{best}: chance to beat control {best_p:.1%}, but the interval ({ci_low:+.1%} to "
                           f"{inf.get('ci_high', 0):+.1%}) includes zero.")
        elif exp.min_effect is not None and lift is not None and lift < exp.min_effect:
            rec, label = "retain_control", "Improvement smaller than the minimum meaningful effect"
            reasons.append(f"{best}: lift {lift:+.1%} is below the predefined target {exp.min_effect:+.1%}.")
        elif guard:
            rec, label = "investigate_guardrail", "Winner violates a guardrail"
            reasons += guard
        else:
            rec, label = "promote_candidate", f"Evidence supports promoting {best}: needs human approval"
            reasons.append(f"{best}: chance to beat control {best_p:.1%}, lift {lift:+.1%} "
                           f"(95% interval {ci_low:+.1%} to {inf.get('ci_high', 0):+.1%}).")
    elif inference and all((i.get("chance_to_win") or 0) <= 1 - WIN_PROB for i in inference.values()):
        rec, label = "retain_control", "Control is better than every challenger"
        reasons.append("Every challenger has at most a 5% chance of beating control.")
    else:
        reasons.append(f"Best challenger: {best} with {best_p:.1%} chance to beat control (needs {WIN_PROB:.0%}).")
    return {"recommendation": rec, "label": label, "reasons": reasons, "integrity_issues": integrity_issues,
            "best_variant": best, "best_chance_to_win": best_p if best else None, "requires_human_approval": True}


def _guardrails(exp: Experiment, ours: dict[str, dict], best: str, control: str) -> list[str]:
    out = []
    g = exp.guardrails or {}
    b, c = ours.get(best) or {}, ours.get(control) or {}
    if g.get("latency_p95_ms_max") and (b.get("latency_p95_ms") or 0) > g["latency_p95_ms_max"]:
        out.append(f"{best}: P95 latency {b['latency_p95_ms']:.0f} ms exceeds the {g['latency_p95_ms_max']} ms guardrail.")
    if g.get("cost_mean_usd_max") and b.get("cost_mean_usd") is not None and b["cost_mean_usd"] > g["cost_mean_usd_max"]:
        out.append(f"{best}: mean cost ${b['cost_mean_usd']:.5f} exceeds the ${g['cost_mean_usd_max']} guardrail.")
    if g.get("max_latency_increase_pct") and b.get("latency_mean_ms") and c.get("latency_mean_ms"):
        inc = b["latency_mean_ms"] / c["latency_mean_ms"] - 1
        if inc * 100 > g["max_latency_increase_pct"]:
            out.append(f"{best}: mean latency is {inc:+.0%} vs control (limit +{g['max_latency_increase_pct']}%).")
    if g.get("max_cost_increase_pct") and b.get("cost_mean_usd") and c.get("cost_mean_usd"):
        inc = b["cost_mean_usd"] / c["cost_mean_usd"] - 1
        if inc * 100 > g["max_cost_increase_pct"]:
            out.append(f"{best}: mean cost is {inc:+.0%} vs control (limit +{g['max_cost_increase_pct']}%).")
    if b.get("error_rate") is not None and c.get("error_rate") is not None and b["error_rate"] > c["error_rate"] + 0.05:
        out.append(f"{best}: error rate {b['error_rate']:.1%} vs control {c['error_rate']:.1%}.")
    if b.get("cost_unknown_count"):
        out.append(f"{best}: cost is unknown for {b['cost_unknown_count']} requests, so the cost guardrail cannot be verified.")
    return out


def metric_coverage(db: Session, exp: Experiment) -> dict[str, dict[str, int]]:
    """How many identities per variant actually reported each metric event. Flagsmith averages mean metrics over
    every exposed identity, so identities without a value (unknown cost, failed call) pull the mean towards 0."""
    from app.models import EventOutbox

    names = {v: k for k, v in ((exp.flagsmith or {}).get("events") or {}).items()}
    if not names:
        return {}
    rows = db.execute(select(EventOutbox.event, Trace.variant_key, func.count(func.distinct(EventOutbox.identity)))
                      .join(Trace, Trace.id == EventOutbox.trace_id)
                      .where(EventOutbox.experiment_id == exp.id, EventOutbox.event.in_(list(names)))
                      .group_by(EventOutbox.event, Trace.variant_key)).all()
    out: dict[str, dict[str, int]] = defaultdict(dict)
    for event, variant, n in rows:
        out[names[event]][variant] = n
    return dict(out)


def full_report(db: Session, exp: Experiment) -> dict[str, Any]:
    traces = list(db.scalars(select(Trace).where(Trace.experiment_id == exp.id)))
    assigned = [t for t in traces if t.variant_key and t.status != "excluded"]
    keys = [v.key for v in exp.variants]
    ours = {k: variant_metrics([t for t in assigned if t.variant_key == k]) for k in keys}
    meta_keys = sorted({k for t in assigned for k, v in (t.sample_meta or {}).items() if isinstance(v, (str, int, bool))})
    categories = {k: category_breakdown(assigned, k) for k in meta_keys if len({str((t.sample_meta or {}).get(k)) for t in assigned}) <= 25}
    balance = balance_report(assigned, keys)
    fs = flagsmith_summary(exp)
    coverage = metric_coverage(db, exp)
    # Flagsmith divides mean metrics by every exposed identity: a mean is only exact when every identity sent a value
    fs["coverage"] = {m: {k: {"with_value": coverage.get(m, {}).get(k, 0), "assigned": ours[k]["n"],
                              "complete": coverage.get(m, {}).get(k, 0) >= ours[k]["n"]}
                          for k in keys} for m in ("quality", "latency_ms", "cost_usd")}
    ob = outbox_stats(db, exp.id)
    return {
        "flagsmith": fs, "variants": ours, "categories": categories, "balance": balance, "outbox": ob,
        "decision": decide(exp, fs, ours, balance, ob),
        "totals": {"traces": len(traces), "assigned": len(assigned),
                   "excluded": sum(1 for t in traces if t.status == "excluded"),
                   "assignment_errors": sum(1 for t in traces if not t.variant_key and t.status == "error")},
    }
