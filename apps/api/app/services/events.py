"""Reliable Flagsmith event delivery (outbox pattern).

Events are written to the event_outbox table in the same transaction as the trace, then delivered to the
Flagsmith events API in batches with retries. Each event keeps its own delivery status, so nothing is lost
silently and the UI can show exactly what reached Flagsmith.
"""

from __future__ import annotations

import logging
import time
from typing import Any

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.db import SessionLocal, utcnow
from app.models import EventOutbox, Trace
from app.services.flagsmith import event_payload, post_events

log = logging.getLogger(__name__)
MAX_ATTEMPTS = 6  # permanent rejections
MAX_TRANSIENT_ATTEMPTS = 40  # timeouts / 5xx / connection errors (rides out a Flagsmith outage)
BATCH = 200


def enqueue(db: Session, *, identity: str, event: str, value: float | str | None = None, trace_id: str | None = None,
            experiment_id: str | None = None, feature_name: str | None = None, metadata: dict | None = None) -> EventOutbox:
    numeric = isinstance(value, (int, float)) and not isinstance(value, bool)
    row = EventOutbox(trace_id=trace_id, experiment_id=experiment_id, identity=identity, event=event,
                      value=float(value) if numeric else None,
                      value_text=None if value is None or numeric else str(value),
                      feature_name=feature_name, meta=metadata or {}, created_at=utcnow())
    db.add(row)
    return row


def _payload(row: EventOutbox) -> dict[str, Any]:
    value: Any = row.value_text if row.value_text is not None else row.value
    return event_payload(row.event, row.identity, value=value, feature_name=row.feature_name,
                         metadata=row.meta, timestamp=row.created_at)


def deliver_pending(limit: int = 2000, experiment_id: str | None = None) -> dict[str, int]:
    """Deliver pending events. Safe to call concurrently-ish (rows are claimed by status)."""
    delivered = failed = 0
    with SessionLocal() as db:
        q = select(EventOutbox).where(EventOutbox.status == "pending").order_by(EventOutbox.created_at).limit(limit)
        if experiment_id:
            q = q.where(EventOutbox.experiment_id == experiment_id)
        rows = list(db.scalars(q))
        for i in range(0, len(rows), BATCH):
            batch = rows[i:i + BATCH]
            payloads = [_payload(r) for r in batch]
            ok = False
            err = None
            transient = True
            for attempt in range(3):
                try:
                    status, body = post_events(payloads)
                    if status < 300:
                        rejected = {int(x.get("index", -1)) for x in (body.get("rejected") or [])} if isinstance(body, dict) else set()
                        now = utcnow()
                        for idx, r in enumerate(batch):
                            r.attempts += 1
                            if idx in rejected:
                                r.status, r.last_error = "failed", "rejected by Flagsmith"
                                failed += 1
                            else:
                                r.status, r.delivered_at = "delivered", now
                                delivered += 1
                        ok = True
                        break
                    err = f"status {status}: {str(body)[:300]}"
                    if status in (400, 401, 403, 404, 413):
                        transient = False
                        break  # not retryable
                except Exception as e:  # connection problems: retry
                    err = str(e)
                time.sleep(0.5 * 2 ** attempt)
            if not ok:
                for r in batch:
                    r.attempts += 1
                    r.last_error = (err or "")[:500]
                    if r.attempts >= (MAX_TRANSIENT_ATTEMPTS if transient else MAX_ATTEMPTS):
                        r.status = "failed"
                        failed += 1
            db.commit()
        _sync_trace_status(db, {r.trace_id for r in rows if r.trace_id})
        db.commit()
    return {"delivered": delivered, "failed": failed, "seen": len(rows)}


def _sync_trace_status(db: Session, trace_ids: set[str]) -> None:
    for tid in trace_ids:
        statuses = set(db.scalars(select(EventOutbox.status).where(EventOutbox.trace_id == tid)))
        status = "failed" if "failed" in statuses else "pending" if "pending" in statuses else "delivered"
        db.execute(update(Trace).where(Trace.id == tid).values(events_status=status))


def retry_failed(db: Session, experiment_id: str) -> int:
    """Put failed events back in the queue (their original timestamps are kept)."""
    n = db.execute(update(EventOutbox).where(EventOutbox.experiment_id == experiment_id, EventOutbox.status == "failed")
                   .values(status="pending", attempts=0, last_error=None)).rowcount
    db.commit()
    return n


def outbox_stats(db: Session, experiment_id: str) -> dict[str, int]:
    from sqlalchemy import func

    rows = db.execute(select(EventOutbox.status, func.count()).where(EventOutbox.experiment_id == experiment_id)
                      .group_by(EventOutbox.status)).all()
    return {s: n for s, n in rows}
