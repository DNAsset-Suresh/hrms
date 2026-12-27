"""Submodule B4.2 — Encrypted statutory IDs, tokenised bank accounts & documents (Module H2)."""

from __future__ import annotations

from uuid import UUID

from cryptography.exceptions import InvalidTag
from fastapi import status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.crypto import decrypt_field, encrypt_field, mask_identifier, sha256_hash
from app.core.errors import (
    AppError,
    ConflictError,
    ForbiddenError,
    NotFoundError,
    ValidationAppError,
)
from app.models.h2_employees import (
    HrEmployeeAssignments,
    HrEmployeeBankAccounts,
    HrEmployeeDocuments,
    HrEmployees,
    HrEmployeeStatutoryIds,
)
from app.pdp.engine import ResourceContext, evaluate_policy, record_policy_decision
from app.pdp.rls import apply_caller_rls_context
from app.schemas.employees import (
    STATUTORY_PATTERNS,
    BankAccountCreate,
    EmployeeDocumentCreate,
    StatutoryIdType,
    StatutoryIdUnmaskedOut,
    StatutoryIdUpsert,
)
from app.services.employee.directory import (
    enforce_employee_access,
    load_employee_and_primary_assignment,
)

_DOC_VIEW_ACTION: dict[str, str] = {
    "RESTRICTED_MEDICAL": "medical_records.view",
    "RESTRICTED_PAYROLL": "payroll.view",
    "RESTRICTED_LEGAL": "legal.records.view",
}


async def _assert_unique_statutory_hash(
    session: AsyncSession, employee_id: UUID, id_type: str, value_hash: str
) -> None:
    dup_hash = (
        await session.execute(
            select(HrEmployeeStatutoryIds.statutory_id_row).where(
                HrEmployeeStatutoryIds.id_type == id_type,
                HrEmployeeStatutoryIds.value_hash == value_hash,
                HrEmployeeStatutoryIds.employee_id != employee_id,
            )
        )
    ).scalar_one_or_none()
    if dup_hash is not None:
        raise ConflictError(f"Duplicate {id_type} already registered for another employee.")


# @nist sc-13 "Encrypt statutory identifiers and store SHA-256 hash for uniqueness"
async def upsert_statutory_id(
    session: AsyncSession, caller: CallerIdentity, employee_id: UUID, payload: StatutoryIdUpsert
) -> HrEmployeeStatutoryIds:
    """Create or update an encrypted statutory ID in caller company scope."""
    await apply_caller_rls_context(session, caller)
    emp, _ = await load_employee_and_primary_assignment(
        session, employee_id, company_id=caller.company_id
    )
    value_hash = sha256_hash(payload.value)
    await _assert_unique_statutory_hash(session, employee_id, payload.id_type, value_hash)

    existing = (
        await session.execute(
            select(HrEmployeeStatutoryIds)
            .where(
                HrEmployeeStatutoryIds.employee_id == employee_id,
                HrEmployeeStatutoryIds.id_type == payload.id_type,
            )
            .with_for_update()
        )
    ).scalar_one_or_none()

    encrypted = encrypt_field(payload.value)
    masked = mask_identifier(payload.value)
    if existing is not None:
        existing.value_encrypted = encrypted
        existing.value_hash = value_hash
        existing.masked_value = masked
        row = existing
    else:
        row = HrEmployeeStatutoryIds(
            employee_id=emp.employee_id,
            id_type=payload.id_type,
            value_encrypted=encrypted,
            value_hash=value_hash,
            masked_value=masked,
            sensitivity_class="RESTRICTED_PAYROLL",
            created_by_user_id=caller.user_id,
        )
        session.add(row)

    await session.commit()
    await session.refresh(row)
    return row


async def list_masked_statutory_ids(
    session: AsyncSession,
    caller: CallerIdentity,
    employee_id: UUID,
    *,
    id_type: StatutoryIdType | None = None,
    limit: int = 50,
    offset: int = 0,
) -> list[HrEmployeeStatutoryIds]:
    """List masked statutory IDs for a company-scoped employee with optional type filter."""
    await apply_caller_rls_context(session, caller)
    emp, assignment = await load_employee_and_primary_assignment(
        session, employee_id, company_id=caller.company_id
    )
    action = "self.view" if caller.employee_id == employee_id else "employee.view"
    await enforce_employee_access(
        session,
        caller=caller,
        emp=emp,
        assignment=assignment,
        action=action,
        sensitivity_class="CONFIDENTIAL",
        resource_type="STATUTORY_ID_MASKED",
    )
    stmt = (
        select(HrEmployeeStatutoryIds)
        .where(HrEmployeeStatutoryIds.employee_id == employee_id)
        .order_by(HrEmployeeStatutoryIds.id_type.asc())
    )
    if id_type is not None:
        stmt = stmt.where(HrEmployeeStatutoryIds.id_type == id_type)
    rows = (await session.execute(stmt.limit(limit).offset(offset))).scalars().all()
    await session.commit()
    return list(rows)


# @nist si-11 "Prevent raw cryptographic failure details from leaking to API callers"
def _decrypt_statutory_value(encrypted_blob: bytes) -> str:
    try:
        return decrypt_field(encrypted_blob)
    except (InvalidTag, ValueError) as exc:
        raise AppError(
            "Stored statutory identifier could not be decrypted.",
            code="DECRYPTION_FAILED",
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        ) from exc


async def _assert_unmask_precheck(
    session: AsyncSession,
    caller: CallerIdentity,
    emp: HrEmployees,
    assignment: HrEmployeeAssignments | None,
    purpose: str,
) -> None:
    """Evaluate hr.statutory.unmask before statutory row lookup to avoid 404 existence oracle."""
    res = ResourceContext(
        resource_type="STATUTORY_ID",
        company_id=emp.company_id,
        sensitivity_class="CONFIDENTIAL",
        branch_id=assignment.branch_id if assignment else None,
        department_id=assignment.department_id if assignment else None,
        team_id=assignment.team_id if assignment else None,
        owner_employee_id=emp.employee_id,
    )
    verdict = evaluate_policy(caller, res, "hr.statutory.unmask", channel="API", purpose=purpose)
    if verdict.decision != "ALLOW":
        await record_policy_decision(
            session, caller=caller, resource=res, action="hr.statutory.unmask", channel="API", purpose=purpose, result=verdict
        )
        await session.commit()
        raise ForbiddenError(verdict.detail, code=verdict.reason_code)


# @nist ac-6 "Require MFA + explicit purpose audit to unmask statutory ID"
# @nist au-2 "Bind unmask output to recorded hr_policy_decisions decision_id"
async def unmask_statutory_id(
    session: AsyncSession,
    caller: CallerIdentity,
    employee_id: UUID,
    id_type: str,
    purpose: str,
) -> StatutoryIdUnmaskedOut:
    """Decrypt a statutory ID only after PDP approval with explicit access purpose."""
    normalized_type = id_type.strip().upper()
    if normalized_type not in STATUTORY_PATTERNS:
        raise ValidationAppError(f"Unsupported statutory ID type: '{id_type}'.")

    await apply_caller_rls_context(session, caller)
    emp, assignment = await load_employee_and_primary_assignment(
        session, employee_id, company_id=caller.company_id
    )
    await _assert_unmask_precheck(session, caller, emp, assignment, purpose)
    row = (
        await session.execute(
            select(HrEmployeeStatutoryIds).where(
                HrEmployeeStatutoryIds.employee_id == employee_id,
                HrEmployeeStatutoryIds.id_type == normalized_type,
            )
        )
    ).scalar_one_or_none()
    if row is None:
        raise NotFoundError("Statutory ID")

    decision_id = await enforce_employee_access(
        session,
        caller=caller,
        emp=emp,
        assignment=assignment,
        action="hr.statutory.unmask",
        sensitivity_class="CONFIDENTIAL",
        resource_type="STATUTORY_ID",
        resource_id=row.statutory_id_row,
        purpose=purpose,
    )
    plaintext = _decrypt_statutory_value(row.value_encrypted)
    await session.commit()
    return StatutoryIdUnmaskedOut(
        statutory_id_row=row.statutory_id_row,
        employee_id=employee_id,
        id_type=row.id_type,
        value=plaintext,
        decision_id=decision_id,
    )


async def add_bank_account(
    session: AsyncSession, caller: CallerIdentity, employee_id: UUID, payload: BankAccountCreate
) -> HrEmployeeBankAccounts:
    """Add a tokenised bank account in company scope, locking prior primary accounts."""
    await apply_caller_rls_context(session, caller)
    await load_employee_and_primary_assignment(
        session, employee_id, company_id=caller.company_id, for_update=True
    )
    if payload.is_primary:
        current_primary = (
            await session.execute(
                select(HrEmployeeBankAccounts)
                .where(
                    HrEmployeeBankAccounts.employee_id == employee_id,
                    HrEmployeeBankAccounts.is_primary.is_(True),
                    HrEmployeeBankAccounts.valid_until.is_(None),
                )
                .with_for_update()
            )
        ).scalars().all()
        for acc in current_primary:
            acc.valid_until = payload.valid_from

    bank = HrEmployeeBankAccounts(
        employee_id=employee_id,
        account_token=payload.account_token,
        account_last4=payload.account_last4,
        ifsc_code=payload.ifsc_code,
        is_primary=payload.is_primary,
        valid_from=payload.valid_from,
        verified_by_user_id=caller.user_id,
        created_by_user_id=caller.user_id,
    )
    session.add(bank)
    await session.commit()
    await session.refresh(bank)
    return bank


async def list_employee_bank_accounts(
    session: AsyncSession,
    caller: CallerIdentity,
    employee_id: UUID,
    *,
    limit: int = 50,
    offset: int = 0,
) -> list[HrEmployeeBankAccounts]:
    """List token-free masked bank accounts for a company-scoped employee."""
    await apply_caller_rls_context(session, caller)
    emp, assignment = await load_employee_and_primary_assignment(
        session, employee_id, company_id=caller.company_id
    )
    action = "self.view" if caller.employee_id == employee_id else "employee.view"
    await enforce_employee_access(
        session,
        caller=caller,
        emp=emp,
        assignment=assignment,
        action=action,
        sensitivity_class="CONFIDENTIAL",
        resource_type="BANK_ACCOUNT",
    )
    stmt = (
        select(HrEmployeeBankAccounts)
        .where(HrEmployeeBankAccounts.employee_id == employee_id)
        .order_by(HrEmployeeBankAccounts.valid_from.desc())
        .limit(limit)
        .offset(offset)
    )
    rows = list((await session.execute(stmt)).scalars().all())
    await session.commit()
    return rows


async def register_employee_document(
    session: AsyncSession, caller: CallerIdentity, employee_id: UUID, payload: EmployeeDocumentCreate
) -> HrEmployeeDocuments:
    """Register employee document metadata and sensitivity class in caller company scope."""
    await apply_caller_rls_context(session, caller)
    await load_employee_and_primary_assignment(session, employee_id, company_id=caller.company_id)
    doc = HrEmployeeDocuments(
        employee_id=employee_id,
        document_id=payload.document_id,
        document_type=payload.document_type,
        sensitivity_class=payload.sensitivity_class,
        retention_until=payload.retention_until,
        created_by_user_id=caller.user_id,
    )
    session.add(doc)
    await session.commit()
    await session.refresh(doc)
    return doc


def _resolve_document_action(caller: CallerIdentity, employee_id: UUID, sensitivity_class: str) -> str:
    is_self = caller.employee_id == employee_id
    if sensitivity_class == "RESTRICTED_PAYROLL":
        return "payslip.self" if is_self else "payroll.view"
    if sensitivity_class == "RESTRICTED_LEGAL":
        return "legal.records.view"
    if is_self:
        return "self.view"
    return _DOC_VIEW_ACTION.get(sensitivity_class, "hr.records.view")


async def read_employee_document(
    session: AsyncSession,
    caller: CallerIdentity,
    employee_id: UUID,
    employee_document_id: UUID,
    purpose: str | None,
) -> HrEmployeeDocuments:
    """Authorize and return employee document metadata respecting sensitivity classification."""
    await apply_caller_rls_context(session, caller)
    emp, assignment = await load_employee_and_primary_assignment(
        session, employee_id, company_id=caller.company_id
    )
    doc = (
        await session.execute(
            select(HrEmployeeDocuments).where(
                HrEmployeeDocuments.employee_document_id == employee_document_id,
                HrEmployeeDocuments.employee_id == employee_id,
            )
        )
    ).scalar_one_or_none()
    if doc is None:
        raise NotFoundError("Employee document")

    action = _resolve_document_action(caller, employee_id, doc.sensitivity_class)
    await enforce_employee_access(
        session,
        caller=caller,
        emp=emp,
        assignment=assignment,
        action=action,
        sensitivity_class=doc.sensitivity_class,  # type: ignore[arg-type]
        resource_type="EMPLOYEE_DOCUMENT",
        resource_id=doc.employee_document_id,
        purpose=purpose,
    )
    await session.commit()
    return doc
