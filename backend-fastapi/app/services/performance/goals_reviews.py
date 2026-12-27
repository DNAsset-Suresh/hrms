"""Submodule B6.2b — Employee cycle goals, dual-reporting reviews & visibility (Module H9)."""

from __future__ import annotations

from decimal import Decimal
from uuid import UUID

from sqlalchemy import delete, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.errors import ConflictError, ForbiddenError, NotFoundError, ValidationAppError
from app.models.h1_org import HrReportingLines
from app.models.h2_employees import HrEmployees
from app.models.h9_performance import HrGoals, HrKpis, HrReviews
from app.pdp.catalogue import ROLE_POLICIES
from app.pdp.rls import apply_caller_rls_context
from app.schemas.performance import (
    GoalItemInput,
    GoalSetRequest,
    ReviewCycleInitRequest,
    ReviewSubmitRequest,
)
from app.services.employee.directory import load_employee_and_primary_assignment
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


async def _validate_goal_kpi_refs(
    session: AsyncSession, company_id: UUID, goals: list[GoalItemInput]
) -> None:
    kpi_ids = {g.kpi_id for g in goals if g.kpi_id is not None}
    if not kpi_ids:
        return
    found = set(
        (
            await session.execute(
                select(HrKpis.kpi_id).where(
                    HrKpis.kpi_id.in_(kpi_ids),
                    HrKpis.company_id == company_id,
                )
            )
        )
        .scalars()
        .all()
    )
    if len(found) != len(kpi_ids):
        raise NotFoundError("KPI")


# @nist ac-3 "Enforce target employee ABAC and self-only goal boundaries"
def _assert_goal_review_target_abac(
    caller: CallerIdentity, target_employee_id: UUID, assignment: object | None
) -> None:
    if "HR_ADMIN" in caller.roles:
        return
    if caller.employee_id is not None and target_employee_id == caller.employee_id:
        return
    has_manage = any(
        (pol := ROLE_POLICIES.get(r.upper())) is not None and "review.manage" in pol.permissions
        for r in caller.roles
    )
    if not has_manage:
        raise ForbiddenError(
            "Employees without review management permissions can only manage their own goals.",
            code="OUT_OF_SCOPE",
        )
    dept_id = getattr(assignment, "department_id", None)
    branch_id = getattr(assignment, "branch_id", None)
    dept_ok = dept_id is not None and dept_id in caller.department_subtree_ids
    branch_ok = not caller.assigned_branch_ids or (
        branch_id is not None and branch_id in caller.assigned_branch_ids
    )
    if not (dept_ok and branch_ok):
        raise ForbiddenError(
            "Target employee is outside caller's department or branch review scope.",
            code="OUT_OF_SCOPE",
        )


async def set_employee_cycle_goals(
    session: AsyncSession, caller: CallerIdentity, payload: GoalSetRequest
) -> list[HrGoals]:
    """Replace goals for an employee review cycle ensuring total weight == 100.00%."""
    if isinstance(session, AsyncSession):
        await apply_caller_rls_context(session, caller)
    validate_goal_weights(payload.goals)
    _, assignment = await load_employee_and_primary_assignment(
        session, payload.employee_id, company_id=caller.company_id, for_update=True
    )
    _assert_goal_review_target_abac(caller, payload.employee_id, assignment)
    await _validate_goal_kpi_refs(session, caller.company_id, payload.goals)

    cycle_code = payload.review_cycle_code.strip().upper()
    await session.execute(
        delete(HrGoals).where(
            HrGoals.employee_id == payload.employee_id,
            HrGoals.review_cycle_code == cycle_code,
        )
    )
    created: list[HrGoals] = []
    for item in payload.goals:
        row = HrGoals(
            employee_id=payload.employee_id,
            review_cycle_code=cycle_code,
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


async def _build_review_rows_for_employee(
    session: AsyncSession, caller: CallerIdentity, payload: ReviewCycleInitRequest, cycle_code: str
) -> list[HrReviews]:
    lines = (
        await session.execute(
            select(HrReportingLines).where(
                HrReportingLines.employee_id == payload.employee_id,
                HrReportingLines.valid_until.is_(None),
            )
        )
    ).scalars().all()
    participants = build_review_participants(
        employee_id=payload.employee_id,
        solid_manager_id=next((ln.manager_employee_id for ln in lines if ln.line_type == "SOLID"), None),
        dotted_manager_ids=[ln.manager_employee_id for ln in lines if ln.line_type == "DOTTED"],
        hr_reviewer_id=payload.hr_reviewer_employee_id or caller.employee_id or payload.employee_id,
    )
    return [
        HrReviews(
            employee_id=payload.employee_id,
            review_cycle_code=cycle_code,
            reviewer_employee_id=reviewer_id,
            reviewer_type=r_type,
            review_status="DRAFT",
            created_by_user_id=caller.user_id,
        )
        for r_type, reviewer_id in participants
    ]


async def initiate_review_cycle(
    session: AsyncSession, caller: CallerIdentity, payload: ReviewCycleInitRequest
) -> list[HrReviews]:
    """Create SELF, SOLID_MANAGER, DOTTED_MANAGER (if any), and HR review rows (HR-FR-038)."""
    if isinstance(session, AsyncSession):
        await apply_caller_rls_context(session, caller)
    _, assignment = await load_employee_and_primary_assignment(
        session, payload.employee_id, company_id=caller.company_id, for_update=True
    )
    if isinstance(session, AsyncSession):
        _assert_goal_review_target_abac(caller, payload.employee_id, assignment)
    cycle_code = payload.review_cycle_code.strip().upper()
    existing = (
        await session.execute(
            select(HrReviews.review_id)
            .where(HrReviews.employee_id == payload.employee_id, HrReviews.review_cycle_code == cycle_code)
            .limit(1)
        )
    ).scalar_one_or_none()
    if existing is not None:
        raise ConflictError(f"Review cycle '{cycle_code}' already initiated for employee.")

    reviews = await _build_review_rows_for_employee(session, caller, payload, cycle_code)
    for row in reviews:
        session.add(row)
    await session.commit()
    for row in reviews:
        await session.refresh(row)
    return reviews


async def _load_and_authorize_review(
    session: AsyncSession, caller: CallerIdentity, review_id: UUID, target_status: str
) -> HrReviews:
    review = (
        await session.execute(
            select(HrReviews)
            .join(HrEmployees, HrEmployees.employee_id == HrReviews.employee_id)
            .where(HrReviews.review_id == review_id, HrEmployees.company_id == caller.company_id)
            .with_for_update()
        )
    ).scalar_one_or_none()
    if review is None:
        raise NotFoundError("Performance review")
    if review.review_status == "SHARED":
        raise ConflictError("Shared performance reviews cannot be modified.")

    is_hr = "HR_ADMIN" in caller.roles
    is_assigned = caller.employee_id is not None and caller.employee_id == review.reviewer_employee_id
    if target_status in {"CALIBRATED", "SHARED"} and not is_hr:
        raise ForbiddenError("Only HR_ADMIN can calibrate or share completed reviews.", code="MISSING_PERMISSION")
    if not is_hr and not is_assigned:
        raise ForbiddenError("Only the assigned reviewer can edit this review.", code="OUT_OF_SCOPE")
    return review


# @nist ac-3 "Enforce assigned reviewer and HR calibration boundaries on performance reviews"
async def submit_review(
    session: AsyncSession,
    caller: CallerIdentity,
    review_id: UUID,
    payload: ReviewSubmitRequest,
) -> HrReviews:
    """Update rating/comments and submit or calibrate a review with participant checks."""
    if isinstance(session, AsyncSession):
        await apply_caller_rls_context(session, caller)
    review = await _load_and_authorize_review(session, caller, review_id, payload.review_status)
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


# @nist ac-6 "Restrict unshared review visibility strictly to assigned reviewer, SELF, or HR"
async def list_visible_reviews(
    session: AsyncSession,
    caller: CallerIdentity,
    *,
    employee_id: UUID | None = None,
    review_cycle_code: str | None = None,
    limit: int = 100,
    offset: int = 0,
) -> list[HrReviews]:
    """Return reviews visible strictly to the subject employee, assigned reviewers, and HR."""
    if isinstance(session, AsyncSession):
        await apply_caller_rls_context(session, caller)
    stmt = (
        select(HrReviews)
        .join(HrEmployees, HrEmployees.employee_id == HrReviews.employee_id)
        .where(HrEmployees.company_id == caller.company_id)
        .order_by(HrReviews.review_cycle_code.desc(), HrReviews.created_at.desc())
    )
    if employee_id is not None:
        stmt = stmt.where(HrReviews.employee_id == employee_id)
    if review_cycle_code is not None:
        stmt = stmt.where(HrReviews.review_cycle_code == review_cycle_code.upper())

    if "HR_ADMIN" not in caller.roles:
        if caller.employee_id is None:
            if employee_id is not None:
                raise ForbiddenError(
                    "Review content is visible only to the employee, assigned reviewers, and HR.",
                    code="OUT_OF_SCOPE",
                )
            return []
        stmt = stmt.where(
            or_(
                HrReviews.reviewer_employee_id == caller.employee_id,
                (HrReviews.employee_id == caller.employee_id)
                & or_(HrReviews.reviewer_type == "SELF", HrReviews.review_status == "SHARED"),
            )
        )

    rows = list((await session.execute(stmt.limit(limit).offset(offset))).scalars().all())
    if employee_id is not None and "HR_ADMIN" not in caller.roles and caller.employee_id != employee_id and not rows:
        raise ForbiddenError(
            "Review content is visible only to the employee, assigned reviewers, and HR.",
            code="OUT_OF_SCOPE",
        )
    return rows
