"""Submodule B6.1c — Onboarding checklists, evidence gate, joiner activation & probation (Module H3)."""

from __future__ import annotations

from datetime import UTC, date, datetime, timedelta
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.errors import ConflictError, ForbiddenError, NotFoundError, ValidationAppError
from app.models.h2_employees import HrEmployeeAssignments, HrEmployees
from app.models.h3_talent import (
    HrCandidates,
    HrChecklistItems,
    HrChecklists,
    HrChecklistTemplates,
    HrOffers,
    HrRequisitions,
)
from app.models.h4_lifecycle import HrAccessProvisioningRequests, HrLifecycleEvents
from app.schemas.talent import (
    ChecklistItemCompleteRequest,
    ChecklistTemplateCreate,
    JoinerActivateRequest,
    ProbationAlertOut,
    ProbationDecisionRequest,
)
from app.services.employee.directory import load_employee_and_primary_assignment
from app.services.outbox import enqueue_outbox_event


def assert_checklist_evidence_satisfied(
    *,
    requires_evidence: bool,
    target_status: str,
    evidence_document_id: UUID | None,
) -> None:
    """Block completing a checklist item when mandatory evidence is missing (HR-FR-015)."""
    if target_status == "DONE" and requires_evidence and evidence_document_id is None:
        raise ValidationAppError("Checklist item requires evidence_document_id before marking DONE.")


def classify_probation_reminder_window(probation_end_date: date, *, today: date) -> str | None:
    """Classify T-30d, T-7d, or overdue escalation windows for probation tracking (HR-FR-017)."""
    delta_days = (probation_end_date - today).days
    if delta_days < 0:
        return "OVERDUE_ESCALATE"
    if delta_days <= 7:
        return "T_7"
    if delta_days <= 30:
        return "T_30"
    return None


async def create_checklist_template(
    session: AsyncSession, caller: CallerIdentity, payload: ChecklistTemplateCreate
) -> HrChecklistTemplates:
    """Create an onboarding or offboarding checklist template."""
    template = HrChecklistTemplates(
        checklist_type=payload.checklist_type,
        designation_id=payload.designation_id,
        branch_id=payload.branch_id,
        items_json=[item.model_dump(mode="json") for item in payload.items],
        created_by_user_id=caller.user_id,
    )
    session.add(template)
    await session.commit()
    await session.refresh(template)
    return template


async def instantiate_checklist_from_template(
    session: AsyncSession,
    *,
    employee_id: UUID,
    checklist_type: str,
    reference_date: date,
    created_by_user_id: UUID,
) -> UUID | None:
    """Instantiate an ONBOARDING or OFFBOARDING checklist from matching active template."""
    template = (
        await session.execute(
            select(HrChecklistTemplates).where(HrChecklistTemplates.checklist_type == checklist_type).limit(1)
        )
    ).scalar_one_or_none()
    if template is None:
        return None

    checklist = HrChecklists(
        employee_id=employee_id,
        template_id=template.template_id,
        checklist_type=checklist_type,
        checklist_status="OPEN",
        created_by_user_id=created_by_user_id,
    )
    session.add(checklist)
    await session.flush()

    items_list = template.items_json if isinstance(template.items_json, list) else []
    for raw in items_list:
        offset = int(raw.get("due_offset_days", 0))
        session.add(
            HrChecklistItems(
                checklist_id=checklist.checklist_id,
                item_code=str(raw.get("item_code", "TASK")),
                due_date=reference_date + timedelta(days=offset),
                item_status="OPEN",
                created_by_user_id=created_by_user_id,
            )
        )
    return checklist.checklist_id


def _build_prejoining_employee(
    caller: CallerIdentity,
    offer: HrOffers,
    candidate: HrCandidates,
    employee_number: str,
    user_id: UUID | None,
    employment_type: str,
    probation_months: int,
) -> HrEmployees:
    parts = candidate.full_name.strip().split(" ", 1)
    probation_end = (
        offer.proposed_joining_date + timedelta(days=probation_months * 30)
        if probation_months > 0
        else None
    )
    return HrEmployees(
        company_id=caller.company_id,
        employee_number=employee_number.strip().upper(),
        user_id=user_id,
        first_name=parts[0],
        last_name=parts[1] if len(parts) > 1 else None,
        work_email=candidate.email,
        employment_type=employment_type,
        joining_date=offer.proposed_joining_date,
        probation_end_date=probation_end,
        employee_status="PRE_JOINING",
        sensitivity_class="CONFIDENTIAL",
        created_by_user_id=caller.user_id,
    )


async def create_prejoining_from_offer(
    session: AsyncSession,
    *,
    caller: CallerIdentity,
    offer: HrOffers,
    requisition: HrRequisitions,
    candidate: HrCandidates,
    employee_number: str,
    user_id: UUID | None,
    employment_type: str,
    probation_months: int,
) -> tuple[UUID, UUID | None]:
    """Create PRE_JOINING employee, initial assignment, and onboarding checklist on ACCEPTED offer."""
    emp = _build_prejoining_employee(
        caller, offer, candidate, employee_number, user_id, employment_type, probation_months
    )
    session.add(emp)
    await session.flush()

    session.add(
        HrEmployeeAssignments(
            employee_id=emp.employee_id,
            branch_id=requisition.branch_id,
            department_id=requisition.department_id,
            designation_id=offer.designation_id,
            position_id=requisition.position_id,
            grade_id=offer.grade_id,
            is_primary=True,
            valid_from=offer.proposed_joining_date,
            created_by_user_id=caller.user_id,
        )
    )
    checklist_id = await instantiate_checklist_from_template(
        session,
        employee_id=emp.employee_id,
        checklist_type="ONBOARDING",
        reference_date=offer.proposed_joining_date,
        created_by_user_id=caller.user_id,
    )
    return emp.employee_id, checklist_id


async def _load_checklist_item_in_company(
    session: AsyncSession, caller: CallerIdentity, item_id: UUID
) -> tuple[HrChecklistItems, HrChecklists]:
    row = (
        await session.execute(
            select(HrChecklistItems, HrChecklists)
            .join(HrChecklists, HrChecklists.checklist_id == HrChecklistItems.checklist_id)
            .join(HrEmployees, HrEmployees.employee_id == HrChecklists.employee_id)
            .where(
                HrChecklistItems.item_id == item_id,
                HrEmployees.company_id == caller.company_id,
            )
            .with_for_update()
        )
    ).one_or_none()
    if row is None:
        raise NotFoundError("Checklist item")
    item, checklist = row[0], row[1]
    is_admin = bool({"HR_ADMIN", "COO"} & set(caller.roles))
    if not is_admin and checklist.employee_id != caller.employee_id:
        raise ForbiddenError("You can only complete items on your own onboarding checklist.")
    return item, checklist


async def complete_checklist_item(
    session: AsyncSession,
    caller: CallerIdentity,
    item_id: UUID,
    payload: ChecklistItemCompleteRequest,
) -> HrChecklistItems:
    """Complete a company-scoped checklist item after verifying evidence rules."""
    item, checklist = await _load_checklist_item_in_company(session, caller, item_id)
    template = (
        await session.execute(
            select(HrChecklistTemplates).where(HrChecklistTemplates.template_id == checklist.template_id)
        )
    ).scalar_one()

    items_list: list[dict[str, Any]] = template.items_json if isinstance(template.items_json, list) else []
    item_def: dict[str, Any] = next((d for d in items_list if d.get("item_code") == item.item_code), {})
    assert_checklist_evidence_satisfied(
        requires_evidence=bool(item_def.get("requires_evidence", False)),
        target_status=payload.item_status,
        evidence_document_id=payload.evidence_document_id,
    )

    item.item_status = payload.item_status
    item.evidence_document_id = payload.evidence_document_id or item.evidence_document_id
    item.completed_at = datetime.now(UTC) if payload.item_status == "DONE" else None

    await session.flush()
    open_remaining = (
        await session.execute(
            select(HrChecklistItems.item_id).where(
                HrChecklistItems.checklist_id == checklist.checklist_id,
                HrChecklistItems.item_status == "OPEN",
            )
        )
    ).scalar_one_or_none()
    if open_remaining is None:
        checklist.checklist_status = "COMPLETED"

    await session.commit()
    await session.refresh(item)
    return item


async def _create_joiner_events(
    session: AsyncSession, caller: CallerIdentity, emp: HrEmployees, payload: JoinerActivateRequest, now: datetime
) -> HrAccessProvisioningRequests:
    lifecycle_event = HrLifecycleEvents(
        employee_id=emp.employee_id,
        event_type="JOIN",
        effective_date=emp.joining_date,
        from_values={"employee_status": "PRE_JOINING"},
        to_values={"employee_status": "ACTIVE", "user_id": str(payload.user_id)},
        reason="Joiner activation on joining date",
        event_status="APPLIED",
        applied_at=now,
        created_by_user_id=caller.user_id,
    )
    session.add(lifecycle_event)
    await session.flush()

    required_approvers = 2 if payload.privileged_role_requested else 1
    prov = HrAccessProvisioningRequests(
        employee_id=emp.employee_id,
        lifecycle_event_id=lifecycle_event.lifecycle_event_id,
        request_type="JOINER",
        roles_to_add={"roles": payload.shared_roles_to_request, "required_approvers": required_approvers},
        request_status="QUEUED",
        requested_at=now,
        created_by_user_id=caller.user_id,
    )
    session.add(prov)
    await session.flush()
    enqueue_outbox_event(
        session,
        aggregate_type="ACCESS_PROVISIONING",
        aggregate_id=prov.provisioning_request_id,
        event_type="AccessProvisioningRequested",
        payload={
            "provisioning_request_id": prov.provisioning_request_id,
            "employee_id": emp.employee_id,
            "request_type": "JOINER",
            "required_approvers": required_approvers,
        },
    )
    enqueue_outbox_event(
        session,
        aggregate_type="EMPLOYEE",
        aggregate_id=emp.employee_id,
        event_type="EmployeeJoined",
        payload={"employee_id": emp.employee_id, "employee_status": emp.employee_status},
    )
    return prov


# @nist ac-6 "Enforce SoD on privileged joiner access activation"
async def activate_joiner(
    session: AsyncSession, caller: CallerIdentity, employee_id: UUID, payload: JoinerActivateRequest
) -> HrAccessProvisioningRequests:
    """Activate PRE_JOINING employee in caller's company and emit JOINER provisioning request."""
    emp, _ = await load_employee_and_primary_assignment(
        session, employee_id, company_id=caller.company_id, for_update=True
    )
    if emp.employee_status != "PRE_JOINING":
        raise ConflictError("Only PRE_JOINING employees can be activated via joiner workflow.")
    if payload.user_id == caller.user_id and payload.privileged_role_requested:
        raise ForbiddenError(
            "Segregation of duties: self-approval of privileged joiner access is prohibited.",
            code="SOD_VIOLATION",
        )

    now = datetime.now(UTC)
    emp.user_id = payload.user_id
    emp.employee_status = "ACTIVE"
    prov = await _create_joiner_events(session, caller, emp, payload, now)
    await session.commit()
    await session.refresh(prov)
    return prov


async def list_probation_alerts(
    session: AsyncSession,
    company_id: UUID,
    *,
    today: date | None = None,
    limit: int = 100,
    offset: int = 0,
) -> list[ProbationAlertOut]:
    """List T-30d/T-7d/overdue probation alerts within company scope."""
    ref_date = today or date.today()
    emps = (
        await session.execute(
            select(HrEmployees)
            .where(
                HrEmployees.company_id == company_id,
                HrEmployees.employee_status == "ACTIVE",
                HrEmployees.confirmation_date.is_(None),
                HrEmployees.probation_end_date.is_not(None),
            )
            .order_by(HrEmployees.probation_end_date.asc())
            .limit(limit)
            .offset(offset)
        )
    ).scalars().all()

    alerts: list[ProbationAlertOut] = []
    for emp in emps:
        if emp.probation_end_date is None:
            continue
        stage = classify_probation_reminder_window(emp.probation_end_date, today=ref_date)
        if stage is not None:
            alerts.append(
                ProbationAlertOut(
                    employee_id=emp.employee_id,
                    employee_number=emp.employee_number,
                    probation_end_date=emp.probation_end_date,
                    window_stage=stage,  # type: ignore[arg-type]
                )
            )
    return alerts


async def decide_probation(
    session: AsyncSession, caller: CallerIdentity, employee_id: UUID, payload: ProbationDecisionRequest
) -> HrLifecycleEvents:
    """Confirm, extend, or initiate separation for a probationary employee in caller's company."""
    emp, _ = await load_employee_and_primary_assignment(
        session, employee_id, company_id=caller.company_id, for_update=True
    )
    from_vals = {
        "confirmation_date": emp.confirmation_date.isoformat() if emp.confirmation_date else None,
        "probation_end_date": emp.probation_end_date.isoformat() if emp.probation_end_date else None,
        "employee_status": emp.employee_status,
    }
    if payload.action == "CONFIRMATION":
        emp.confirmation_date = payload.effective_date
    elif payload.action == "PROBATION_EXTENSION":
        emp.probation_end_date = payload.new_probation_end_date
    elif payload.action == "SEPARATION":
        emp.employee_status = "ON_NOTICE"

    event = HrLifecycleEvents(
        employee_id=emp.employee_id,
        event_type=payload.action,
        effective_date=payload.effective_date,
        from_values=from_vals,
        to_values={
            "confirmation_date": emp.confirmation_date.isoformat() if emp.confirmation_date else None,
            "probation_end_date": emp.probation_end_date.isoformat() if emp.probation_end_date else None,
            "employee_status": emp.employee_status,
        },
        reason=payload.reason,
        event_status="APPLIED",
        applied_at=datetime.now(UTC),
        created_by_user_id=caller.user_id,
    )
    session.add(event)
    await session.commit()
    await session.refresh(event)
    return event
