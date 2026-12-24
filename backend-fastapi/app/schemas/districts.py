"""Pydantic v2 schemas for Module H12 – District Offices, Franchises & CRMS Personas."""

from __future__ import annotations

from datetime import date, datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator

FranchiseStatus = Literal["ACTIVE", "SUSPENDED", "ENDED"]
AgreementStatus = Literal["DRAFT", "ACTIVE", "ENDED"]
PersonaScopeType = Literal["ALL", "DISTRICT", "OWN"]


class BranchDistrictCreate(BaseModel):
    branch_id: UUID
    district_code: str = Field(min_length=2, max_length=10)
    is_active: bool = True


class BranchDistrictOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    branch_district_id: UUID
    branch_id: UUID
    district_code: str
    is_active: bool


class DistrictManagerAssignRequest(BaseModel):
    branch_manager_position_id: UUID


class WorkerLocationUpsert(BaseModel):
    latitude: float = Field(ge=-90.0, le=90.0)
    longitude: float = Field(ge=-180.0, le=180.0)


class WorkerLocationOut(BaseModel):
    worker_location_id: UUID
    employee_id: UUID
    updated_by_user_id: UUID


class CrmsDistrictOfficeOut(BaseModel):
    district_code: str
    branch_id: UUID
    office_id: UUID
    branch_code: str
    branch_name: str
    branch_manager_position_id: UUID | None


class CrmsFieldOfficerOut(BaseModel):
    employee_id: UUID
    employee_number: str
    display_name: str
    employment_type: str
    branch_id: UUID
    available_today: bool


class FranchiseCreate(BaseModel):
    organisation_id: UUID
    franchise_name: str = Field(min_length=2, max_length=160)
    status: FranchiseStatus = "ACTIVE"


class FranchiseOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    franchise_id: UUID
    organisation_id: UUID
    franchise_name: str
    status: str


class FranchiseAgreementCreate(BaseModel):
    franchise_id: UUID
    agreement_document_id: UUID | None = None
    valid_from: date
    valid_to: date | None = None
    status: AgreementStatus = "DRAFT"

    @model_validator(mode="after")
    def validate_dates_and_active(self) -> "FranchiseAgreementCreate":
        if self.valid_to is not None and self.valid_to < self.valid_from:
            raise ValueError("valid_to must be on or after valid_from.")
        if self.status == "ACTIVE" and self.agreement_document_id is None:
            raise ValueError("ACTIVE franchise agreement requires signed agreement_document_id.")
        return self


class FranchiseAgreementOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    franchise_agreement_id: UUID
    franchise_id: UUID
    agreement_document_id: UUID
    valid_from: date
    valid_to: date | None
    status: str


class FranchiseTerritoryCreate(BaseModel):
    franchise_agreement_id: UUID
    district_code: str = Field(min_length=2, max_length=10)
    is_exclusive: bool = True


class FranchiseTerritoryOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    franchise_territory_id: UUID
    franchise_agreement_id: UUID
    district_code: str
    is_exclusive: bool


class FranchiseStatusUpdateRequest(BaseModel):
    """Transition franchise status (`ACTIVE`, `SUSPENDED`, `ENDED`) — HR-FSD-035."""

    status: FranchiseStatus


class FranchiseAgreementActivateRequest(BaseModel):
    """Activate a DRAFT agreement; requires signed document XREF."""

    agreement_document_id: UUID | None = None


class FranchiseDetailOut(BaseModel):
    """Franchise aggregate projection with agreements and territory mappings."""

    franchise_id: UUID
    organisation_id: UUID
    franchise_name: str
    status: str
    agreements: list[FranchiseAgreementOut] = Field(default_factory=list)
    territories: list[FranchiseTerritoryOut] = Field(default_factory=list)


class PersonaCatalogueOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    persona_id: UUID
    system_code: str
    persona_code: str
    role_ids: list[UUID]
    grantable_by: list[str]
    scope_type: str


class PersonaGrantCreate(BaseModel):
    employee_id: UUID | None = None
    board_member_id: UUID | None = None
    persona_id: UUID
    scope_office_id: UUID | None = None
    reason: str = Field(min_length=3, max_length=1000)
    caller_department_code: str | None = Field(default=None, max_length=40)

    @model_validator(mode="after")
    def require_subject(self) -> "PersonaGrantCreate":
        if self.employee_id is None and self.board_member_id is None:
            raise ValueError("Specify either employee_id or board_member_id.")
        return self


class PersonaRevokeRequest(BaseModel):
    reason: str = Field(min_length=3, max_length=1000)


class AccessGrantOut(BaseModel):
    grant_id: UUID
    employee_id: UUID | None
    board_member_id: UUID | None = None
    persona_id: UUID
    scope_office_id: UUID | None
    granted_by_user_id: UUID
    reason: str
    valid_from: datetime
    revoked_at: datetime | None
