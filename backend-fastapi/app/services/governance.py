"""Access Governance, Policy Test Harness & Quarterly Recertification service (Module H10)."""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.errors import ConflictError, ForbiddenError, NotFoundError
from app.models.h2_employees import HrEmployees
from app.models.h4_lifecycle import HrAccessProvisioningRequests
from app.models.h10_governance import HrAccessRecertifications
from app.pdp.catalogue import ROLE_POLICIES, SENSITIVITY_CLASSES
from app.pdp.engine import ResourceContext, evaluate_policy, record_policy_decision
from app.schemas.governance import (
    PolicyTestRequest,
    PolicyTestResponse,
    RecertificationDecisionRequest,
    RecertificationDecisionResponse,
    RolePolicySummaryOut,
    SensitivityClassOut,
)


def list_sensitivity_classes() -> list[SensitivityClassOut]:
    """Return configured sensitivity classes and purpose/MFA requirements."""
    return [
        SensitivityClassOut(
            class_code=rule.class_code,
            requires_purpose=rule.requires_purpose,
            requires_mfa_step_up=rule.requires_mfa_step_up,
        )
        for rule in SENSITIVITY_CLASSES.values()
    ]


def list_role_policies() -> list[RolePolicySummaryOut]:
    """Return declarative RBAC + ABAC policies for inspection in HR-SCR-14."""
    return [
        RolePolicySummaryOut(
            role_code=p.role_code,
            scope=p.scope,
            permissions=sorted(p.permissions),
            allowed_classes=sorted(p.allowed_classes),
            denied_classes=sorted(p.denied_classes),
        )
        for p in ROLE_POLICIES.values()
    ]


def _build_simulated_contexts(payload: PolicyTestRequest) -> tuple[CallerIdentity, ResourceContext]:
    sim_caller = CallerIdentity(
        user_id=payload.subject_user_id,
        employee_id=payload.subject_employee_id,
        company_id=payload.company_id,
        roles=tuple(r.upper() for r in payload.roles),
        assigned_branch_ids=tuple(payload.assigned_branch_ids),
        department_subtree_ids=tuple(payload.department_subtree_ids),
        team_ids=tuple(payload.team_ids),
        is_active=payload.is_active,
        mfa_verified=payload.mfa_verified,
        explicit_denies=tuple(payload.explicit_denies),
    )
    sim_resource = ResourceContext(
        resource_type=payload.resource_type,
        company_id=payload.company_id,
        sensitivity_class=payload.sensitivity_class,
        resource_id=payload.resource_id,
        branch_id=payload.resource_branch_id,
        department_id=payload.resource_department_id,
        team_id=payload.resource_team_id,
        owner_employee_id=payload.owner_employee_id,
        aggregation_level=payload.aggregation_level,
        group_size=payload.group_size,
        domain=payload.domain,
    )
    return sim_caller, sim_resource


# @nist au-2 "Record simulated policy harness evaluations under TEST or AI channel"
async def run_policy_test(
    session: AsyncSession, caller: CallerIdentity, payload: PolicyTestRequest
) -> PolicyTestResponse:
    """Simulate a (subject, action, resource) decision without mutating business data (HR-FR-046)."""
    simulated_caller, simulated_resource = _build_simulated_contexts(payload)
    audit_channel = payload.channel if payload.channel in {"TEST", "AI"} else "TEST"
    result = evaluate_policy(
        simulated_caller,
        simulated_resource,
        payload.action,
        channel=audit_channel,
        purpose=payload.purpose,
    )
    await record_policy_decision(
        session,
        caller=simulated_caller,
        resource=simulated_resource,
        action=payload.action,
        channel=audit_channel,
        purpose=payload.purpose or f"Policy test run by {caller.user_id}",
        result=result,
    )
    await session.commit()
    return PolicyTestResponse(
        decision_id=result.decision_id,
        decision=result.decision,
        reason_code=result.reason_code,
        detail=result.detail,
        matched_roles=list(result.matched_roles),
        decided_at=result.decided_at,
    )


async def _load_pending_recert_in_company(
    session: AsyncSession, caller: CallerIdentity, recertification_id: UUID
) -> HrAccessRecertifications:
    rec = (
        await session.execute(
            select(HrAccessRecertifications)
            .join(HrEmployees, HrEmployees.employee_id == HrAccessRecertifications.subject_employee_id)
            .where(
                HrAccessRecertifications.recertification_id == recertification_id,
                HrEmployees.company_id == caller.company_id,
            )
            .with_for_update()
        )
    ).scalar_one_or_none()
    if rec is None:
        raise NotFoundError("Recertification item")
    if rec.decision != "PENDING":
        raise ConflictError("Recertification item has already been decided.")

    subject_user_id = (
        await session.execute(
            select(HrEmployees.user_id).where(HrEmployees.employee_id == rec.subject_employee_id)
        )
    ).scalar_one_or_none()
    if (subject_user_id is not None and subject_user_id == caller.user_id) or (
        rec.subject_employee_id == caller.employee_id
    ):
        raise ForbiddenError("Segregation of duties: reviewer cannot certify own access.", code="SOD_VIOLATION")
    return rec


# @nist ac-6 "Enforce strict SoD and company scoping on quarterly access recertifications"
async def decide_recertification(
    session: AsyncSession,
    caller: CallerIdentity,
    recertification_id: UUID,
    payload: RecertificationDecisionRequest,
) -> RecertificationDecisionResponse:
    """Record KEEP or REVOKE for a quarterly recertification item in caller's company."""
    rec = await _load_pending_recert_in_company(session, caller, recertification_id)
    now = datetime.now(UTC)
    rec.decision = payload.decision
    rec.decided_at = now
    rec.reviewer_user_id = caller.user_id

    provisioning_id: UUID | None = None
    if payload.decision == "REVOKE":
        provisioning_id = uuid4()
        session.add(
            HrAccessProvisioningRequests(
                provisioning_request_id=provisioning_id,
                employee_id=rec.subject_employee_id,
                request_type="MOVER",
                roles_to_remove={"shared_role_ids": [str(rec.shared_role_id)]},
                request_status="QUEUED",
                requested_at=now,
                created_by_user_id=caller.user_id,
            )
        )
        rec.provisioning_request_id = provisioning_id

    await session.commit()
    return RecertificationDecisionResponse(
        recertification_id=rec.recertification_id,
        decision=payload.decision,
        decided_at=now,
        provisioning_request_id=provisioning_id,
    )
