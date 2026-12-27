"""Mock-mode stand-in for the office master owned by Shared Platform Core (not an HRMS entity)."""

from __future__ import annotations

from datetime import datetime
from uuid import UUID

from sqlalchemy import CheckConstraint, DateTime, String, UniqueConstraint, func
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, new_uuid


class MockSharedOffices(Base):
    """Purpose: Offices that mock mode accepts as existing in Shared Platform Core."""

    __tablename__ = "mock_shared_offices"
    __table_args__ = (
        UniqueConstraint("organisation_id", "office_code", name="uq_mock_shared_offices_org_code"),
        CheckConstraint("office_status IN ('ACTIVE', 'INACTIVE')", name="ck_mock_shared_offices_status"),
        CheckConstraint(
            "organisation_id <> '00000000-0000-0000-0000-000000000000'", name="ck_mock_shared_offices_org"
        ),
    )

    office_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=new_uuid)
    organisation_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    office_code: Mapped[str] = mapped_column(String(30), nullable=False)
    office_name: Mapped[str] = mapped_column(String(160), nullable=False)
    office_status: Mapped[str] = mapped_column(String(10), nullable=False, server_default="ACTIVE")
    parent_office_id: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
