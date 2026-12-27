"""Transactional outbox and idempotent inbox models (Integration Flows #5, #10, #19-25)."""

from __future__ import annotations

from datetime import datetime
from uuid import UUID

from sqlalchemy import DateTime, ForeignKey, Index, SmallInteger, String, Text, UniqueConstraint, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, new_uuid


class HrOutboxEvent(Base):
    """Transactional outbox committed in the same DB transaction as domain mutations."""

    __tablename__ = "hr_outbox_events"

    outbox_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=new_uuid)
    aggregate_type: Mapped[str] = mapped_column(String(60), nullable=False)
    aggregate_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    event_type: Mapped[str] = mapped_column(String(80), nullable=False)
    event_version: Mapped[int] = mapped_column(SmallInteger, nullable=False, default=1)
    correlation_id: Mapped[str] = mapped_column(String(80), nullable=False)
    payload: Mapped[dict] = mapped_column(JSONB, nullable=False)
    publish_status: Mapped[str] = mapped_column(String(20), nullable=False, default="PENDING")
    retry_count: Mapped[int] = mapped_column(SmallInteger, nullable=False, default=0)
    published_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_error: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=text("now()"))


class HrInboxEvent(Base):
    """Idempotent consumer inbox deduplicating Service Bus events."""

    __tablename__ = "hr_inbox_events"

    message_id: Mapped[str] = mapped_column(String(120), primary_key=True)
    event_type: Mapped[str] = mapped_column(String(80), nullable=False)
    source_system: Mapped[str] = mapped_column(String(30), nullable=False)
    correlation_id: Mapped[str] = mapped_column(String(80), nullable=False)
    payload: Mapped[dict] = mapped_column(JSONB, nullable=False)
    processed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=text("now()"))


class HrInboxEventConsumption(Base):
    """Per-consumer idempotent consumption ledger preserving original inbox events."""

    __tablename__ = "hr_inbox_event_consumptions"
    __table_args__ = (
        UniqueConstraint("message_id", "consumer_name", name="uq_hr_inbox_event_consumptions_msg_consumer"),
        Index("ix_hr_inbox_event_consumptions_run", "payroll_run_id"),
        Index("ix_hr_inbox_event_consumptions_company", "company_id", "consumed_at"),
    )

    consumption_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, server_default=text("gen_random_uuid()")
    )
    message_id: Mapped[str] = mapped_column(
        String(120), ForeignKey("hr_inbox_events.message_id"), nullable=False
    )
    consumer_name: Mapped[str] = mapped_column(String(40), nullable=False)
    company_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_companies.company_id"), nullable=False
    )
    payroll_run_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_payroll_runs.payroll_run_id"), nullable=False
    )
    consumed_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
