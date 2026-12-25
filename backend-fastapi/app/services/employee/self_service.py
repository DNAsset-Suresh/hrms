"""Submodule B4.3 — Self-service contacts, emergency cap & encrypted change requests (Module H2)."""

from __future__ import annotations

import json
from datetime import date
from uuid import UUID

from cryptography.exceptions import InvalidTag
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.crypto import decrypt_field, encrypt_field, mask_identifier
from app.core.errors import ConflictError, ForbiddenError, NotFoundError, ValidationAppError
from app.models.h2_employees import (
    HrEmployeeChangeRequests,
    HrEmployeeContacts,
    HrEmployees,
)
from app.schemas.employees import (
    ChangeRequestCreate,
    ChangeRequestDecide,
    SelfContactCreate,
    SelfContactOut,
    validate_joining_age,
)
from app.services.employee.directory import load_employee_and_primary_assignment

MAX_EMERGENCY_CONTACTS = 3


def enforce_emergency_contact_limit(existing_emergency_count: int, contact_type: str) -> None:
    """Enforce maximum of 3 emergency contacts per employee (HR-FR-011)."""
    if contact_type == "EMERGENCY" and existing_emergency_count >= MAX_EMERGENCY_CONTACTS:
        raise ValidationAppError(f"Employees may record at most {MAX_EMERGENCY_CONTACTS} emergency contacts.")


# @nist sc-13 "Encrypt self-service personal and emergency contact values"
async def add_self_contact(
    session: AsyncSession, caller: CallerIdentity, payload: SelfContactCreate
) -> SelfContactOut:
    """Add a self-service contact enforcing the 3-emergency-contact ceiling."""
    if caller.employee_id is None:
        raise ForbiddenError("An employee profile is required for self-service contact updates.")

    await load_employee_and_primary_assignment(
        session, caller.employee_id, company_id=caller.company_id, for_update=True
    )
    emergency_count = (
        await session.execute(
            select(func.count(HrEmployeeContacts.employee_contact_id)).where(
                HrEmployeeContacts.employee_id == caller.employee_id,
                HrEmployeeContacts.contact_type == "EMERGENCY",
            )
        )
    ).scalar_one()
    enforce_emergency_contact_limit(int(emergency_count or 0), payload.contact_type)

    contact = HrEmployeeContacts(
        employee_id=caller.employee_id,
        contact_type=payload.contact_type,
        name=payload.name,
        relationship=payload.relationship,
        value_encrypted=encrypt_field(payload.value.strip()),
        address_id=payload.address_id,
        created_by_user_id=caller.user_id,
    )
    session.add(contact)
    await session.commit()
    await session.refresh(contact)
    return SelfContactOut(
        employee_contact_id=contact.employee_contact_id,
        contact_type=contact.contact_type,
        name=contact.name,
        relationship=contact.relationship,
        masked_value=mask_identifier(payload.value),
        address_id=contact.address_id,
    )


async def submit_change_request(
    session: AsyncSession, caller: CallerIdentity, payload: ChangeRequestCreate
) -> HrEmployeeChangeRequests:
    """Submit an encrypted self-service profile/bank change request."""
    if caller.employee_id is None:
        raise ForbiddenError("An employee profile is required to submit change requests.")

    serialized = json.dumps(payload.proposed_values, separators=(",", ":"), sort_keys=True)
    req = HrEmployeeChangeRequests(
        employee_id=caller.employee_id,
        change_type=payload.change_type,
        proposed_values_encrypted=encrypt_field(serialized),
        evidence_document_id=payload.evidence_document_id,
        request_status="PENDING",
        created_by_user_id=caller.user_id,
    )
    session.add(req)
    await session.commit()
    await session.refresh(req)
    return req


# @nist si-10 "Validate decrypted JSON, name non-emptiness, and legal DOB before updating master"
def _apply_approved_change_request(
    emp: HrEmployees, change_type: str, proposed_encrypted: bytes
) -> None:
    try:
        proposed = json.loads(decrypt_field(proposed_encrypted))
        if not isinstance(proposed, dict):
            raise TypeError("Change request payload must be a JSON object.")
        if change_type == "NAME":
            _apply_name_change(emp, proposed)
        elif change_type == "DOB":
            parsed_dob = date.fromisoformat(str(proposed.get("date_of_birth", "")))
            validate_joining_age(parsed_dob, emp.joining_date)
            emp.date_of_birth_encrypted = encrypt_field(parsed_dob.isoformat())
    except (InvalidTag, json.JSONDecodeError, TypeError, ValueError) as exc:
        raise ValidationAppError("Stored change request payload is malformed.") from exc


def _apply_name_change(emp: HrEmployees, proposed: dict[str, object]) -> None:
    has_first = "first_name" in proposed
    has_last = "last_name" in proposed
    if not has_first and not has_last:
        raise ValueError("NAME change request must include first_name or last_name.")
    if has_first:
        first = str(proposed["first_name"]).strip()[:100]
        if not first:
            raise ValueError("first_name cannot be blank.")
        emp.first_name = first
    if has_last:
        last = str(proposed["last_name"]).strip()[:100]
        emp.last_name = last or None


# @nist ac-6 "Enforce strict segregation of duties on self-service change request decisions"
async def decide_change_request(
    session: AsyncSession,
    caller: CallerIdentity,
    change_request_id: UUID,
    payload: ChangeRequestDecide,
) -> HrEmployeeChangeRequests:
    """Approve or reject a pending change request in caller company scope with strict SoD."""
    req = (
        await session.execute(
            select(HrEmployeeChangeRequests)
            .where(HrEmployeeChangeRequests.change_request_id == change_request_id)
            .with_for_update()
        )
    ).scalar_one_or_none()
    if req is None:
        raise NotFoundError("Change request")

    emp, _ = await load_employee_and_primary_assignment(
        session, req.employee_id, company_id=caller.company_id, for_update=True
    )
    if req.request_status != "PENDING":
        raise ConflictError("Change request has already been decided.")
    if req.created_by_user_id == caller.user_id or emp.user_id == caller.user_id or req.employee_id == caller.employee_id:
        raise ForbiddenError("Segregation of duties: you cannot decide your own change request.", code="SOD_VIOLATION")

    req.request_status = payload.decision
    req.decided_by_user_id = caller.user_id
    req.decision_reason = payload.decision_reason
    if payload.decision == "APPROVED":
        _apply_approved_change_request(emp, req.change_type, req.proposed_values_encrypted)

    await session.commit()
    await session.refresh(req)
    return req
