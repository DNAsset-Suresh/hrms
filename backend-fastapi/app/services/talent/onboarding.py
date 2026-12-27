"""Submodule B6.1c — Onboarding checklists, evidence gate, joiner activation & probation (Module H3)."""

from __future__ import annotations

from datetime import UTC, date, datetime, timedelta
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.connectors.protocols import AccessRequestSubmission, ConnectorBundle, NotificationMessage
from app.connectors.registry import get_connectors
from app.core.auth import CallerIdentity
from app.core.errors import ConflictError, ForbiddenError, NotFoundError, ValidationAppError
from app.core.logging import get_correlation_id, get_logger
from app.models.h1_org import HrDesignations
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
from app.pdp.rls import apply_caller_rls_context
from app.schemas.talent import (
    ChecklistItemCompleteRequest,
    ChecklistTemplateCreate,
    JoinerActivateRequest,
)
from app.services.employee.directory import load_employee_and_primary_assignment
from app.services.employee.validators import assert_unique_employee_identity
from app.services.organisation import assert_unit_accepts_people, load_branch_in_company
from app.services.organisation.designations import assert_designation_assignable
from app.services.organisation.seat_hiring import claim_offer_seat
from app.services.organisation.seats import sync_seats
from app.services.outbox import enqueue_outbox_event

logger = get_logger(__name__)


def assert_checklist_evidence_satisfied(
    *,
    requires_evidence: bool,
    target_status: str,
    evidence_document_id: UUID | None,
) -> None:
    """Block completing a checklist item when mandatory evidence is missing (HR-FR-015)."""
    if target_status == "DONE" and requires_evidence and evidence_document_id is None:
        raise ValidationAppError("Checklist item requires evidence_document_id before marking DONE.")


async def create_checklist_template(
    session: AsyncSession, caller: CallerIdentity, payload: ChecklistTemplateCreate
) -> HrChecklistTemplates:
    """Create a company-verified onboarding or offboarding checklist template."""
    if payload.branch_id is not None:
        await load_branch_in_company(session, payload.branch_id, caller.company_id)
    if payload.designation_id is not None:
        desig = (
            await session.execute(
                select(HrDesignations.designation_id).where(
                    HrDesignations.designation_id == payload.designation_id,
                    HrDesignations.company_id == caller.company_id,
                )
            )
        ).scalar_one_or_none()
        if desig is None:
            raise NotFoundError("Designation")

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


async def _find_matching_template(
    session: AsyncSession,
    checklist_type: str,
    branch_id: UUID | None,
    designation_id: UUID | None,
) -> HrChecklistTemplates | None:
    if branch_id is not None or designation_id is not None:
        specific = (
            await session.execute(
                select(HrChecklistTemplates)
                .where(
                    HrChecklistTemplates.checklist_type == checklist_type,
                    (HrChecklistTemplates.branch_id == branch_id)
                    | (HrChecklistTemplates.designation_id == designation_id),
                )
                .order_by(HrChecklistTemplates.created_at.desc())
                .limit(1)
            )
        ).scalar_one_or_none()
        if specific is not None:
            return specific
    return (
        await session.execute(
            select(HrChecklistTemplates)
            .where(HrChecklistTemplates.checklist_type == checklist_type)
            .order_by(HrChecklistTemplates.created_at.desc())
            .limit(1)
        )
    ).scalar_one_or_none()


async def instantiate_checklist_from_template(
    session: AsyncSession,
    *,
    employee_id: UUID,
    checklist_type: str,
    reference_date: date,
    created_by_user_id: UUID,
    branch_id: UUID | None = None,
    designation_id: UUID | None = None,
) -> UUID | None:
    """Instantiate an ONBOARDING or OFFBOARDING checklist from matching active template."""
    template = await _find_matching_template(session, checklist_type, branch_id, designation_id)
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
    normalized_emp_no = employee_number.strip().upper()
    await assert_unique_employee_identity(
        session, company_id=caller.company_id, employee_number=normalized_emp_no, user_id=user_id
    )
    emp = _build_prejoining_employee(
        caller, offer, candidate, normalized_emp_no, user_id, employment_type, probation_months
    )
    session.add(emp)
    await session.flush()
    await assert_unit_accepts_people(session, branch_id=requisition.branch_id, department_id=requisition.department_id, team_id=None)
    await assert_designation_assignable(session, caller.company_id, offer.designation_id)
    department_id, team_id = await claim_offer_seat(session, caller.company_id, offer, requisition, emp)
    session.add(
        HrEmployeeAssignments(
            employee_id=emp.employee_id,
            branch_id=requisition.branch_id,
            department_id=department_id,
            team_id=team_id,
            designation_id=offer.designation_id,
            position_id=requisition.position_id,
            grade_id=offer.grade_id,
            is_primary=True,
            valid_from=offer.proposed_joining_date,
            created_by_user_id=caller.user_id,
        )
    )
    await sync_seats(session, [requisition.position_id])
    checklist_id = await instantiate_checklist_from_template(
        session,
        employee_id=emp.employee_id,
        checklist_type="ONBOARDING",
        reference_date=offer.proposed_joining_date,
        created_by_user_id=caller.user_id,
        branch_id=requisition.branch_id,
        designation_id=offer.designation_id,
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
    await apply_caller_rls_context(session, caller)
    item, checklist = await _load_checklist_item_in_company(session, caller, item_id)
    if item.item_status != "OPEN":
        raise ConflictError("Checklist item has already been finalised.")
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
            select(HrChecklistItems.item_id)
            .where(
                HrChecklistItems.checklist_id == checklist.checklist_id,
                HrChecklistItems.item_status == "OPEN",
            )
            .limit(1)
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


async def _dispatch_joiner_connectors(
    *,
    connectors: ConnectorBundle | None,
    caller_user_id: UUID,
    emp_id: UUID,
    payload: JoinerActivateRequest,
    prov: HrAccessProvisioningRequests,
    now: datetime,
) -> None:
    conn = connectors or get_connectors()
    corr_id = get_correlation_id()
    try:
        await conn.shared_core.submit_access_request(
            AccessRequestSubmission(
                provisioning_request_id=prov.provisioning_request_id,
                user_id=payload.user_id,
                request_type="JOINER",
                requested_roles=tuple(payload.shared_roles_to_request),
                sla_deadline_iso=(now + timedelta(days=1)).isoformat(),
                correlation_id=corr_id,
            )
        )
        await conn.shared_core.write_audit_event(
            actor_user_id=caller_user_id,
            action="JOINER_ACTIVATE",
            resource_type="ACCESS_PROVISIONING",
            resource_id=str(prov.provisioning_request_id),
            correlation_id=corr_id,
        )
        await conn.sales_notify.send_notification(
            NotificationMessage(
                recipient_user_id=payload.user_id,
                template_code="JOINER_WELCOME",
                reference_type="EMPLOYEE",
                reference_id=str(emp_id),
                metadata={"employee_status": "ACTIVE"},
                correlation_id=corr_id,
            )
        )
    except Exception:
        logger.warning(
            "Connector dispatch failed after joiner activation (%s); outbox event remains queued.",
            emp_id,
            exc_info=True,
        )


# @nist ac-6 "Enforce SoD on privileged joiner access activation"
async def activate_joiner(
    session: AsyncSession,
    caller: CallerIdentity,
    employee_id: UUID,
    payload: JoinerActivateRequest,
    *,
    connectors: ConnectorBundle | None = None,
) -> HrAccessProvisioningRequests:
    """Activate PRE_JOINING employee in caller's company and emit JOINER provisioning request."""
    await apply_caller_rls_context(session, caller)
    emp, assignment = await load_employee_and_primary_assignment(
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
    await sync_seats(session, [assignment.position_id if assignment else None])
    await session.commit()
    await session.refresh(prov)
    await _dispatch_joiner_connectors(
        connectors=connectors,
        caller_user_id=caller.user_id,
        emp_id=emp.employee_id,
        payload=payload,
        prov=prov,
        now=now,
    )
    return prov
