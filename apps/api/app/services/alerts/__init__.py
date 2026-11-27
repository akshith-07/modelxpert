"""Alert rules: compute a health metric over a time window and open an alert event when it crosses a threshold.

Design rules:
- Every value is computed from stored traces / outbox rows. When a window has fewer requests than the rule's
  `min_requests`, the rule is reported as "insufficient data" and never fires (minimum-request guard).
- Unknown evaluations are excluded from success rate; unknown cost is excluded from average cost and reported
  separately through `unknown_cost_rate`.
- Playground runs are paired comparisons outside any experiment or production traffic, so they are excluded.
- While a rule has an open or acknowledged event, no duplicate event is created for it.
- Evaluations are serialised with a Postgres advisory lock so several API processes never double-fire.
"""

from __future__ import annotations

import ipaddress
import logging
import math
import os
import socket
import threading
from dataclasses import dataclass
from datetime import timedelta
from typing import Any
from urllib.parse import urlparse

import httpx
from sqlalchemy import and_, func, or_, select, text
from sqlalchemy.orm import Session

from app.db import SessionLocal, utcnow
from app.models import AlertEvent, AlertRule, AuditLog, EventOutbox, Experiment, Project, Trace

log = logging.getLogger(__name__)

ADVISORY_LOCK_KEY = 73_110_421  # arbitrary, unique to the alert evaluator
INTERVAL_S = 60
ACTIVE_STATUSES = ("open", "acknowledged")
COUNTED_SOURCES = ("experiment", "gateway")

METRICS: dict[str, dict[str, Any]] = {
    "success_rate": {
        "label": "Success rate", "unit": "ratio", "default_comparator": "lt",
        "description": "Passed / (passed + failed + error) requests in the window. Unknown evaluations are excluded "
                       "from both sides; the minimum-request guard counts only requests with a known outcome.",
    },
    "error_rate": {
        "label": "Error rate", "unit": "ratio", "default_comparator": "gt",
        "description": "Requests that errored (provider, parsing or routing errors) / all completed requests.",
    },
    "p95_latency_ms": {
        "label": "p95 latency", "unit": "ms", "default_comparator": "gt",
        "description": "95th percentile end-to-end latency over requests with a recorded latency.",
    },
    "avg_cost_usd": {
        "label": "Average cost per request", "unit": "usd", "default_comparator": "gt",
        "description": "Mean model cost over requests whose cost is known. Requests with unknown cost are excluded "
                       "(see unknown cost rate), never counted as $0.",
    },
    "unknown_cost_rate": {
        "label": "Unknown cost rate", "unit": "ratio", "default_comparator": "gt",
        "description": "Share of non-error requests whose cost could not be determined (missing pricing or token usage).",
    },
    "event_delivery_failures": {
        "label": "Flagsmith event delivery failures", "unit": "count", "default_comparator": "gt",
        "description": "Number of experiment events that permanently failed delivery to Flagsmith. The minimum-request "
                       "guard counts all events created in the window.",
    },
}
COMPARATORS = {"lt": "below", "gt": "above"}


@dataclass
class MetricValue:
    value: float | None
    requests: int
    detail: dict[str, Any]


# ---------------------------------------------------------------- metric computation

def _trace_filter(project_id: str, since):
    return and_(Trace.project_id == project_id, Trace.created_at >= since, Trace.source.in_(COUNTED_SOURCES),
                Trace.status != "pending")


def compute_metric(db: Session, project_id: str, metric: str, window_minutes: int) -> MetricValue:
    if metric not in METRICS:
        raise ValueError(f"Unknown metric {metric!r}")
    since = utcnow() - timedelta(minutes=window_minutes)
    where = _trace_filter(project_id, since)

    if metric in ("success_rate", "error_rate"):
        counts = dict(db.execute(select(Trace.status, func.count()).where(where).group_by(Trace.status)).all())
        passed, failed, error = counts.get("passed", 0), counts.get("failed", 0), counts.get("error", 0)
        unknown = counts.get("unknown", 0)
        total = sum(counts.values())
        detail = {"passed": passed, "failed": failed, "error": error, "unknown": unknown, "total": total}
        if metric == "success_rate":
            n = passed + failed + error
            return MetricValue(passed / n if n else None, n, detail)
        return MetricValue(error / total if total else None, total, detail)

    if metric == "p95_latency_ms":
        q = select(func.count(Trace.latency_ms),
                   func.percentile_cont(0.95).within_group(Trace.latency_ms.asc())).where(where, Trace.latency_ms.isnot(None))
        n, p95 = db.execute(q).one()
        return MetricValue(float(p95) if n and p95 is not None else None, int(n or 0), {"with_latency": int(n or 0)})

    if metric == "avg_cost_usd":
        n, avg, total = db.execute(select(func.count(Trace.cost_usd), func.avg(Trace.cost_usd), func.count())
                                   .where(where)).one()
        return MetricValue(float(avg) if n and avg is not None else None, int(n or 0),
                           {"known_cost": int(n or 0), "unknown_cost": int((total or 0) - (n or 0))})

    if metric == "unknown_cost_rate":
        total, known = db.execute(select(func.count(), func.count(Trace.cost_usd)).where(where, Trace.status != "error")).one()
        total, known = int(total or 0), int(known or 0)
        return MetricValue((total - known) / total if total else None, total,
                           {"unknown_cost": total - known, "known_cost": known})

    # event_delivery_failures: outbox rows for this project's traces or experiments
    project_traces = select(Trace.id).where(Trace.project_id == project_id)
    project_exps = select(Experiment.id).where(Experiment.project_id == project_id)
    ev_where = and_(EventOutbox.created_at >= since,
                    or_(EventOutbox.trace_id.in_(project_traces), EventOutbox.experiment_id.in_(project_exps)))
    counts = dict(db.execute(select(EventOutbox.status, func.count()).where(ev_where).group_by(EventOutbox.status)).all())
    total = sum(counts.values())
    return MetricValue(float(counts.get("failed", 0)) if total else None, total,
                       {"failed": counts.get("failed", 0), "pending": counts.get("pending", 0),
                        "delivered": counts.get("delivered", 0), "total": total})


def format_value(metric: str, value: float | None) -> str:
    if value is None:
        return "no data"
    unit = METRICS[metric]["unit"]
    if unit == "ratio":
        return f"{value * 100:.1f}%"
    if unit == "ms":
        return f"{value:.0f} ms"
    if unit == "usd":
        return f"${value:.6f}"
    return f"{value:g}"


def breached(rule: AlertRule, value: float | None) -> bool:
    if value is None:
        return False
    return value < rule.threshold if rule.comparator == "lt" else value > rule.threshold


def rule_status(db: Session, rule: AlertRule) -> dict[str, Any]:
    """Current value of a rule without side effects."""
    m = compute_metric(db, rule.project_id, rule.metric, rule.window_minutes)
    insufficient = m.requests < rule.min_requests
    return {"value": m.value, "requests": m.requests, "detail": m.detail, "insufficient_data": insufficient,
            "breached": (not insufficient) and breached(rule, m.value),
            "formatted": format_value(rule.metric, m.value)}


# ---------------------------------------------------------------- webhooks

def _private_host(host: str) -> bool:
    if host in ("localhost",) or host.endswith(".localhost") or host.endswith(".local") or host.endswith(".internal"):
        return True
    try:
        ip = ipaddress.ip_address(host)
        return ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast or ip.is_unspecified
    except ValueError:
        return False


def validate_webhook_url(url: str) -> str:
    """Raise ValueError with a helpful message when the URL is not an acceptable public https endpoint."""
    url = url.strip()
    p = urlparse(url)
    if p.scheme != "https":
        raise ValueError("Webhook URL must use https://")
    if not p.hostname:
        raise ValueError("Webhook URL must include a host name")
    if p.username or p.password:
        raise ValueError("Webhook URL must not embed credentials; use a secret path or query token instead")
    if _private_host(p.hostname.lower()):
        raise ValueError("Webhook URL must point to a public host (private, loopback and link-local addresses are blocked)")
    if len(url) > 500:
        raise ValueError("Webhook URL must be at most 500 characters")
    return url


def _resolves_to_private(host: str) -> bool:
    try:
        infos = socket.getaddrinfo(host, 443, proto=socket.IPPROTO_TCP)
    except socket.gaierror:
        return False  # the POST will fail with a clear DNS error
    return any(_private_host(info[4][0]) for info in infos)


def send_webhook(url: str, payload: dict[str, Any]) -> dict[str, Any]:
    try:
        validate_webhook_url(url)
        host = urlparse(url).hostname or ""
        if _resolves_to_private(host):
            return {"ok": False, "error": "host resolves to a private address; delivery blocked"}
        r = httpx.post(url, json=payload, timeout=5.0, follow_redirects=False,
                       headers={"User-Agent": "ModelXpert-Alerts/1.0"})
        return {"ok": r.status_code < 300, "status": r.status_code}
    except Exception as e:  # network errors must never break evaluation
        return {"ok": False, "error": str(e)[:300]}


# ---------------------------------------------------------------- evaluation

def _fire(db: Session, rule: AlertRule, project: Project, status: dict[str, Any]) -> AlertEvent:
    word = COMPARATORS[rule.comparator]
    msg = (f"{METRICS[rule.metric]['label']} is {status['formatted']}, {word} the threshold of "
           f"{format_value(rule.metric, rule.threshold)}, over the last {rule.window_minutes} min "
           f"({status['requests']} requests).")
    ev = AlertEvent(rule_id=rule.id, project_id=rule.project_id, value=float(status["value"]), message=msg, status="open",
                    created_at=utcnow())
    db.add(ev)
    db.flush()
    db.add(AuditLog(workspace_id=project.workspace_id, actor_id=None, action="alert.fire", entity_type="alert_event",
                    entity_id=ev.id, details={"rule_id": rule.id, "rule": rule.name, "metric": rule.metric,
                                              "value": status["value"], "threshold": rule.threshold,
                                              "requests": status["requests"]}))
    return ev


def _webhook_payload(rule: AlertRule, ev: AlertEvent, project: Project, status: dict[str, Any]) -> dict[str, Any]:
    return {"type": "modelxpert.alert", "project": {"id": project.id, "name": project.name},
            "rule": {"id": rule.id, "name": rule.name, "metric": rule.metric, "comparator": rule.comparator,
                     "threshold": rule.threshold, "window_minutes": rule.window_minutes},
            "event": {"id": ev.id, "value": ev.value, "message": ev.message, "status": ev.status,
                      "created_at": ev.created_at.isoformat()},
            "requests": status["requests"]}


def evaluate_alerts(project_id: str | None = None, wait_for_lock: bool = False) -> dict[str, Any]:
    """Evaluate all enabled rules (optionally for one project). Returns a summary per rule."""
    results: list[dict[str, Any]] = []
    webhooks: list[tuple[str, dict[str, Any], str, str]] = []
    with SessionLocal() as db:
        if wait_for_lock:
            db.execute(text("SELECT pg_advisory_xact_lock(:k)"), {"k": ADVISORY_LOCK_KEY})
        elif not db.execute(text("SELECT pg_try_advisory_xact_lock(:k)"), {"k": ADVISORY_LOCK_KEY}).scalar():
            return {"skipped": "another evaluator is running", "results": []}
        q = select(AlertRule).where(AlertRule.enabled.is_(True))
        if project_id:
            q = q.where(AlertRule.project_id == project_id)
        for rule in db.scalars(q.order_by(AlertRule.created_at)):
            project = db.get(Project, rule.project_id)
            if project is None:
                continue
            sp = db.begin_nested()  # a failing rule must not abort the transaction holding the advisory lock
            try:
                st = rule_status(db, rule)
                sp.commit()
            except Exception as e:
                sp.rollback()
                log.exception("alert rule %s failed to evaluate", rule.id)
                results.append({"rule_id": rule.id, "error": str(e)[:300]})
                continue
            res = {"rule_id": rule.id, "name": rule.name, **st, "fired": False}
            if st["breached"]:
                active = db.scalar(select(AlertEvent).where(AlertEvent.rule_id == rule.id,
                                                            AlertEvent.status.in_(ACTIVE_STATUSES)).limit(1))
                if active:
                    res["active_event_id"] = active.id
                else:
                    ev = _fire(db, rule, project, st)
                    res.update(fired=True, event_id=ev.id)
                    if rule.webhook_url:
                        webhooks.append((rule.webhook_url, _webhook_payload(rule, ev, project, st), ev.id,
                                         project.workspace_id))
            results.append(res)
        db.commit()  # releases the advisory lock

    if webhooks:
        with SessionLocal() as db:
            for url, payload, ev_id, ws_id in webhooks:
                outcome = send_webhook(url, payload)
                db.add(AuditLog(workspace_id=ws_id, actor_id=None, action="alert.webhook", entity_type="alert_event",
                                entity_id=ev_id, details={"host": urlparse(url).hostname, **outcome}))
                for r in results:
                    if r.get("event_id") == ev_id:
                        r["webhook"] = outcome
            db.commit()
    return {"evaluated_at": utcnow().isoformat(), "results": results}


# ---------------------------------------------------------------- background scheduler

SCHEDULER: dict[str, Any] = {"running": False, "interval_s": INTERVAL_S, "last_run_at": None, "last_error": None,
                             "last_fired": 0}
_thread_lock = threading.Lock()
_thread: threading.Thread | None = None
_stop = threading.Event()


def _loop() -> None:
    _stop.wait(10)  # let the API finish starting
    while not _stop.is_set():
        try:
            out = evaluate_alerts()
            SCHEDULER.update(last_run_at=utcnow().isoformat(), last_error=None,
                             last_fired=sum(1 for r in out.get("results", []) if r.get("fired")))
        except Exception as e:
            log.exception("alert evaluation failed")
            SCHEDULER.update(last_run_at=utcnow().isoformat(), last_error=str(e)[:300])
        _stop.wait(INTERVAL_S)


def start_scheduler() -> bool:
    """Start the evaluator thread once per process. Returns True when a thread was started."""
    global _thread
    if os.environ.get("MODELXPERT_DISABLE_ALERTS", "").lower() in ("1", "true", "yes"):
        return False
    with _thread_lock:
        if _thread is not None and _thread.is_alive():
            return False
        _stop.clear()
        _thread = threading.Thread(target=_loop, name="modelxpert-alert-evaluator", daemon=True)
        _thread.start()
        SCHEDULER["running"] = True
        return True


def scheduler_state() -> dict[str, Any]:
    return {**SCHEDULER, "running": bool(_thread and _thread.is_alive())}


def validate_threshold(metric: str, threshold: float) -> None:
    if not math.isfinite(threshold):
        raise ValueError("Threshold must be a finite number")
    unit = METRICS[metric]["unit"]
    if unit == "ratio" and not 0 <= threshold <= 1:
        raise ValueError("Rate thresholds are fractions between 0 and 1 (for example 0.95 for 95%)")
    if threshold < 0:
        raise ValueError("Threshold cannot be negative for this metric")
