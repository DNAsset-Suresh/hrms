"""Submodule B6.1a — Requisitions & multi-step SoD approvals (Module H3)."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.errors import ConflictError, ForbiddenError, NotFoundError
from app.models.h1_org import HrBranches, HrDepartments, HrPositions
from app.models.h2_employees import HrEmployees
from app.models.h3_talent import HrApprovals, HrRequisitions
from app.pdp.engine import ResourceContext, evaluate_policy, record_policy_decision
from app.pdp.rls import apply_caller_rls_context
from app.schemas.talent import ApprovalDecideRequest, RequisitionCreate
from app.services.organisation import (
    assert_position_open_for_requisition,
    assert_unit_accepts_people,
    load_branch_in_company,
)
from app.services.organisation.designations import assert_designation_assignable
from app.services.organisation.seat_hiring import assert_seat_recruitable


def build_requisition_approval_steps(reason: str) -> list[tuple[int, str]]:
    """Return ordered approval roles; NEW positions require Finance sign-off (HR-FR-013)."""
    steps: list[tuple[int, str]] = [
        (1, "DEPARTMENT_HEAD"),
        (2, "HR_ADMIN"),
    ]
    if reason == "NEW":
        steps.append((3, "FINANCIAL_ADMIN"))
    return steps


async def load_requisition_in_company(
    session: AsyncSession,
    requisition_id: UUID,
    company_id: UUID,
    *,
    for_update: bool = False,
) -> HrRequisitions:
    """Load a requisition verified inside caller company scope, optionally locked."""
    stmt = (
        select(HrRequisitions)
        .join(HrBranches, HrBranches.branch_id == HrRequisitions.branch_id)
        .where(
            HrRequisitions.requisition_id == requisition_id,
            HrBranches.company_id == company_id,
        )
    )
    if for_update:
        stmt = stmt.with_for_update()
    req = (await session.execute(stmt)).scalar_one_or_none()
    if req is None:
        raise NotFoundError("Requisition")
    return req


async def _validate_requisition_refs(
    session: AsyncSession, company_id: UUID, payload: RequisitionCreate
) -> None:
    if payload.department_id is not None:
        dept = (
            await session.execute(
                select(HrDepartments.department_id).where(
                    HrDepartments.department_id == payload.department_id,
                    HrDepartments.company_id == company_id,
                    HrDepartments.branch_id == payload.branch_id,
                )
            )
        ).scalar_one_or_none()
        if dept is None:
            raise NotFoundError("Department")
        await assert_unit_accepts_people(
            session, branch_id=payload.branch_id, department_id=payload.department_id, team_id=None
        )
    hiring_mgr = (
        await session.execute(
            select(HrEmployees.employee_id).where(
                HrEmployees.employee_id == payload.hiring_manager_employee_id,
                HrEmployees.company_id == company_id,
            )
        )
    ).scalar_one_or_none()
    if hiring_mgr is None:
        raise NotFoundError("Hiring manager")
    if payload.proposed_designation_id is not None:
        await assert_designation_assignable(session, company_id, payload.proposed_designation_id)


async def _validate_requisition_inputs(
    session: AsyncSession, caller: CallerIdentity, payload: RequisitionCreate, ref_code: str
) -> None:
    await load_branch_in_company(session, payload.branch_id, caller.company_id)
    await _validate_requisition_refs(session, caller.company_id, payload)
    dup = (
        await session.execute(
            select(HrRequisitions.requisition_id).where(HrRequisitions.requisition_reference == ref_code)
        )
    ).scalar_one_or_none()
    if dup is not None:
        raise ConflictError("Requisition reference already exists.")
    if payload.position_id is not None:
        pos = (
            await session.execute(
                select(HrPositions).where(
                    HrPositions.position_id == payload.position_id,
                    HrPositions.company_id == caller.company_id,
                )
            )
        ).scalar_one_or_none()
        if pos is None:
            raise NotFoundError("Position")
        assert_position_open_for_requisition(pos.position_status)
        await assert_seat_recruitable(
            session, pos, branch_id=payload.branch_id, department_id=payload.department_id,
            designation_id=payload.proposed_designation_id, headcount=payload.headcount,
        )


async def create_requisition(
    session: AsyncSession, caller: CallerIdentity, payload: RequisitionCreate
) -> HrRequisitions:
    """Create a hiring requisition and seed sequential approval steps."""
    await apply_caller_rls_context(session, caller)
    ref_code = payload.requisition_reference.strip().upper()
    await _validate_requisition_inputs(session, caller, payload, ref_code)

    req = HrRequisitions(
        requisition_reference=ref_code,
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


def apply_requisition_abac_scope(stmt: Any, caller: CallerIdentity) -> Any:
    """Enforce fail-closed branch/department ABAC filtering on requisition-backed reads."""
    roles = set(caller.roles)
    if roles & {"HR_ADMIN", "COO", "CEO", "OVERALL_ADMIN", "FINANCIAL_ADMIN", "CFO"}:
        return stmt
    if "DEPARTMENT_HEAD" in roles or "DEPARTMENT_MANAGER" in roles:
        return stmt.where(
            HrRequisitions.department_id.in_(caller.department_subtree_ids)
            if caller.department_subtree_ids
            else False
        )
    if "BRANCH_MANAGER" in roles or "BRANCH_SUPERVISOR" in roles:
        return stmt.where(
            HrRequisitions.branch_id.in_(caller.assigned_branch_ids)
            if caller.assigned_branch_ids
            else False
        )
    return stmt.where(False)


async def list_requisitions(
    session: AsyncSession, caller: CallerIdentity, *, limit: int = 100, offset: int = 0
) -> list[HrRequisitions]:
    """List requisitions in caller's company and branch ABAC scope with bounded pagination."""
    await apply_caller_rls_context(session, caller)
    stmt = (
        select(HrRequisitions)
        .join(HrBranches, HrBranches.branch_id == HrRequisitions.branch_id)
        .where(HrBranches.company_id == caller.company_id)
        .order_by(HrRequisitions.created_at.desc())
    )
    stmt = apply_requisition_abac_scope(stmt, caller)
    return list((await session.execute(stmt.limit(limit).offset(offset))).scalars().all())


async def _load_and_authorize_req_step(
    session: AsyncSession,
    caller: CallerIdentity,
    req: HrRequisitions,
    step_no: int,
) -> HrApprovals:
    hiring_mgr = (
        await session.execute(
            select(HrEmployees.user_id).where(HrEmployees.employee_id == req.hiring_manager_employee_id)
        )
    ).scalar_one_or_none()
    if req.created_by_user_id == caller.user_id or (hiring_mgr is not None and hiring_mgr == caller.user_id):
        raise ForbiddenError(
            "Segregation of duties: creator or hiring manager cannot approve own requisition.",
            code="SOD_VIOLATION",
        )

    step = (
        await session.execute(
            select(HrApprovals)
            .where(
                HrApprovals.subject_type == "REQUISITION",
                HrApprovals.subject_id == req.requisition_id,
                HrApprovals.step_no == step_no,
            )
            .with_for_update()
        )
    ).scalar_one_or_none()
    if step is None:
        raise NotFoundError("Approval step")
    if step.decision != "PENDING":
        raise ConflictError("Approval step has already been decided.")

    eligible = {step.approver_role_code}
    if step.approver_role_code == "FINANCIAL_ADMIN":
        eligible.add("CFO")
    if not (eligible & set(caller.roles)):
        raise ForbiddenError(f"Step {step_no} requires role {step.approver_role_code}.")
    return step


async def _apply_req_step_outcome(
    session: AsyncSession, req: HrRequisitions, decision: str
) -> None:
    if decision == "REJECTED":
        req.requisition_status = "CANCELLED"
        return
    remaining = (
        await session.execute(
            select(HrApprovals.approval_id)
            .where(
                HrApprovals.subject_type == "REQUISITION",
                HrApprovals.subject_id == req.requisition_id,
                HrApprovals.decision != "APPROVED",
            )
            .limit(1)
        )
    ).scalar_one_or_none()
    if remaining is None:
        req.requisition_status = "OPEN"


async def authorize_requisition_pdp(
    session: AsyncSession, caller: CallerIdentity, requisition_id: UUID
) -> HrRequisitions:
    """Enforce resource-scoped PDP (branch + department subtree) on requisition approval."""
    req = await load_requisition_in_company(session, requisition_id, caller.company_id, for_update=True)
    res = ResourceContext(
        resource_type="REQUISITION",
        company_id=caller.company_id,
        sensitivity_class="INTERNAL",
        resource_id=req.requisition_id,
        branch_id=req.branch_id,
        department_id=req.department_id,
    )
    actions = ("recruitment.manage", "payroll.configure", "employee.view")
    winning_action, result = actions[0], evaluate_policy(caller, res, actions[0], channel="API")
    if result.decision != "ALLOW":
        for cand_action in actions[1:]:
            cand_res = evaluate_policy(caller, res, cand_action, channel="API")
            if cand_res.decision == "ALLOW":
                winning_action, result = cand_action, cand_res
                break
    await record_policy_decision(
        session, caller=caller, resource=res, action=winning_action, channel="API", purpose=None, result=result
    )
    if result.decision != "ALLOW":
        await session.commit()
        raise ForbiddenError(result.detail, code=result.reason_code)
    await apply_caller_rls_context(session, caller)
    return req


# @nist ac-6 "Enforce strict SoD and sequential approval order on hiring requisitions"
async def decide_requisition_step(
    session: AsyncSession,
    caller: CallerIdentity,
    requisition_id: UUID,
    step_no: int,
    payload: ApprovalDecideRequest,
) -> HrRequisitions:
    """Approve or reject one sequential approval step on a pending hiring requisition."""
    req = await load_requisition_in_company(
        session, requisition_id, caller.company_id, for_update=True
    )
    if req.requisition_status != "PENDING_APPROVAL":
        raise ConflictError("Only PENDING_APPROVAL requisitions can be decided.")
    step = await _load_and_authorize_req_step(session, caller, req, step_no)

    prior_pending = (
        await session.execute(
            select(HrApprovals.approval_id)
            .where(
                HrApprovals.subject_type == "REQUISITION",
                HrApprovals.subject_id == requisition_id,
                HrApprovals.step_no < step_no,
                HrApprovals.decision != "APPROVED",
            )
            .limit(1)
        )
    ).scalar_one_or_none()
    if prior_pending is not None:
        raise ConflictError("Previous approval steps must be approved first.")

    step.decision = payload.decision
    step.reason = payload.reason
    step.approver_user_id = caller.user_id
    step.decided_at = datetime.now(UTC)
    await session.flush()
    await _apply_req_step_outcome(session, req, payload.decision)

    await session.commit()
    await session.refresh(req)
    return req
