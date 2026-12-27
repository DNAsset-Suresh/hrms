"""Pydantic v2 schemas for Module H2 – Employees, Encryption, Bank Tokens & Self-Service."""

from __future__ import annotations

import re
from datetime import date, datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator, model_validator

from app.pdp.catalogue import SensitivityClass

EmploymentType = Literal["PERMANENT", "CONTRACT", "INTERN", "CONSULTANT", "FRANCHISE_STAFF"]
EmployeeStatus = Literal["PRE_JOINING", "ACTIVE", "ON_NOTICE", "SEPARATED"]
ContactType = Literal["EMERGENCY", "PERSONAL_EMAIL", "PERSONAL_MOBILE", "ADDRESS"]
StatutoryIdType = Literal["PAN", "AADHAAR_REF", "UAN", "ESI", "PASSPORT"]
EmployeeDocumentType = Literal[
    "OFFER_LETTER",
    "APPOINTMENT_LETTER",
    "ID_PROOF",
    "EDUCATION",
    "EXPERIENCE",
    "POLICY_ACK",
    "MEDICAL",
    "LEGAL",
    "OTHER",
]
ChangeRequestType = Literal["BANK", "NAME", "STATUTORY_ID", "DOB"]
ChangeRequestStatus = Literal["PENDING", "APPROVED", "REJECTED"]
ChangeDecision = Literal["APPROVED", "REJECTED"]

MAX_UPLOAD_BYTES = 10 * 1024 * 1024
ALLOWED_DOCUMENT_MIME_TYPES = frozenset({"application/pdf", "image/jpeg", "image/png"})
MIN_JOINING_AGE_YEARS = 18

STATUTORY_PATTERNS: dict[StatutoryIdType, tuple[re.Pattern[str], str]] = {
    "PAN": (re.compile(r"^[A-Z]{5}[0-9]{4}[A-Z]$"), "PAN must match AAAAA9999A."),
    "UAN": (re.compile(r"^\d{12}$"), "UAN must be exactly 12 digits."),
    "ESI": (re.compile(r"^\d{10}$"), "ESI number must be exactly 10 digits."),
    "AADHAAR_REF": (re.compile(r"^[A-Za-z0-9_-]{8,64}$"), "Aadhaar reference token must be 8-64 characters."),
    "PASSPORT": (re.compile(r"^[A-Z0-9]{6,15}$"), "Passport number must be 6-15 alphanumeric characters."),
}

IFSC_PATTERN = re.compile(r"^[A-Z]{4}0[A-Z0-9]{6}$")
LAST4_PATTERN = re.compile(r"^\d{4}$")


def validate_statutory_value(id_type: StatutoryIdType, raw_value: str) -> str:
    """Validate and normalize a statutory identifier using declarative pattern lookup."""
    normalized = raw_value.strip().upper()
    pattern, error_msg = STATUTORY_PATTERNS[id_type]
    if not pattern.match(normalized):
        raise ValueError(error_msg)
    return normalized


def validate_joining_age(dob: date | None, joining_date: date, *, min_age: int = MIN_JOINING_AGE_YEARS) -> None:
    """Verify date of birth precedes joining_date and meets minimum legal joining age."""
    if dob is None:
        return
    if dob >= joining_date:
        raise ValueError("Date of birth must be before joining_date.")
    age = joining_date.year - dob.year - (
        (joining_date.month, joining_date.day) < (dob.month, dob.day)
    )
    if age < min_age:
        raise ValueError(f"Employee must be at least {min_age} years old on joining_date.")


class EmployeeCreate(BaseModel):
    company_id: UUID
    employee_number: str = Field(min_length=2, max_length=30)
    user_id: UUID | None = None
    first_name: str = Field(min_length=1, max_length=100)
    last_name: str | None = Field(default=None, max_length=100)
    preferred_name: str | None = Field(default=None, max_length=100)
    date_of_birth: date | None = None
    gender: str | None = Field(default=None, max_length=20)
    work_email: EmailStr | None = None
    employment_type: EmploymentType = "PERMANENT"
    joining_date: date
    probation_end_date: date | None = None
    employee_status: EmployeeStatus = "ACTIVE"
    branch_id: UUID
    department_id: UUID | None = None
    team_id: UUID | None = None
    designation_id: UUID
    position_id: UUID | None = None
    grade_id: UUID | None = None

    @model_validator(mode="after")
    def check_age_and_dates(self) -> EmployeeCreate:
        validate_joining_age(self.date_of_birth, self.joining_date)
        if self.probation_end_date and self.probation_end_date < self.joining_date:
            raise ValueError("probation_end_date cannot precede joining_date.")
        return self


class EmployeeOut(BaseModel):
    employee_id: UUID
    company_id: UUID
    employee_number: str
    user_id: UUID | None
    first_name: str
    last_name: str | None
    preferred_name: str | None
    gender: str | None
    work_email: str | None
    employment_type: str
    joining_date: date
    probation_end_date: date | None
    confirmation_date: date | None
    employee_status: str
    separation_date: date | None
    sensitivity_class: str
    branch_id: UUID | None = None
    department_id: UUID | None = None
    designation_id: UUID | None = None


class EmployeeOptionOut(BaseModel):
    """Lightweight directory dropdown projection containing PUBLIC_DIRECTORY fields only."""

    employee_id: UUID
    employee_number: str
    display_name: str
    branch_id: UUID | None = None
    designation_id: UUID | None = None
    employee_status: str


class AssignmentCreate(BaseModel):
    branch_id: UUID
    department_id: UUID | None = None
    team_id: UUID | None = None
    designation_id: UUID
    position_id: UUID | None = None
    grade_id: UUID | None = None
    is_primary: bool = True
    valid_from: date


class AssignmentEnd(BaseModel):
    valid_until: date


class AssignmentOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    assignment_id: UUID
    employee_id: UUID
    branch_id: UUID
    department_id: UUID | None
    team_id: UUID | None
    designation_id: UUID
    position_id: UUID | None
    grade_id: UUID | None
    is_primary: bool
    valid_from: date
    valid_until: date | None


class StatutoryIdUpsert(BaseModel):
    id_type: StatutoryIdType
    value: str = Field(min_length=4, max_length=64)

    @model_validator(mode="after")
    def check_format(self) -> StatutoryIdUpsert:
        self.value = validate_statutory_value(self.id_type, self.value)
        return self


class StatutoryIdMaskedOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    statutory_id_row: UUID
    employee_id: UUID
    id_type: str
    masked_value: str
    verified_at: datetime | None
    sensitivity_class: str


class StatutoryIdUnmaskRequest(BaseModel):
    purpose: str = Field(min_length=3, max_length=1000)


class StatutoryIdUnmaskedOut(BaseModel):
    statutory_id_row: UUID
    employee_id: UUID
    id_type: str
    value: str
    decision_id: UUID


class BankAccountCreate(BaseModel):
    account_token: str = Field(min_length=6, max_length=120)
    account_last4: str = Field(min_length=4, max_length=4)
    ifsc_code: str = Field(min_length=11, max_length=11)
    is_primary: bool = True
    valid_from: date

    @field_validator("account_last4")
    @classmethod
    def check_last4(cls, v: str) -> str:
        if not LAST4_PATTERN.match(v.strip()):
            raise ValueError("account_last4 must be exactly 4 digits.")
        return v.strip()

    @field_validator("ifsc_code")
    @classmethod
    def check_ifsc(cls, v: str) -> str:
        cleaned = v.strip().upper()
        if not IFSC_PATTERN.match(cleaned):
            raise ValueError("ifsc_code must match standard 11-character IFSC format.")
        return cleaned


class BankAccountOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    bank_account_row: UUID
    employee_id: UUID
    account_last4: str
    ifsc_code: str
    is_primary: bool
    valid_from: date
    valid_until: date | None


class SelfContactCreate(BaseModel):
    contact_type: ContactType
    name: str | None = Field(default=None, max_length=160)
    relationship: str | None = Field(default=None, max_length=60)
    value: str = Field(min_length=2, max_length=500)
    address_id: UUID | None = None


class SelfContactOut(BaseModel):
    employee_contact_id: UUID
    contact_type: str
    name: str | None
    relationship: str | None
    masked_value: str
    address_id: UUID | None


class ChangeRequestCreate(BaseModel):
    change_type: ChangeRequestType
    proposed_values: dict[str, Any] = Field(min_length=1)
    evidence_document_id: UUID | None = None

    @model_validator(mode="after")
    def validate_proposed_payload(self) -> ChangeRequestCreate:
        if self.change_type == "NAME":
            has_first = isinstance(self.proposed_values.get("first_name"), str) and bool(
                str(self.proposed_values["first_name"]).strip()
            )
            has_last = "last_name" in self.proposed_values
            if not has_first and not has_last:
                raise ValueError("NAME change request must include non-empty first_name or last_name.")
        elif self.change_type == "DOB":
            date.fromisoformat(str(self.proposed_values.get("date_of_birth", "")))
        elif self.change_type == "BANK":
            payload_data = dict(self.proposed_values)
            payload_data.setdefault("valid_from", date.today().isoformat())
            BankAccountCreate(**payload_data)
        elif self.change_type == "STATUTORY_ID":
            StatutoryIdUpsert(**self.proposed_values)
        return self


class ChangeRequestDecide(BaseModel):
    decision: ChangeDecision
    decision_reason: str | None = Field(default=None, max_length=1000)

    @model_validator(mode="after")
    def require_reason_on_reject(self) -> ChangeRequestDecide:
        if self.decision == "REJECTED" and not (self.decision_reason and self.decision_reason.strip()):
            raise ValueError("decision_reason is required when rejecting a change request.")
        return self


class ChangeRequestOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    change_request_id: UUID
    employee_id: UUID
    change_type: str
    evidence_document_id: UUID | None
    request_status: str
    decided_by_user_id: UUID | None
    decision_reason: str | None
    created_at: datetime


class EmployeeDocumentCreate(BaseModel):
    document_id: UUID
    document_type: EmployeeDocumentType
    sensitivity_class: SensitivityClass = "CONFIDENTIAL"
    content_type: str
    size_bytes: int = Field(ge=1, le=MAX_UPLOAD_BYTES)
    retention_until: date | None = None

    @field_validator("content_type")
    @classmethod
    def check_mime_type(cls, v: str) -> str:
        if v.strip().lower() not in ALLOWED_DOCUMENT_MIME_TYPES:
            raise ValueError("Only PDF, JPEG, and PNG documents are supported.")
        return v.strip().lower()


class EmployeeDocumentOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    employee_document_id: UUID
    employee_id: UUID
    document_id: UUID
    document_type: str
    sensitivity_class: str
    retention_until: date | None
    verified_at: datetime | None
