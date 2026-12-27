"""Submodule B6.1b — Candidates, applications, interviews & CTC-masked offers (Module H3)."""

from __future__ import annotations

from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.connectors.protocols import ConnectorBundle, NotificationMessage
from app.connectors.registry import get_connectors
from app.core.auth import CallerIdentity
from app.core.errors import ConflictError, NotFoundError
from app.core.logging import get_correlation_id, get_logger
from app.models.h1_org import HrBranches
from app.models.h2_employees import HrEmployees
from app.models.h3_talent import (
    HrApplications,
    HrCandidates,
    HrInterviews,
    HrOffers,
    HrRequisitions,
)
from app.pdp.rls import apply_caller_rls_context
from app.schemas.talent import (
    ApplicationCreate,
    CandidateCreate,
    InterviewCreate,
    OfferAcceptRequest,
    OfferCreate,
    OfferOut,
)
from app.services.organisation import assert_unit_accepts_people
from app.services.organisation.designations import assert_designation_assignable
from app.services.organisation.seat_hiring import assert_seat_offerable
from app.services.talent.offer_queries import serialize_offer_for_caller
from app.services.talent.onboarding import create_prejoining_from_offer
from app.services.talent.requisitions import load_requisition_in_company

logger = get_logger(__name__)


async def _dispatch_talent_notification(
    session: AsyncSession,
    *,
    connectors: ConnectorBundle | None,
    recipient_user_id: UUID | None,
    hiring_manager_employee_id: UUID | None = None,
    requisition_id: UUID | None = None,
    template_code: str,
    reference_id: UUID,
    status_label: str,
) -> None:
    hm_emp_id = hiring_manager_employee_id
    if hm_emp_id is None and requisition_id is not None and isinstance(session, AsyncSession):
        hm_emp_id = (
            await session.execute(
                select(HrRequisitions.hiring_manager_employee_id).where(
                    HrRequisitions.requisition_id == requisition_id
                )
            )
        ).scalar_one_or_none()
    target_uid = recipient_user_id
    if target_uid is None and hm_emp_id is not None and isinstance(session, AsyncSession):
        target_uid = (
            await session.execute(
                select(HrEmployees.user_id).where(HrEmployees.employee_id == hm_emp_id)
            )
        ).scalar_one_or_none()
    if target_uid is None:
        return
    conn = connectors or get_connectors()
    try:
        await conn.sales_notify.send_notification(
            NotificationMessage(
                recipient_user_id=target_uid,
                template_code=template_code,
                reference_type="OFFER",
                reference_id=str(reference_id),
                metadata={"offer_status": status_label},
                correlation_id=get_correlation_id(),
            )
        )
    except Exception:
        logger.warning(
            "Talent notification dispatch failed for %s (%s).", template_code, reference_id, exc_info=True
        )


async def create_candidate(
    session: AsyncSession, caller: CallerIdentity, payload: CandidateCreate
) -> HrCandidates:
    """Create a candidate profile with explicit retention consent expiry."""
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
    """Submit a candidate application to an OPEN company requisition."""
    req = await load_requisition_in_company(
        session, payload.requisition_id, caller.company_id
    )
    if req.requisition_status != "OPEN":
        raise ConflictError("Applications can only be submitted to OPEN requisitions.")

    cand = (
        await session.execute(
            select(HrCandidates.candidate_id).where(HrCandidates.candidate_id == payload.candidate_id)
        )
    ).scalar_one_or_none()
    if cand is None:
        raise NotFoundError("Candidate")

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


async def _load_application_in_company(
    session: AsyncSession,
    application_id: UUID,
    company_id: UUID,
    *,
    for_update: bool = False,
) -> HrApplications:
    stmt = (
        select(HrApplications)
        .join(HrRequisitions, HrRequisitions.requisition_id == HrApplications.requisition_id)
        .join(HrBranches, HrBranches.branch_id == HrRequisitions.branch_id)
        .where(
            HrApplications.application_id == application_id,
            HrBranches.company_id == company_id,
        )
    )
    if for_update:
        stmt = stmt.with_for_update()
    app_row = (await session.execute(stmt)).scalar_one_or_none()
    if app_row is None:
        raise NotFoundError("Application")
    return app_row


async def record_interview(
    session: AsyncSession, caller: CallerIdentity, payload: InterviewCreate
) -> HrInterviews:
    """Record panel interview round and advance application stage inside caller's company."""
    app_row = await _load_application_in_company(
        session, payload.application_id, caller.company_id, for_update=True
    )
    if app_row.application_stage in {"HIRED", "REJECTED"}:
        raise ConflictError(f"Cannot record interview for {app_row.application_stage} application.")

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


async def _validate_offer_creation(
    session: AsyncSession, caller: CallerIdentity, payload: OfferCreate
) -> HrApplications:
    app_row = await _load_application_in_company(
        session, payload.application_id, caller.company_id, for_update=True
    )
    if app_row.application_stage in {"HIRED", "REJECTED"}:
        raise ConflictError(f"Cannot issue offer for {app_row.application_stage} application.")
    await assert_designation_assignable(session, caller.company_id, payload.designation_id)
    existing_open = (
        await session.execute(
            select(HrOffers.offer_id).where(
                HrOffers.application_id == payload.application_id,
                HrOffers.offer_status.in_(["SENT", "ACCEPTED"]),
            )
        )
    ).scalar_one_or_none()
    if existing_open is not None:
        raise ConflictError("Application already has an active or accepted offer.")
    unit = (
        await session.execute(
            select(HrRequisitions.branch_id, HrRequisitions.department_id, HrRequisitions.position_id).where(
                HrRequisitions.requisition_id == app_row.requisition_id
            )
        )
    ).one()
    await assert_unit_accepts_people(
        session, branch_id=unit.branch_id, department_id=unit.department_id, team_id=None
    )
    await assert_seat_offerable(session, caller.company_id, unit.position_id, payload.designation_id)
    return app_row


async def create_offer(
    session: AsyncSession,
    caller: CallerIdentity,
    payload: OfferCreate,
    *,
    connectors: ConnectorBundle | None = None,
) -> OfferOut:
    """Issue a SENT offer on an active company application and mask CTC per caller PDP."""
    app_row = await _validate_offer_creation(session, caller, payload)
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
    await _dispatch_talent_notification(
        session,
        connectors=connectors,
        recipient_user_id=None,
        requisition_id=app_row.requisition_id,
        template_code="OFFER_ISSUED",
        reference_id=offer.offer_id,
        status_label=offer.offer_status,
    )
    return serialize_offer_for_caller(offer, caller)


async def _load_offer_for_acceptance(
    session: AsyncSession, caller: CallerIdentity, offer_id: UUID
) -> HrOffers:
    offer = (
        await session.execute(
            select(HrOffers)
            .join(HrApplications, HrApplications.application_id == HrOffers.application_id)
            .join(HrRequisitions, HrRequisitions.requisition_id == HrApplications.requisition_id)
            .join(HrBranches, HrBranches.branch_id == HrRequisitions.branch_id)
            .where(HrOffers.offer_id == offer_id, HrBranches.company_id == caller.company_id)
            .with_for_update()
        )
    ).scalar_one_or_none()
    if offer is None:
        raise NotFoundError("Offer")
    if offer.offer_status != "SENT":
        raise ConflictError("Only SENT offers can transition to ACCEPTED.")
    return offer


async def accept_offer(
    session: AsyncSession,
    caller: CallerIdentity,
    offer_id: UUID,
    payload: OfferAcceptRequest,
    *,
    connectors: ConnectorBundle | None = None,
) -> dict[str, str]:
    """Accept a SENT offer inside caller's company, provisioning PRE_JOINING employee & checklist."""
    await apply_caller_rls_context(session, caller)
    offer = await _load_offer_for_acceptance(session, caller, offer_id)
    app_row = await _load_application_in_company(
        session, offer.application_id, caller.company_id, for_update=True
    )
    req = await load_requisition_in_company(session, app_row.requisition_id, caller.company_id)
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
    await _dispatch_talent_notification(
        session,
        connectors=connectors,
        recipient_user_id=payload.user_id,
        hiring_manager_employee_id=req.hiring_manager_employee_id,
        template_code="OFFER_ACCEPTED",
        reference_id=offer.offer_id,
        status_label=offer.offer_status,
    )
    return {
        "offer_id": str(offer.offer_id),
        "offer_status": offer.offer_status,
        "employee_id": str(emp_id),
        "checklist_id": str(checklist_id) if checklist_id else "",
    }
