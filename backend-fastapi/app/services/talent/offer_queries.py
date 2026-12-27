"""Read/list query helpers and CTC-redacting serializers for Talent Acquisition (Module H3)."""

from __future__ import annotations

from uuid import UUID

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.models.h1_org import HrBranches
from app.models.h2_employees import HrEmployees
from app.models.h3_talent import (
    HrApplications,
    HrCandidates,
    HrInterviews,
    HrOffers,
    HrRequisitions,
)
from app.pdp.engine import ResourceContext, evaluate_policy
from app.schemas.talent import OfferOut
from app.services.employee.validators import escape_like_pattern
from app.services.talent.requisitions import apply_requisition_abac_scope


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


async def list_candidates(
    session: AsyncSession,
    caller: CallerIdentity,
    *,
    source: str | None = None,
    search: str | None = None,
    limit: int = 100,
    offset: int = 0,
) -> list[HrCandidates]:
    """List candidate profiles scoped to caller's company applications or creators."""
    company_cand_ids = (
        select(HrApplications.candidate_id)
        .join(HrRequisitions, HrRequisitions.requisition_id == HrApplications.requisition_id)
        .join(HrBranches, HrBranches.branch_id == HrRequisitions.branch_id)
        .where(HrBranches.company_id == caller.company_id)
    )
    company_user_ids = select(HrEmployees.user_id).where(
        HrEmployees.company_id == caller.company_id, HrEmployees.user_id.is_not(None)
    )
    stmt = (
        select(HrCandidates)
        .where(
            or_(
                HrCandidates.candidate_id.in_(company_cand_ids),
                HrCandidates.created_by_user_id == caller.user_id,
                HrCandidates.created_by_user_id.in_(company_user_ids),
            )
        )
        .order_by(HrCandidates.created_at.desc())
    )
    if source is not None:
        stmt = stmt.where(HrCandidates.source == source.strip().upper())
    if search and search.strip():
        pattern = f"%{escape_like_pattern(search.strip().lower())}%"
        stmt = stmt.where(
            or_(
                func.lower(HrCandidates.full_name).like(pattern, escape="\\"),
                func.lower(func.coalesce(HrCandidates.email, "")).like(pattern, escape="\\"),
            )
        )
    return list((await session.execute(stmt.limit(limit).offset(offset))).scalars().all())


async def list_applications(
    session: AsyncSession,
    caller: CallerIdentity,
    *,
    requisition_id: UUID | None = None,
    application_stage: str | None = None,
    limit: int = 100,
    offset: int = 0,
) -> list[HrApplications]:
    """List job applications scoped to caller company and branch ABAC rules."""
    stmt = (
        select(HrApplications)
        .join(HrRequisitions, HrRequisitions.requisition_id == HrApplications.requisition_id)
        .join(HrBranches, HrBranches.branch_id == HrRequisitions.branch_id)
        .where(HrBranches.company_id == caller.company_id)
        .order_by(HrApplications.created_at.desc())
    )
    stmt = apply_requisition_abac_scope(stmt, caller)
    if requisition_id is not None:
        stmt = stmt.where(HrApplications.requisition_id == requisition_id)
    if application_stage is not None:
        stmt = stmt.where(HrApplications.application_stage == application_stage.strip().upper())
    return list((await session.execute(stmt.limit(limit).offset(offset))).scalars().all())


async def list_interviews(
    session: AsyncSession,
    caller: CallerIdentity,
    *,
    application_id: UUID | None = None,
    limit: int = 100,
    offset: int = 0,
) -> list[HrInterviews]:
    """List interview rounds scoped to caller company requisitions."""
    stmt = (
        select(HrInterviews)
        .join(HrApplications, HrApplications.application_id == HrInterviews.application_id)
        .join(HrRequisitions, HrRequisitions.requisition_id == HrApplications.requisition_id)
        .join(HrBranches, HrBranches.branch_id == HrRequisitions.branch_id)
        .where(HrBranches.company_id == caller.company_id)
        .order_by(HrInterviews.scheduled_at.desc())
    )
    stmt = apply_requisition_abac_scope(stmt, caller)
    if application_id is not None:
        stmt = stmt.where(HrInterviews.application_id == application_id)
    return list((await session.execute(stmt.limit(limit).offset(offset))).scalars().all())


async def list_offers(
    session: AsyncSession,
    caller: CallerIdentity,
    *,
    application_id: UUID | None = None,
    offer_status: str | None = None,
    limit: int = 100,
    offset: int = 0,
) -> list[OfferOut]:
    """List company offers, redacting annual_ctc unless caller passes RESTRICTED_PAYROLL PDP."""
    stmt = (
        select(HrOffers)
        .join(HrApplications, HrApplications.application_id == HrOffers.application_id)
        .join(HrRequisitions, HrRequisitions.requisition_id == HrApplications.requisition_id)
        .join(HrBranches, HrBranches.branch_id == HrRequisitions.branch_id)
        .where(HrBranches.company_id == caller.company_id)
        .order_by(HrOffers.created_at.desc())
    )
    stmt = apply_requisition_abac_scope(stmt, caller)
    if application_id is not None:
        stmt = stmt.where(HrOffers.application_id == application_id)
    if offer_status is not None:
        stmt = stmt.where(HrOffers.offer_status == offer_status.strip().upper())
    offers = (await session.execute(stmt.limit(limit).offset(offset))).scalars().all()
    return [serialize_offer_for_caller(offer, caller) for offer in offers]
