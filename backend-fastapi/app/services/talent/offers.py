"""Submodule B6.1b — Candidates, applications, interviews & CTC-masked offers (Module H3)."""

from __future__ import annotations

from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.errors import ConflictError, NotFoundError
from app.models.h1_org import HrBranches, HrDesignations
from app.models.h3_talent import (
    HrApplications,
    HrCandidates,
    HrInterviews,
    HrOffers,
    HrRequisitions,
)
from app.pdp.engine import ResourceContext, evaluate_policy
from app.schemas.talent import (
    ApplicationCreate,
    CandidateCreate,
    InterviewCreate,
    OfferAcceptRequest,
    OfferCreate,
    OfferOut,
)
from app.services.talent.onboarding import create_prejoining_from_offer
from app.services.talent.requisitions import load_requisition_in_company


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


# @nist ac-6 "Redact RESTRICTED_PAYROLL annual_ctc for non-payroll callers"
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


async def _validate_offer_creation(
    session: AsyncSession, caller: CallerIdentity, payload: OfferCreate
) -> HrApplications:
    app_row = await _load_application_in_company(
        session, payload.application_id, caller.company_id, for_update=True
    )
    if app_row.application_stage in {"HIRED", "REJECTED"}:
        raise ConflictError(f"Cannot issue offer for {app_row.application_stage} application.")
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
    return app_row


async def create_offer(
    session: AsyncSession, caller: CallerIdentity, payload: OfferCreate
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
    return serialize_offer_for_caller(offer, caller)


async def accept_offer(
    session: AsyncSession, caller: CallerIdentity, offer_id: UUID, payload: OfferAcceptRequest
) -> dict[str, str]:
    """Accept a SENT offer inside caller's company, provisioning PRE_JOINING employee & checklist."""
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
    return {
        "offer_id": str(offer.offer_id),
        "offer_status": offer.offer_status,
        "employee_id": str(emp_id),
        "checklist_id": str(checklist_id) if checklist_id else "",
    }
