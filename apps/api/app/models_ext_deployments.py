"""Extra tables for the Deployment Center and the AI Gateway.

gateway_calls  - one row per /api/v1/execute request that produced a trace: which API key made it, a hash of the
                 request (to detect Idempotency-Key reuse with a different body) and the full routing decision.
gateway_events - every outcome event received on /api/v1/events, whether or not it was forwarded to Flagsmith.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import JSON, Boolean, DateTime, Float, ForeignKey, String
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base, new_id, utcnow


class GatewayCall(Base):
    __tablename__ = "gateway_calls"
    id: Mapped[str] = mapped_column(String(40), primary_key=True, default=lambda: new_id("gwc"))
    project_id: Mapped[str] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    trace_id: Mapped[str] = mapped_column(ForeignKey("traces.id", ondelete="CASCADE"), unique=True)
    api_key_id: Mapped[str | None] = mapped_column(String(40), nullable=True, index=True)
    identity: Mapped[str] = mapped_column(String(200), index=True)
    idempotency_key: Mapped[str | None] = mapped_column(String(200), nullable=True)
    request_hash: Mapped[str] = mapped_column(String(64))
    routing: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, index=True)


class GatewayEvent(Base):
    __tablename__ = "gateway_events"
    id: Mapped[str] = mapped_column(String(40), primary_key=True, default=lambda: new_id("gwe"))
    project_id: Mapped[str] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    trace_id: Mapped[str] = mapped_column(ForeignKey("traces.id", ondelete="CASCADE"), index=True)
    api_key_id: Mapped[str | None] = mapped_column(String(40), nullable=True)
    identity: Mapped[str] = mapped_column(String(200))
    event: Mapped[str] = mapped_column(String(100))  # as sent by the client
    flagsmith_event: Mapped[str] = mapped_column(String(200))  # name used in Flagsmith (experiment-specific or custom)
    value: Mapped[float | None] = mapped_column(Float, nullable=True)
    experiment_id: Mapped[str | None] = mapped_column(String(40), nullable=True, index=True)
    forwarded: Mapped[bool] = mapped_column(Boolean, default=False)
    outbox_id: Mapped[str | None] = mapped_column(String(40), nullable=True)
    note: Mapped[str | None] = mapped_column(String(300), nullable=True)
    meta: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, index=True)
