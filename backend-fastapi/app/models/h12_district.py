"""Module H12 – District offices, franchise staff and franchises (7 tables) — SQLAlchemy 2.0 models (BTP HRMS DB 1.3)."""

from __future__ import annotations

from datetime import date, datetime, time
from decimal import Decimal
from typing import Any
from uuid import UUID

from geoalchemy2 import Geography
from sqlalchemy import Boolean, CheckConstraint, Date, DateTime, ForeignKey, Index, Integer, LargeBinary, Numeric, SmallInteger, String, Text, Time, text
from sqlalchemy.dialects.postgresql import ARRAY, CHAR, JSONB, UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import AuditColumnsMixin, Base, new_uuid


class HrBranchDistricts(Base, AuditColumnsMixin):
    """Purpose: Districts covered by a district office."""

    __tablename__ = "hr_branch_districts"

    branch_district_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    branch_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_branches.branch_id"), nullable=False, comment="Branch",
    )
    district_code: Mapped[str] = mapped_column(
        String(10), nullable=False, comment="District (one active office per district)",
    )
    is_active: Mapped[bool] = mapped_column(
        Boolean, nullable=False, comment="Active",
    )

class HrWorkerLocations(Base, AuditColumnsMixin):
    """Purpose: Base location of field officers."""

    __tablename__ = "hr_worker_locations"

    worker_location_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_employees.employee_id"), unique=True, nullable=False, comment="Employee",
    )
    base_location: Mapped[Any] = mapped_column(
        Geography(geometry_type="POINT", srid=4326), nullable=False, comment="Base location [To confirm]",
    )
    updated_by_user_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), nullable=False, comment="Updated by",
    )

class HrFranchises(Base, AuditColumnsMixin):
    """Purpose: Franchises whose staff are managed in the HRMS."""

    __tablename__ = "hr_franchises"

    franchise_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    organisation_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), nullable=False, comment="Shared organisation",
    )
    franchise_name: Mapped[str] = mapped_column(
        String(160), nullable=False, comment="Name",
    )
    status: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="ACTIVE, SUSPENDED, ENDED",
    )

class FranchiseAgreements(Base, AuditColumnsMixin):
    """Purpose: Moved from CRMS [To confirm]."""

    __tablename__ = "franchise_agreements"

    franchise_agreement_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    franchise_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_franchises.franchise_id"), nullable=False, comment="Franchise",
    )
    agreement_document_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), nullable=False, comment="Signed agreement",
    )
    valid_from: Mapped[date] = mapped_column(
        Date, nullable=False, comment="From",
    )
    valid_to: Mapped[date | None] = mapped_column(
        Date, nullable=True, comment="To",
    )
    status: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="DRAFT, ACTIVE, ENDED",
    )

class FranchiseTerritories(Base, AuditColumnsMixin):
    """Purpose: Moved from CRMS [To confirm]."""

    __tablename__ = "franchise_territories"

    franchise_territory_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    franchise_agreement_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("franchise_agreements.franchise_agreement_id"), nullable=False, comment="Agreement",
    )
    district_code: Mapped[str] = mapped_column(
        String(10), nullable=False, comment="District",
    )
    is_exclusive: Mapped[bool] = mapped_column(
        Boolean, nullable=False, comment="Exclusive territory",
    )

class HrPersonaCatalogue(Base, AuditColumnsMixin):
    """Purpose: Personas per BTP system (CRMS in release 1)."""

    __tablename__ = "hr_persona_catalogue"

    persona_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    system_code: Mapped[str] = mapped_column(
        String(10), nullable=False, comment="CRMS",
    )
    persona_code: Mapped[str] = mapped_column(
        String(30), nullable=False, comment="Persona",
    )
    role_ids: Mapped[list[UUID]] = mapped_column(
        ARRAY(PG_UUID(as_uuid=True)), nullable=False, comment="Shared catalogue roles",
    )
    grantable_by: Mapped[list[str]] = mapped_column(
        ARRAY(Text), nullable=False, comment="SYSTEM_ADMIN, DEPARTMENT_ADMIN:",
    )
    scope_type: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="ALL, DISTRICT, OWN",
    )

class HrAccessGrants(Base, AuditColumnsMixin):
    """Purpose: Persona grants made in the HRMS."""

    __tablename__ = "hr_access_grants"

    grant_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_employees.employee_id"), nullable=False, comment="Person",
    )
    persona_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_persona_catalogue.persona_id"), nullable=False, comment="Persona",
    )
    scope_office_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_branches.branch_id"), nullable=True, comment="District scope",
    )
    granted_by_user_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), nullable=False, comment="Admin",
    )
    reason: Mapped[str] = mapped_column(
        Text, nullable=False, comment="Reason",
    )
    valid_from: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, comment="From",
    )
    revoked_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, comment="Revoked",
    )
