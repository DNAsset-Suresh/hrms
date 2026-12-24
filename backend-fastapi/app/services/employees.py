"""Domain services for Module H2 – Employees, BYTEA Encryption, Bank Tokens & Self-Service."""

from __future__ import annotations

import json
from datetime import datetime, timezone
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.crypto import decrypt_field, encrypt_field, mask_identifier, sha256_hash
from app.core.errors import ConflictError, ForbiddenError, NotFoundError, ValidationAppError
from app.models.h2_employees import (
    HrEmployeeAssignments,
    HrEmployeeBankAccounts,
    HrEmployeeChangeRequests,
    HrEmployeeContacts,
    HrEmployeeDocuments,
    HrEmployees,
    HrEmployeeStatutoryIds,
)
from app.pdp.catalogue import SensitivityClass
from app.pdp.engine import ResourceContext, evaluate_policy, record_policy_decision
from app.schemas.employees import (
    AssignmentCreate,
    BankAccountCreate,
    ChangeRequestCreate,
    ChangeRequestDecide,
    EmployeeCreate,
    EmployeeDocumentCreate,
    EmployeeOut,
    SelfContactCreate,
    SelfContactOut,
    StatutoryIdUnmaskedOut,
    StatutoryIdUpsert,
)
from app.services.outbox import enqueue_outbox_event

MAX_EMERGENCY_CONTACTS = 3


def enforce_emergency_contact_limit(existing_emergency_count: int, contact_type: str) -> None:
    """Enforce maximum of 3 emergency contacts per employee (HR-FR-011)."""
    if contact_type == "EMERGENCY" and existing_emergency_count >= MAX_EMERGENCY_CONTACTS:
        raise ValidationAppError(f"Employees may record at most {MAX_EMERGENCY_CONTACTS} emergency contacts.")


async def _load_employee_and_primary_assignment(
    session: AsyncSession, employee_id: UUID
) -> tuple[HrEmployees, HrEmployeeAssignments | None]:
    emp = (
        await session.execute(select(HrEmployees).where(HrEmployees.employee_id == employee_id))
    ).scalar_one_or_none()
    if emp is None:
        raise NotFoundError("Employee")

    assignment = (
        await session.execute(
            select(HrEmployeeAssignments).where(
                HrEmployeeAssignments.employee_id == employee_id,
                HrEmployeeAssignments.is_primary.is_(True),
                HrEmployeeAssignments.valid_until.is_(None),
            )
        )
    ).scalar_one_or_none()
    return emp, assignment


async def _enforce_employee_access(
    session: AsyncSession,
    *,
    caller: CallerIdentity,
    emp: HrEmployees,
    assignment: HrEmployeeAssignments | None,
    action: str,
    sensitivity_class: SensitivityClass,
    resource_type: str,
    resource_id: UUID | None = None,
    purpose: str | None = None,
) -> UUID:
    res = ResourceContext(
        resource_type=resource_type,
        company_id=emp.company_id,
        sensitivity_class=sensitivity_class,
        resource_id=resource_id or emp.employee_id,
        branch_id=assignment.branch_id if assignment else None,
        department_id=assignment.department_id if assignment else None,
        team_id=assignment.team_id if assignment else None,
        owner_employee_id=emp.employee_id,
    )
    decision = evaluate_policy(caller, res, action, channel="API", purpose=purpose)
    await record_policy_decision(
        session,
        caller=caller,
        resource=res,
        action=action,
        channel="API",
        purpose=purpose,
        result=decision,
    )
    if decision.decision != "ALLOW":
        await session.commit()
        raise ForbiddenError(decision.detail, code=decision.reason_code)
    return decision.decision_id


def _to_employee_out(emp: HrEmployees, assignment: HrEmployeeAssignments | None) -> EmployeeOut:
    return EmployeeOut(
        employee_id=emp.employee_id,
        company_id=emp.company_id,
        employee_number=emp.employee_number,
        user_id=emp.user_id,
        first_name=emp.first_name,
        last_name=emp.last_name,
        preferred_name=emp.preferred_name,
        gender=emp.gender,
        work_email=emp.work_email,
        employment_type=emp.employment_type,
        joining_date=emp.joining_date,
        probation_end_date=emp.probation_end_date,
        confirmation_date=emp.confirmation_date,
        employee_status=emp.employee_status,
        separation_date=emp.separation_date,
        sensitivity_class=emp.sensitivity_class,
        branch_id=assignment.branch_id if assignment else None,
        department_id=assignment.department_id if assignment else None,
        designation_id=assignment.designation_id if assignment else None,
    )


async def create_employee(
    session: AsyncSession, caller: CallerIdentity, payload: EmployeeCreate
) -> EmployeeOut:
    dup_emp_no = (
        await session.execute(
            select(HrEmployees.employee_id).where(
                HrEmployees.company_id == payload.company_id,
                HrEmployees.employee_number == payload.employee_number,
            )
        )
    ).scalar_one_or_none()
    if dup_emp_no is not None:
        raise ConflictError("Employee number already exists in this company.")

    if payload.user_id is not None:
        dup_user = (
            await session.execute(
                select(HrEmployees.employee_id).where(
                    HrEmployees.company_id == payload.company_id,
                    HrEmployees.user_id == payload.user_id,
                    HrEmployees.employee_status != "SEPARATED",
                )
            )
        ).scalar_one_or_none()
        if dup_user is not None:
            raise ConflictError("Shared user_id is already linked to an active employee in this company.")

    dob_encrypted = encrypt_field(payload.date_of_birth.isoformat()) if payload.date_of_birth else None
    emp = HrEmployees(
        company_id=payload.company_id,
        employee_number=payload.employee_number.upper(),
        user_id=payload.user_id,
        first_name=payload.first_name,
        last_name=payload.last_name,
        preferred_name=payload.preferred_name,
        date_of_birth_encrypted=dob_encrypted,
        gender=payload.gender,
        work_email=str(payload.work_email).lower() if payload.work_email else None,
        employment_type=payload.employment_type,
        joining_date=payload.joining_date,
        probation_end_date=payload.probation_end_date,
        employee_status=payload.employee_status,
        sensitivity_class="CONFIDENTIAL",
        created_by_user_id=caller.user_id,
    )
    session.add(emp)
    await session.flush()

    assignment = HrEmployeeAssignments(
        employee_id=emp.employee_id,
        branch_id=payload.branch_id,
        department_id=payload.department_id,
        team_id=payload.team_id,
        designation_id=payload.designation_id,
        position_id=payload.position_id,
        grade_id=payload.grade_id,
        is_primary=True,
        valid_from=payload.joining_date,
        created_by_user_id=caller.user_id,
    )
    session.add(assignment)
    enqueue_outbox_event(
        session,
        aggregate_type="EMPLOYEE",
        aggregate_id=emp.employee_id,
        event_type="EmployeeJoined",
        payload={
            "employee_id": emp.employee_id,
            "company_id": emp.company_id,
            "branch_id": payload.branch_id,
            "designation_id": payload.designation_id,
            "employment_type": emp.employment_type,
            "employee_status": emp.employee_status,
        },
    )
    await session.commit()
    return _to_employee_out(emp, assignment)


async def get_employee_profile(
    session: AsyncSession, caller: CallerIdentity, employee_id: UUID
) -> EmployeeOut:
    emp, assignment = await _load_employee_and_primary_assignment(session, employee_id)
    action = "self.view" if caller.employee_id == employee_id else "employee.view"
    await _enforce_employee_access(
        session,
        caller=caller,
        emp=emp,
        assignment=assignment,
        action=action,
        sensitivity_class="CONFIDENTIAL",
        resource_type="EMPLOYEE",
    )
    await session.commit()
    return _to_employee_out(emp, assignment)


async def create_assignment(
    session: AsyncSession, caller: CallerIdentity, employee_id: UUID, payload: AssignmentCreate
) -> HrEmployeeAssignments:
    emp, current_primary = await _load_employee_and_primary_assignment(session, employee_id)
    if payload.is_primary and current_primary is not None:
        if payload.valid_from < current_primary.valid_from:
            raise ValidationAppError("New primary assignment valid_from cannot precede current assignment.")
        current_primary.valid_until = payload.valid_from

    assignment = HrEmployeeAssignments(
        employee_id=emp.employee_id,
        branch_id=payload.branch_id,
        department_id=payload.department_id,
        team_id=payload.team_id,
        designation_id=payload.designation_id,
        position_id=payload.position_id,
        grade_id=payload.grade_id,
        is_primary=payload.is_primary,
        valid_from=payload.valid_from,
        created_by_user_id=caller.user_id,
    )
    session.add(assignment)
    await session.flush()
    enqueue_outbox_event(
        session,
        aggregate_type="EMPLOYEE",
        aggregate_id=emp.employee_id,
        event_type="EmployeeAssignmentChanged",
        payload={
            "employee_id": emp.employee_id,
            "branch_id": payload.branch_id,
            "department_id": payload.department_id,
            "designation_id": payload.designation_id,
            "valid_from": payload.valid_from.isoformat(),
        },
    )
    await session.commit()
    await session.refresh(assignment)
    return assignment


async def upsert_statutory_id(
    session: AsyncSession, caller: CallerIdentity, employee_id: UUID, payload: StatutoryIdUpsert
) -> HrEmployeeStatutoryIds:
    emp, _ = await _load_employee_and_primary_assignment(session, employee_id)
    value_hash = sha256_hash(payload.value)

    dup_hash = (
        await session.execute(
            select(HrEmployeeStatutoryIds).where(
                HrEmployeeStatutoryIds.id_type == payload.id_type,
                HrEmployeeStatutoryIds.value_hash == value_hash,
                HrEmployeeStatutoryIds.employee_id != employee_id,
            )
        )
    ).scalar_one_or_none()
    if dup_hash is not None:
        raise ConflictError(f"Duplicate {payload.id_type} already registered for another employee.")

    existing = (
        await session.execute(
            select(HrEmployeeStatutoryIds).where(
                HrEmployeeStatutoryIds.employee_id == employee_id,
                HrEmployeeStatutoryIds.id_type == payload.id_type,
            )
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
    session: AsyncSession, caller: CallerIdentity, employee_id: UUID
) -> list[HrEmployeeStatutoryIds]:
    emp, assignment = await _load_employee_and_primary_assignment(session, employee_id)
    action = "self.view" if caller.employee_id == employee_id else "employee.view"
    await _enforce_employee_access(
        session,
        caller=caller,
        emp=emp,
        assignment=assignment,
        action=action,
        sensitivity_class="CONFIDENTIAL",
        resource_type="STATUTORY_ID_MASKED",
    )
    rows = (
        await session.execute(
            select(HrEmployeeStatutoryIds).where(HrEmployeeStatutoryIds.employee_id == employee_id)
        )
    ).scalars().all()
    await session.commit()
    return list(rows)


async def unmask_statutory_id(
    session: AsyncSession,
    caller: CallerIdentity,
    employee_id: UUID,
    id_type: str,
    purpose: str,
) -> StatutoryIdUnmaskedOut:
    emp, assignment = await _load_employee_and_primary_assignment(session, employee_id)
    row = (
        await session.execute(
            select(HrEmployeeStatutoryIds).where(
                HrEmployeeStatutoryIds.employee_id == employee_id,
                HrEmployeeStatutoryIds.id_type == id_type.upper(),
            )
        )
    ).scalar_one_or_none()
    if row is None:
        raise NotFoundError("Statutory ID")

    decision_id = await _enforce_employee_access(
        session,
        caller=caller,
        emp=emp,
        assignment=assignment,
        action="hr.statutory.unmask",
        sensitivity_class="RESTRICTED_PAYROLL",
        resource_type="STATUTORY_ID",
        resource_id=row.statutory_id_row,
        purpose=purpose,
    )
    plaintext = decrypt_field(row.value_encrypted)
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
    await _load_employee_and_primary_assignment(session, employee_id)
    if payload.is_primary:
        current_primary = (
            await session.execute(
                select(HrEmployeeBankAccounts).where(
                    HrEmployeeBankAccounts.employee_id == employee_id,
                    HrEmployeeBankAccounts.is_primary.is_(True),
                    HrEmployeeBankAccounts.valid_until.is_(None),
                )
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


async def add_self_contact(
    session: AsyncSession, caller: CallerIdentity, payload: SelfContactCreate
) -> SelfContactOut:
    if caller.employee_id is None:
        raise ForbiddenError("An employee profile is required for self-service contact updates.")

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


async def decide_change_request(
    session: AsyncSession,
    caller: CallerIdentity,
    change_request_id: UUID,
    payload: ChangeRequestDecide,
) -> HrEmployeeChangeRequests:
    req = (
        await session.execute(
            select(HrEmployeeChangeRequests).where(
                HrEmployeeChangeRequests.change_request_id == change_request_id
            )
        )
    ).scalar_one_or_none()
    if req is None:
        raise NotFoundError("Change request")
    if req.request_status != "PENDING":
        raise ConflictError("Change request has already been decided.")

    emp, _ = await _load_employee_and_primary_assignment(session, req.employee_id)
    if req.created_by_user_id == caller.user_id or emp.user_id == caller.user_id or req.employee_id == caller.employee_id:
        raise ForbiddenError("Segregation of duties: you cannot decide your own change request.", code="SOD_VIOLATION")

    req.request_status = payload.decision
    req.decided_by_user_id = caller.user_id
    req.decision_reason = payload.decision_reason

    if payload.decision == "APPROVED":
        proposed = json.loads(decrypt_field(req.proposed_values_encrypted))
        if req.change_type == "NAME":
            if "first_name" in proposed:
                emp.first_name = str(proposed["first_name"])[:100]
            if "last_name" in proposed:
                emp.last_name = str(proposed["last_name"])[:100]
        elif req.change_type == "DOB" and "date_of_birth" in proposed:
            emp.date_of_birth_encrypted = encrypt_field(str(proposed["date_of_birth"]))

    await session.commit()
    await session.refresh(req)
    return req


async def register_employee_document(
    session: AsyncSession, caller: CallerIdentity, employee_id: UUID, payload: EmployeeDocumentCreate
) -> HrEmployeeDocuments:
    await _load_employee_and_primary_assignment(session, employee_id)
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


async def read_employee_document(
    session: AsyncSession,
    caller: CallerIdentity,
    employee_id: UUID,
    employee_document_id: UUID,
    purpose: str | None,
) -> HrEmployeeDocuments:
    emp, assignment = await _load_employee_and_primary_assignment(session, employee_id)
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

    if doc.sensitivity_class == "RESTRICTED_MEDICAL":
        action = "self.view" if caller.employee_id == employee_id else "medical_records.view"
    elif doc.sensitivity_class == "RESTRICTED_PAYROLL":
        action = "payslip.self" if caller.employee_id == employee_id else "payroll.view"
    elif doc.sensitivity_class == "RESTRICTED_LEGAL":
        action = "legal.records.view"
    else:
        action = "self.view" if caller.employee_id == employee_id else "hr.records.view"

    await _enforce_employee_access(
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
