"""Submodules 3.1 & 3.2: Requisitions, Multi-Step Approvals, Candidates, Interviews & Offers."""

from __future__ import annotations

from datetime import datetime, timezone
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.errors import ConflictError, ForbiddenError, NotFoundError, ValidationAppError
from app.models.h1_org import HrPositions
from app.models.h2_employees import HrEmployees
from app.models.h3_talent import (
    HrApplications,
    HrApprovals,
    HrCandidates,
    HrInterviews,
    HrOffers,
    HrRequisitions,
)
from app.pdp.engine import ResourceContext, evaluate_policy
from app.schemas.talent import (
    ApplicationCreate,
    ApprovalDecideRequest,
    CandidateCreate,
    InterviewCreate,
    OfferAcceptRequest,
    OfferCreate,
    OfferOut,
    RequisitionCreate,
)
from app.services.onboarding import create_prejoining_from_offer
from app.services.org import assert_position_open_for_requisition


def build_requisition_approval_steps(reason: str) -> list[tuple[int, str]]:
    """Return ordered approval roles; NEW positions require Finance sign-off (HR-FR-013)."""
    steps: list[tuple[int, str]] = [
        (1, "DEPARTMENT_HEAD"),
        (2, "HR_ADMIN"),
    ]
    if reason == "NEW":
        steps.append((3, "FINANCIAL_ADMIN"))
    return steps


async def create_requisition(
    session: AsyncSession, caller: CallerIdentity, payload: RequisitionCreate
) -> HrRequisitions:
    dup = (
        await session.execute(
            select(HrRequisitions.requisition_id).where(
                HrRequisitions.requisition_reference == payload.requisition_reference.upper()
            )
        )
    ).scalar_one_or_none()
    if dup is not None:
        raise ConflictError("Requisition reference already exists.")

    if payload.position_id is not None:
        pos = (
            await session.execute(
                select(HrPositions).where(HrPositions.position_id == payload.position_id)
            )
        ).scalar_one_or_none()
        if pos is None:
            raise NotFoundError("Position")
        assert_position_open_for_requisition(pos.position_status)

    req = HrRequisitions(
        requisition_reference=payload.requisition_reference.upper(),
        position_id=payload.position_id,
        proposed_designation_id=payload.proposed_designation_id,
        branch_id=payload.branch_id,
        department_id=payload.department_id,
        headcount=payload.headcount,
        reason=payload.reason,
        hiring_manager_employee_id=payload.hiring_manager_employee_id,
        requisition_status="PENDING_APPROVAL",
        created_by_user_id=caller.user_id,
    )
    session.add(req)
    await session.flush()

    for step_no, role_code in build_requisition_approval_steps(payload.reason):
        session.add(
            HrApprovals(
                subject_type="REQUISITION",
                subject_id=req.requisition_id,
                step_no=step_no,
                approver_role_code=role_code,
                decision="PENDING",
                created_by_user_id=caller.user_id,
            )
        )

    await session.commit()
    await session.refresh(req)
    return req


async def list_requisitions(session: AsyncSession, caller: CallerIdentity) -> list[HrRequisitions]:
    stmt = select(HrRequisitions)
    if "BRANCH_MANAGER" in caller.roles and caller.assigned_branch_ids and "HR_ADMIN" not in caller.roles:
        stmt = stmt.where(HrRequisitions.branch_id.in_(caller.assigned_branch_ids))
    return list((await session.execute(stmt)).scalars().all())


async def decide_requisition_step(
    session: AsyncSession,
    caller: CallerIdentity,
    requisition_id: UUID,
    step_no: int,
    payload: ApprovalDecideRequest,
) -> HrRequisitions:
    req = (
        await session.execute(
            select(HrRequisitions).where(HrRequisitions.requisition_id == requisition_id)
        )
    ).scalar_one_or_none()
    if req is None:
        raise NotFoundError("Requisition")

    hiring_mgr = (
        await session.execute(
            select(HrEmployees).where(HrEmployees.employee_id == req.hiring_manager_employee_id)
        )
    ).scalar_one_or_none()
    if req.created_by_user_id == caller.user_id or (hiring_mgr and hiring_mgr.user_id == caller.user_id):
        raise ForbiddenError("Segregation of duties: creator or hiring manager cannot approve own requisition.", code="SOD_VIOLATION")

    step = (
        await session.execute(
            select(HrApprovals).where(
                HrApprovals.subject_type == "REQUISITION",
                HrApprovals.subject_id == requisition_id,
                HrApprovals.step_no == step_no,
            )
        )
    ).scalar_one_or_none()
    if step is None:
        raise NotFoundError("Approval step")
    if step.decision != "PENDING":
        raise ConflictError("Approval step has already been decided.")

    eligible_roles = {step.approver_role_code}
    if step.approver_role_code == "FINANCIAL_ADMIN":
        eligible_roles.add("CFO")
    if not (eligible_roles & set(caller.roles)):
        raise ForbiddenError(f"Step {step_no} requires role {step.approver_role_code}.")

    # Ensure prior steps are approved before deciding a later step.
    prior_pending = (
        await session.execute(
            select(HrApprovals.approval_id).where(
                HrApprovals.subject_type == "REQUISITION",
                HrApprovals.subject_id == requisition_id,
                HrApprovals.step_no < step_no,
                HrApprovals.decision != "APPROVED",
            )
        )
    ).scalar_one_or_none()
    if prior_pending is not None:
        raise ConflictError("Previous approval steps must be approved first.")

    step.decision = payload.decision
    step.reason = payload.reason
    step.approver_user_id = caller.user_id
    step.decided_at = datetime.now(timezone.utc)

    if payload.decision == "REJECTED":
        req.requisition_status = "CANCELLED"
    else:
        remaining = (
            await session.execute(
                select(HrApprovals.approval_id).where(
                    HrApprovals.subject_type == "REQUISITION",
                    HrApprovals.subject_id == requisition_id,
                    HrApprovals.decision != "APPROVED",
                )
            )
        ).scalar_one_or_none()
        if remaining is None:
            req.requisition_status = "OPEN"

    await session.commit()
    await session.refresh(req)
    return req


async def create_candidate(
    session: AsyncSession, caller: CallerIdentity, payload: CandidateCreate
) -> HrCandidates:
    candidate = HrCandidates(
        full_name=payload.full_name,
        email=str(payload.email).lower() if payload.email else None,
        mobile=payload.mobile,
        resume_document_id=payload.resume_document_id,
        source=payload.source,
        consent_to_retain_until=payload.consent_to_retain_until,
        created_by_user_id=caller.user_id,
    )
    session.add(candidate)
    await session.commit()
    await session.refresh(candidate)
    return candidate


async def create_application(
    session: AsyncSession, caller: CallerIdentity, payload: ApplicationCreate
) -> HrApplications:
    req = (
        await session.execute(
            select(HrRequisitions).where(HrRequisitions.requisition_id == payload.requisition_id)
        )
    ).scalar_one_or_none()
    if req is None:
        raise NotFoundError("Requisition")
    if req.requisition_status != "OPEN":
        raise ConflictError("Applications can only be submitted to OPEN requisitions.")

    dup = (
        await session.execute(
            select(HrApplications.application_id).where(
                HrApplications.requisition_id == payload.requisition_id,
                HrApplications.candidate_id == payload.candidate_id,
            )
        )
    ).scalar_one_or_none()
    if dup is not None:
        raise ConflictError("Candidate has already applied to this requisition.")

    app_row = HrApplications(
        requisition_id=payload.requisition_id,
        candidate_id=payload.candidate_id,
        application_stage="APPLIED",
        created_by_user_id=caller.user_id,
    )
    session.add(app_row)
    await session.commit()
    await session.refresh(app_row)
    return app_row


async def record_interview(
    session: AsyncSession, caller: CallerIdentity, payload: InterviewCreate
) -> HrInterviews:
    app_row = (
        await session.execute(
            select(HrApplications).where(HrApplications.application_id == payload.application_id)
        )
    ).scalar_one_or_none()
    if app_row is None:
        raise NotFoundError("Application")

    app_row.application_stage = "INTERVIEW"
    interview = HrInterviews(
        application_id=payload.application_id,
        round_no=payload.round_no,
        scheduled_at=payload.scheduled_at,
        panel_user_ids=[str(uid) for uid in payload.panel_user_ids],
        feedback=payload.feedback,
        rating=payload.rating,
        recommendation=payload.recommendation,
        created_by_user_id=caller.user_id,
    )
    session.add(interview)
    await session.commit()
    await session.refresh(interview)
    return interview


def serialize_offer_for_caller(offer: HrOffers, caller: CallerIdentity) -> OfferOut:
    """Redact annual_ctc (RESTRICTED_PAYROLL) unless caller passes payroll PDP check."""
    can_view_ctc = (
        evaluate_policy(
            caller,
            ResourceContext(
                resource_type="OFFER",
                company_id=caller.company_id,
                sensitivity_class="RESTRICTED_PAYROLL",
                resource_id=offer.offer_id,
            ),
            "payroll.view",
            channel="API",
            purpose="View offer CTC",
        ).decision
        == "ALLOW"
    )
    return OfferOut(
        offer_id=offer.offer_id,
        application_id=offer.application_id,
        designation_id=offer.designation_id,
        grade_id=offer.grade_id,
        annual_ctc=offer.annual_ctc if can_view_ctc else None,
        currency_code=offer.currency_code,
        proposed_joining_date=offer.proposed_joining_date,
        offer_document_id=offer.offer_document_id,
        offer_status=offer.offer_status,
    )


async def create_offer(
    session: AsyncSession, caller: CallerIdentity, payload: OfferCreate
) -> OfferOut:
    app_row = (
        await session.execute(
            select(HrApplications).where(HrApplications.application_id == payload.application_id)
        )
    ).scalar_one_or_none()
    if app_row is None:
        raise NotFoundError("Application")

    app_row.application_stage = "OFFER"
    offer = HrOffers(
        application_id=payload.application_id,
        designation_id=payload.designation_id,
        grade_id=payload.grade_id,
        annual_ctc=payload.annual_ctc,
        currency_code=payload.currency_code.upper(),
        proposed_joining_date=payload.proposed_joining_date,
        offer_document_id=payload.offer_document_id,
        offer_status="SENT",
        created_by_user_id=caller.user_id,
    )
    session.add(offer)
    await session.commit()
    await session.refresh(offer)
    return serialize_offer_for_caller(offer, caller)


async def accept_offer(
    session: AsyncSession, caller: CallerIdentity, offer_id: UUID, payload: OfferAcceptRequest
) -> dict[str, str]:
    offer = (
        await session.execute(select(HrOffers).where(HrOffers.offer_id == offer_id))
    ).scalar_one_or_none()
    if offer is None:
        raise NotFoundError("Offer")
    if offer.offer_status != "SENT":
        raise ConflictError("Only SENT offers can transition to ACCEPTED.")

    app_row = (
        await session.execute(
            select(HrApplications).where(HrApplications.application_id == offer.application_id)
        )
    ).scalar_one()
    req = (
        await session.execute(
            select(HrRequisitions).where(HrRequisitions.requisition_id == app_row.requisition_id)
        )
    ).scalar_one()
    cand = (
        await session.execute(
            select(HrCandidates).where(HrCandidates.candidate_id == app_row.candidate_id)
        )
    ).scalar_one()

    offer.offer_status = "ACCEPTED"
    app_row.application_stage = "HIRED"

    emp_id, checklist_id = await create_prejoining_from_offer(
        session,
        caller=caller,
        offer=offer,
        requisition=req,
        candidate=cand,
        employee_number=payload.employee_number,
        user_id=payload.user_id,
        employment_type=payload.employment_type,
        probation_months=payload.probation_months,
    )
    await session.commit()
    return {
        "offer_id": str(offer.offer_id),
        "offer_status": offer.offer_status,
        "employee_id": str(emp_id),
        "checklist_id": str(checklist_id) if checklist_id else "",
    }
