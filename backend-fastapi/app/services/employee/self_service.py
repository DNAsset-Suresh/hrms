"""Submodule B4.3 — Self-service contacts, emergency cap & encrypted change requests (Module H2)."""

from __future__ import annotations

import json
from datetime import UTC, date, datetime
from uuid import UUID

from cryptography.exceptions import InvalidTag
from fastapi import status
from pydantic import ValidationError as PydanticValidationError
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.crypto import decrypt_field, encrypt_field, mask_identifier, sha256_hash
from app.core.errors import AppError, ConflictError, ForbiddenError, NotFoundError, ValidationAppError
from app.models.h2_employees import (
    HrEmployeeBankAccounts,
    HrEmployeeChangeRequests,
    HrEmployeeContacts,
    HrEmployees,
    HrEmployeeStatutoryIds,
)
from app.pdp.rls import apply_caller_rls_context
from app.schemas.employees import (
    BankAccountCreate,
    ChangeRequestCreate,
    ChangeRequestDecide,
    SelfContactCreate,
    SelfContactOut,
    StatutoryIdUpsert,
    validate_joining_age,
)
from app.services.employee.directory import load_employee_and_primary_assignment
from app.services.employee.sensitive import _assert_unique_statutory_hash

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
        else:
            raise ValueError(f"Unsupported change request type: {change_type}")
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


async def _apply_bank_change(
    session: AsyncSession, emp: HrEmployees, decider_user_id: UUID, proposed: dict[str, object]
) -> None:
    payload_data = dict(proposed)
    payload_data.setdefault("valid_from", date.today().isoformat())
    bank_req = BankAccountCreate(**payload_data)  # type: ignore[arg-type]
    if bank_req.is_primary:
        current = (
            await session.execute(
                select(HrEmployeeBankAccounts)
                .where(
                    HrEmployeeBankAccounts.employee_id == emp.employee_id,
                    HrEmployeeBankAccounts.is_primary.is_(True),
                    HrEmployeeBankAccounts.valid_until.is_(None),
                )
                .with_for_update()
            )
        ).scalars().all()
        for acc in current:
            acc.valid_until = bank_req.valid_from
    session.add(
        HrEmployeeBankAccounts(
            employee_id=emp.employee_id,
            account_token=bank_req.account_token,
            account_last4=bank_req.account_last4,
            ifsc_code=bank_req.ifsc_code,
            is_primary=bank_req.is_primary,
            valid_from=bank_req.valid_from,
            verified_by_user_id=decider_user_id,
            created_by_user_id=emp.user_id or decider_user_id,
        )
    )


async def _apply_statutory_change(
    session: AsyncSession, emp: HrEmployees, decider_user_id: UUID, proposed: dict[str, object]
) -> None:
    upsert = StatutoryIdUpsert(**proposed)  # type: ignore[arg-type]
    value_hash = sha256_hash(upsert.value)
    await _assert_unique_statutory_hash(session, emp.employee_id, upsert.id_type, value_hash)
    existing = (
        await session.execute(
            select(HrEmployeeStatutoryIds)
            .where(
                HrEmployeeStatutoryIds.employee_id == emp.employee_id,
                HrEmployeeStatutoryIds.id_type == upsert.id_type,
            )
            .with_for_update()
        )
    ).scalar_one_or_none()
    now = datetime.now(UTC)
    encrypted, masked = encrypt_field(upsert.value), mask_identifier(upsert.value)
    if existing is not None:
        existing.value_encrypted = encrypted
        existing.value_hash = value_hash
        existing.masked_value = masked
        existing.verified_at = now
        return
    session.add(
        HrEmployeeStatutoryIds(
            employee_id=emp.employee_id,
            id_type=upsert.id_type,
            value_encrypted=encrypted,
            value_hash=value_hash,
            masked_value=masked,
            verified_at=now,
            sensitivity_class="RESTRICTED_PAYROLL",
            created_by_user_id=emp.user_id or decider_user_id,
        )
    )


async def _apply_approved_async_change(
    session: AsyncSession,
    emp: HrEmployees,
    decider_user_id: UUID,
    change_type: str,
    proposed_encrypted: bytes,
) -> None:
    try:
        proposed = json.loads(decrypt_field(proposed_encrypted))
        if not isinstance(proposed, dict):
            raise TypeError("Change request payload must be a JSON object.")
    except (InvalidTag, json.JSONDecodeError, TypeError) as exc:
        raise ValidationAppError("Stored change request payload is malformed.") from exc
    try:
        if change_type == "BANK":
            await _apply_bank_change(session, emp, decider_user_id, proposed)
        elif change_type == "STATUTORY_ID":
            await _apply_statutory_change(session, emp, decider_user_id, proposed)
    except (PydanticValidationError, TypeError, ValueError) as exc:
        raise ValidationAppError("Stored change request payload is malformed.") from exc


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
        if req.change_type in {"BANK", "STATUTORY_ID"}:
            await _apply_approved_async_change(
                session, emp, caller.user_id, req.change_type, req.proposed_values_encrypted
            )
        else:
            _apply_approved_change_request(emp, req.change_type, req.proposed_values_encrypted)

    await session.commit()
    await session.refresh(req)
    return req


async def list_change_requests(
    session: AsyncSession,
    caller: CallerIdentity,
    *,
    request_status: str | None = None,
    employee_id: UUID | None = None,
    limit: int = 100,
    offset: int = 0,
) -> list[HrEmployeeChangeRequests]:
    """List company-scoped employee change requests for HR review."""
    await apply_caller_rls_context(session, caller)
    stmt = (
        select(HrEmployeeChangeRequests)
        .join(HrEmployees, HrEmployees.employee_id == HrEmployeeChangeRequests.employee_id)
        .where(HrEmployees.company_id == caller.company_id)
        .order_by(HrEmployeeChangeRequests.created_at.desc())
    )
    if request_status is not None:
        stmt = stmt.where(HrEmployeeChangeRequests.request_status == request_status.upper())
    if employee_id is not None:
        stmt = stmt.where(HrEmployeeChangeRequests.employee_id == employee_id)
    return list((await session.execute(stmt.limit(limit).offset(offset))).scalars().all())


async def list_my_contacts(
    session: AsyncSession,
    caller: CallerIdentity,
    *,
    limit: int = 50,
    offset: int = 0,
) -> list[SelfContactOut]:
    """List masked self-service contacts for the authenticated employee."""
    if caller.employee_id is None:
        raise ForbiddenError("An employee profile is required for self-service contact views.")
    await apply_caller_rls_context(session, caller)
    rows = (
        await session.execute(
            select(HrEmployeeContacts)
            .join(HrEmployees, HrEmployees.employee_id == HrEmployeeContacts.employee_id)
            .where(
                HrEmployeeContacts.employee_id == caller.employee_id,
                HrEmployees.company_id == caller.company_id,
            )
            .order_by(HrEmployeeContacts.created_at.desc())
            .limit(limit)
            .offset(offset)
        )
    ).scalars().all()
    results: list[SelfContactOut] = []
    for contact in rows:
        try:
            plaintext = decrypt_field(contact.value_encrypted)
        except (InvalidTag, ValueError) as exc:
            raise AppError(
                "Stored contact value could not be decrypted.",
                code="DECRYPTION_FAILED",
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            ) from exc
        results.append(
            SelfContactOut(
                employee_contact_id=contact.employee_contact_id,
                contact_type=contact.contact_type,
                name=contact.name,
                relationship=contact.relationship,
                masked_value=mask_identifier(plaintext),
                address_id=contact.address_id,
            )
        )
    return results


async def list_my_change_requests(
    session: AsyncSession,
    caller: CallerIdentity,
    *,
    request_status: str | None = None,
    limit: int = 50,
    offset: int = 0,
) -> list[HrEmployeeChangeRequests]:
    """List change requests submitted for the authenticated employee."""
    if caller.employee_id is None:
        raise ForbiddenError("An employee profile is required to view self-service change requests.")
    await apply_caller_rls_context(session, caller)
    stmt = (
        select(HrEmployeeChangeRequests)
        .join(HrEmployees, HrEmployees.employee_id == HrEmployeeChangeRequests.employee_id)
        .where(
            HrEmployeeChangeRequests.employee_id == caller.employee_id,
            HrEmployees.company_id == caller.company_id,
        )
        .order_by(HrEmployeeChangeRequests.created_at.desc())
    )
    if request_status is not None:
        stmt = stmt.where(HrEmployeeChangeRequests.request_status == request_status.upper())
    return list((await session.execute(stmt.limit(limit).offset(offset))).scalars().all())
