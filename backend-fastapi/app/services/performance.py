"""Module H9 — Performance, KPIs, SOP Publications, Goals & Multi-Line Reviews."""

from __future__ import annotations

from datetime import date, datetime, timezone
from decimal import Decimal
from uuid import UUID

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.errors import ConflictError, ForbiddenError, NotFoundError, ValidationAppError
from app.models.h1_org import HrReportingLines
from app.models.h2_employees import HrEmployees
from app.models.h9_performance import (
    HrGoals,
    HrKpiResults,
    HrKpis,
    HrReviews,
    HrSopAcknowledgements,
    HrSopPublications,
)
from app.schemas.performance import (
    GoalItemInput,
    GoalSetRequest,
    KpiCreate,
    KpiResultCreate,
    ReviewCycleInitRequest,
    ReviewSubmitRequest,
    SopPublicationCreate,
)
from app.services.outbox import enqueue_outbox_event

GOAL_TOTAL_WEIGHT_PCT = Decimal("100.00")


def validate_goal_weights(goals: list[GoalItemInput]) -> None:
    """Enforce HR-FR-038 requirement that cycle goal weights sum to exactly 100.00%."""
    total = sum((g.weight_pct for g in goals), Decimal("0.00"))
    if total != GOAL_TOTAL_WEIGHT_PCT:
        raise ValidationAppError(
            f"Goal weights must sum to {GOAL_TOTAL_WEIGHT_PCT}%, got {total}%."
        )


def build_review_participants(
    *,
    employee_id: UUID,
    solid_manager_id: UUID | None,
    dotted_manager_ids: list[UUID],
    hr_reviewer_id: UUID,
) -> list[tuple[str, UUID]]:
    """Build ordered review step tuples including DOTTED_MANAGER for dual-reporting officers."""
    participants: list[tuple[str, UUID]] = [("SELF", employee_id)]
    if solid_manager_id is not None:
        participants.append(("SOLID_MANAGER", solid_manager_id))
    for dotted_id in dict.fromkeys(dotted_manager_ids):
        if dotted_id != solid_manager_id:
            participants.append(("DOTTED_MANAGER", dotted_id))
    participants.append(("HR", hr_reviewer_id))
    return participants


async def _load_employee(
    session: AsyncSession, employee_id: UUID, company_id: UUID
) -> HrEmployees:
    emp = (
        await session.execute(
            select(HrEmployees).where(
                HrEmployees.employee_id == employee_id,
                HrEmployees.company_id == company_id,
            )
        )
    ).scalar_one_or_none()
    if emp is None:
        raise NotFoundError("Employee")
    return emp


async def create_kpi(
    session: AsyncSession, caller: CallerIdentity, payload: KpiCreate
) -> HrKpis:
    """Publish a KPI definition within COO company scope or Dept Head subtree scope."""
    if "COO" not in caller.roles and "DEPARTMENT_HEAD" in caller.roles:
        if (
            payload.owner_department_id is None
            or payload.owner_department_id not in caller.department_subtree_ids
        ):
            raise ForbiddenError(
                "Department Head can only create KPIs for owned department subtrees.",
                code="OUT_OF_SCOPE",
            )

    kpi = HrKpis(
        company_id=caller.company_id,
        kpi_code=payload.kpi_code.upper(),
        kpi_name=payload.kpi_name,
        unit=payload.unit,
        owner_branch_id=payload.owner_branch_id,
        owner_department_id=payload.owner_department_id,
        target_value=payload.target_value,
        valid_from=payload.valid_from,
        valid_until=payload.valid_until,
        created_by_user_id=caller.user_id,
    )
    session.add(kpi)
    await session.commit()
    await session.refresh(kpi)
    return kpi


async def list_kpis(session: AsyncSession, caller: CallerIdentity) -> list[HrKpis]:
    stmt = select(HrKpis).where(HrKpis.company_id == caller.company_id)
    if (
        "COO" not in caller.roles
        and "HR_ADMIN" not in caller.roles
        and "CEO" not in caller.roles
        and "DEPARTMENT_HEAD" in caller.roles
        and caller.department_subtree_ids
    ):
        stmt = stmt.where(HrKpis.owner_department_id.in_(caller.department_subtree_ids))
    return list((await session.execute(stmt)).scalars().all())


async def record_kpi_result(
    session: AsyncSession, caller: CallerIdentity, payload: KpiResultCreate
) -> HrKpiResults:
    kpi = (
        await session.execute(
            select(HrKpis).where(
                HrKpis.kpi_id == payload.kpi_id,
                HrKpis.company_id == caller.company_id,
            )
        )
    ).scalar_one_or_none()
    if kpi is None:
        raise NotFoundError("KPI")

    result = HrKpiResults(
        kpi_id=payload.kpi_id,
        period_start=payload.period_start,
        period_end=payload.period_end,
        actual_value=payload.actual_value,
        source=payload.source,
        created_by_user_id=caller.user_id,
    )
    session.add(result)
    await session.commit()
    await session.refresh(result)
    return result


async def publish_sop(
    session: AsyncSession, caller: CallerIdentity, payload: SopPublicationCreate
) -> HrSopPublications:
    """Publish an SOP to scoped branches/departments/designations (HR-FR-037)."""
    if "COO" not in caller.roles and "DEPARTMENT_HEAD" in caller.roles:
        dept_ids = payload.audience.department_ids
        if not dept_ids or not set(dept_ids).issubset(set(caller.department_subtree_ids)):
            raise ForbiddenError(
                "Department Head can only publish SOPs to own department subtree.",
                code="OUT_OF_SCOPE",
            )

    sop = HrSopPublications(
        document_id=payload.document_id,
        title=payload.title,
        audience_json=payload.audience.model_dump(mode="json"),
        acknowledge_by=payload.acknowledge_by,
        published_by_user_id=caller.user_id,
        created_by_user_id=caller.user_id,
    )
    session.add(sop)
    await session.flush()
    enqueue_outbox_event(
        session,
        aggregate_type="SOP_PUBLICATION",
        aggregate_id=sop.sop_publication_id,
        event_type="SopPublished",
        payload={
            "sop_publication_id": sop.sop_publication_id,
            "acknowledge_by": sop.acknowledge_by.isoformat() if sop.acknowledge_by else None,
        },
    )
    await session.commit()
    await session.refresh(sop)
    return sop


async def acknowledge_sop(
    session: AsyncSession, caller: CallerIdentity, sop_publication_id: UUID
) -> HrSopAcknowledgements:
    """Record unique employee acknowledgement for an SOP publication."""
    if caller.employee_id is None:
        raise ValidationAppError("Caller is not linked to an employee record.")

    sop = (
        await session.execute(
            select(HrSopPublications).where(
                HrSopPublications.sop_publication_id == sop_publication_id
            )
        )
    ).scalar_one_or_none()
    if sop is None:
        raise NotFoundError("SOP publication")

    dup = (
        await session.execute(
            select(HrSopAcknowledgements.acknowledgement_id).where(
                HrSopAcknowledgements.sop_publication_id == sop_publication_id,
                HrSopAcknowledgements.employee_id == caller.employee_id,
            )
        )
    ).scalar_one_or_none()
    if dup is not None:
        raise ConflictError("SOP has already been acknowledged by this employee.")

    ack = HrSopAcknowledgements(
        sop_publication_id=sop_publication_id,
        employee_id=caller.employee_id,
        acknowledged_at=datetime.now(timezone.utc),
    )
    session.add(ack)
    await session.commit()
    await session.refresh(ack)
    return ack


async def list_pending_sops_for_employee(
    session: AsyncSession, caller: CallerIdentity, *, today: date | None = None
) -> list[HrSopPublications]:
    """List SOPs pending acknowledgement by the signed-in employee."""
    if caller.employee_id is None:
        return []
    acked_ids = set(
        (
            await session.execute(
                select(HrSopAcknowledgements.sop_publication_id).where(
                    HrSopAcknowledgements.employee_id == caller.employee_id
                )
            )
        )
        .scalars()
        .all()
    )
    all_sops = (await session.execute(select(HrSopPublications))).scalars().all()
    return [s for s in all_sops if s.sop_publication_id not in acked_ids]


async def set_employee_cycle_goals(
    session: AsyncSession, caller: CallerIdentity, payload: GoalSetRequest
) -> list[HrGoals]:
    """Replace goals for an employee review cycle ensuring total weight == 100.00%."""
    validate_goal_weights(payload.goals)
    await _load_employee(session, payload.employee_id, caller.company_id)

    await session.execute(
        delete(HrGoals).where(
            HrGoals.employee_id == payload.employee_id,
            HrGoals.review_cycle_code == payload.review_cycle_code.upper(),
        )
    )
    created: list[HrGoals] = []
    for item in payload.goals:
        row = HrGoals(
            employee_id=payload.employee_id,
            review_cycle_code=payload.review_cycle_code.upper(),
            goal_text=item.goal_text,
            weight_pct=item.weight_pct,
            kpi_id=item.kpi_id,
            created_by_user_id=caller.user_id,
        )
        session.add(row)
        created.append(row)

    await session.commit()
    for row in created:
        await session.refresh(row)
    return created


async def initiate_review_cycle(
    session: AsyncSession, caller: CallerIdentity, payload: ReviewCycleInitRequest
) -> list[HrReviews]:
    """Create SELF, SOLID_MANAGER, DOTTED_MANAGER (if any), and HR review rows (HR-FR-038)."""
    await _load_employee(session, payload.employee_id, caller.company_id)
    lines = (
        await session.execute(
            select(HrReportingLines).where(
                HrReportingLines.employee_id == payload.employee_id,
                HrReportingLines.valid_until.is_(None),
            )
        )
    ).scalars().all()

    solid_mgr = next((ln.manager_employee_id for ln in lines if ln.line_type == "SOLID"), None)
    dotted_mgrs = [ln.manager_employee_id for ln in lines if ln.line_type == "DOTTED"]
    hr_reviewer = payload.hr_reviewer_employee_id or caller.employee_id or payload.employee_id

    participants = build_review_participants(
        employee_id=payload.employee_id,
        solid_manager_id=solid_mgr,
        dotted_manager_ids=dotted_mgrs,
        hr_reviewer_id=hr_reviewer,
    )
    reviews: list[HrReviews] = []
    for r_type, reviewer_id in participants:
        row = HrReviews(
            employee_id=payload.employee_id,
            review_cycle_code=payload.review_cycle_code.upper(),
            reviewer_employee_id=reviewer_id,
            reviewer_type=r_type,
            review_status="DRAFT",
            created_by_user_id=caller.user_id,
        )
        session.add(row)
        reviews.append(row)

    await session.commit()
    for row in reviews:
        await session.refresh(row)
    return reviews


async def submit_review(
    session: AsyncSession,
    caller: CallerIdentity,
    review_id: UUID,
    payload: ReviewSubmitRequest,
) -> HrReviews:
    """Update rating/comments and submit or calibrate a review with strict participant checks."""
    review = (
        await session.execute(select(HrReviews).where(HrReviews.review_id == review_id))
    ).scalar_one_or_none()
    if review is None:
        raise NotFoundError("Performance review")
    await _load_employee(session, review.employee_id, caller.company_id)

    is_hr = "HR_ADMIN" in caller.roles
    is_assigned_reviewer = (
        caller.employee_id is not None and caller.employee_id == review.reviewer_employee_id
    )
    if payload.review_status in {"CALIBRATED", "SHARED"} and not is_hr:
        raise ForbiddenError("Only HR_ADMIN can calibrate or share completed reviews.", code="MISSING_PERMISSION")
    if not is_hr and not is_assigned_reviewer:
        raise ForbiddenError("Only the assigned reviewer can edit this review.", code="OUT_OF_SCOPE")

    if payload.rating is not None:
        review.rating = payload.rating
    if payload.comments is not None:
        review.comments = payload.comments
    review.review_status = payload.review_status

    if payload.review_status in {"CALIBRATED", "SHARED"}:
        enqueue_outbox_event(
            session,
            aggregate_type="PERFORMANCE_REVIEW",
            aggregate_id=review.review_id,
            event_type="ReviewCompleted",
            payload={
                "review_id": review.review_id,
                "employee_id": review.employee_id,
                "review_cycle_code": review.review_cycle_code,
                "review_status": review.review_status,
            },
        )

    await session.commit()
    await session.refresh(review)
    return review


async def list_visible_reviews(
    session: AsyncSession,
    caller: CallerIdentity,
    *,
    employee_id: UUID | None = None,
    review_cycle_code: str | None = None,
) -> list[HrReviews]:
    """Return reviews visible strictly to the subject employee, assigned reviewers, and HR."""
    stmt = (
        select(HrReviews)
        .join(HrEmployees, HrEmployees.employee_id == HrReviews.employee_id)
        .where(HrEmployees.company_id == caller.company_id)
    )
    if employee_id is not None:
        stmt = stmt.where(HrReviews.employee_id == employee_id)
    if review_cycle_code is not None:
        stmt = stmt.where(HrReviews.review_cycle_code == review_cycle_code.upper())

    all_rows = (await session.execute(stmt)).scalars().all()
    if "HR_ADMIN" in caller.roles:
        return list(all_rows)

    visible = [
        r
        for r in all_rows
        if caller.employee_id is not None
        and (
            r.reviewer_employee_id == caller.employee_id
            or (
                r.employee_id == caller.employee_id
                and (r.reviewer_type == "SELF" or r.review_status == "SHARED")
            )
        )
    ]
    if employee_id is not None and caller.employee_id != employee_id and not visible:
        raise ForbiddenError(
            "Review content is visible only to the employee, assigned reviewers, and HR.",
            code="OUT_OF_SCOPE",
        )
    return visible
