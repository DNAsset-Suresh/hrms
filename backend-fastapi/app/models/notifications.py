"""In-app actionable user notifications & read-state model (Module R1.6a)."""

from __future__ import annotations

from datetime import datetime
from uuid import UUID

from sqlalchemy import Boolean, DateTime, ForeignKey, Index, String, Text, desc, func, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, new_uuid


class HrUserNotifications(Base):
    """Purpose: In-app actionable notifications projection (HRMS SRS §7 in-app notice fallback)."""

    __tablename__ = "hr_user_notifications"
    __table_args__ = (
        Index(
            "ix_hr_user_notifications_inbox",
            "company_id",
            "recipient_user_id",
            "dismissed_at",
            desc("created_at"),
        ),
    )

    notification_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, server_default=text("gen_random_uuid()"), nullable=False, comment="ID",
    )
    company_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_companies.company_id"), nullable=False, comment="Company",
    )
    recipient_user_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), nullable=False, comment="Recipient shared user XREF",
    )
    notif_type: Mapped[str] = mapped_column(
        String(40), nullable=False, comment="task_assigned, onboarding_task, leave_decision, hr_update, etc.",
    )
    title: Mapped[str] = mapped_column(
        String(200), nullable=False, comment="Headline",
    )
    message: Mapped[str] = mapped_column(
        Text, nullable=False, comment="Non-sensitive summary message",
    )
    related_entity: Mapped[str | None] = mapped_column(
        String(60), nullable=True, comment="Entity type",
    )
    related_id: Mapped[str | None] = mapped_column(
        String(64), nullable=True, comment="Entity ID string",
    )
    action_url: Mapped[str | None] = mapped_column(
        String(300), nullable=True, comment="Target UI route",
    )
    metadata_json: Mapped[dict | list | None] = mapped_column(
        JSONB, nullable=True, comment="Non-sensitive reference metadata",
    )
    is_read: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false"), comment="Read flag",
    )
    read_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, comment="Read timestamp",
    )
    dismissed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, comment="Soft dismiss timestamp",
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), comment="Created",
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), comment="Updated",
    )
