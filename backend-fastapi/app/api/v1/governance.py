"""Access Governance & Policy Test Harness endpoints (HR-SCR-14, HR-FSD-029/030)."""

from __future__ import annotations

from datetime import datetime, timezone
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity, get_caller_identity
from app.core.errors import ConflictError, ForbiddenError, NotFoundError
from app.db.session import get_db
from app.models.h10_governance import HrAccessRecertifications
from app.models.h2_employees import HrEmployees
from app.models.h4_lifecycle import HrAccessProvisioningRequests
from app.pdp.catalogue import ROLE_POLICIES, SENSITIVITY_CLASSES
from app.pdp.dependencies import require_pdp
from app.pdp.engine import PdpDecisionResult, ResourceContext, evaluate_policy, record_policy_decision
from app.schemas.governance import (
    PolicyTestRequest,
    PolicyTestResponse,
    RecertificationDecisionRequest,
    RecertificationDecisionResponse,
    RolePolicySummaryOut,
    SensitivityClassOut,
)

router = APIRouter(prefix="/governance", tags=["governance"])


@router.get("/sensitivity-classes", response_model=list[SensitivityClassOut])
async def list_sensitivity_classes(
    _pdp: PdpDecisionResult = Depends(
        require_pdp(
            "policy.test.run",
            resource_type="POLICY_TEST_HARNESS",
            sensitivity_class="INTERNAL",
            domain="governance",
        )
    ),
) -> list[SensitivityClassOut]:
    """Return configured sensitivity classes and purpose/MFA requirements."""
    return [
        SensitivityClassOut(
            class_code=rule.class_code,
            requires_purpose=rule.requires_purpose,
            requires_mfa_step_up=rule.requires_mfa_step_up,
        )
        for rule in SENSITIVITY_CLASSES.values()
    ]


@router.get("/roles", response_model=list[RolePolicySummaryOut])
async def list_role_policies(
    _pdp: PdpDecisionResult = Depends(
        require_pdp(
            "policy.test.run",
            resource_type="POLICY_TEST_HARNESS",
            sensitivity_class="INTERNAL",
            domain="governance",
        )
    ),
) -> list[RolePolicySummaryOut]:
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


@router.post("/policy-test", response_model=PolicyTestResponse)
async def run_policy_test(
    payload: PolicyTestRequest,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp(
            "policy.test.run",
            resource_type="POLICY_TEST_HARNESS",
            sensitivity_class="INTERNAL",
            domain="governance",
        )
    ),
) -> PolicyTestResponse:
    """Simulate a (subject, action, resource) decision without mutating business data (HR-FR-046)."""
    simulated_caller = CallerIdentity(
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
    simulated_resource = ResourceContext(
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
    # HR-FR-046: policy harness tests are always flagged channel='TEST' in audit log unless AI simulation requested.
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


@router.post("/recertifications/{recertification_id}/decide", response_model=RecertificationDecisionResponse)
async def decide_recertification(
    recertification_id: UUID,
    payload: RecertificationDecisionRequest,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp(
            "role.mapping.manage",
            resource_type="ACCESS_RECERTIFICATION",
            sensitivity_class="INTERNAL",
            domain="governance",
        )
    ),
) -> RecertificationDecisionResponse:
    """Record KEEP or REVOKE for a quarterly recertification item, enforcing reviewer != subject."""
    rec = (
        await session.execute(
            select(HrAccessRecertifications).where(
                HrAccessRecertifications.recertification_id == recertification_id
            )
        )
    ).scalar_one_or_none()
    if rec is None:
        raise NotFoundError("Recertification item")
    if rec.decision != "PENDING":
        raise ConflictError("Recertification item has already been decided.")

    subject_emp = (
        await session.execute(
            select(HrEmployees).where(HrEmployees.employee_id == rec.subject_employee_id)
        )
    ).scalar_one_or_none()
    if subject_emp is not None and subject_emp.user_id == caller.user_id:
        raise ForbiddenError("Segregation of duties: reviewer cannot certify own access.", code="SOD_VIOLATION")
    if rec.subject_employee_id == caller.employee_id:
        raise ForbiddenError("Segregation of duties: reviewer cannot certify own access.", code="SOD_VIOLATION")

    now = datetime.now(timezone.utc)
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
