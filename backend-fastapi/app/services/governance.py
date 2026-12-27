"""Access Governance, Policy Test Harness & Quarterly Recertification service (Module H10)."""

from __future__ import annotations

from dataclasses import replace
from datetime import UTC, datetime
from uuid import UUID, uuid4

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.errors import ConflictError, ForbiddenError, NotFoundError
from app.core.identity_hydration import load_approved_role_mappings
from app.models.h1_org import HrBranches
from app.models.h2_employees import HrEmployees
from app.models.h4_lifecycle import HrAccessProvisioningRequests
from app.models.h10_governance import (
    HrAccessRecertifications,
    HrAiInteractions,
    HrPolicyDecisions,
    HrRestrictedAccessLog,
)
from app.pdp.catalogue import HIGH_IMPACT_ACTIONS, ROLE_POLICIES, SENSITIVITY_CLASSES
from app.pdp.engine import ResourceContext, evaluate_policy, record_policy_decision
from app.schemas.governance import (
    AiInteractionRecordRequest,
    AiPdpEvaluateOut,
    AiPdpEvaluateRequest,
    PolicyTestRequest,
    PolicyTestResponse,
    RecertificationCreate,
    RecertificationDecisionRequest,
    RecertificationDecisionResponse,
    RolePolicySummaryOut,
    SensitivityClassOut,
)
from app.services.governance_mappings import (
    approve_role_mapping,
    create_role_mapping,
    list_access_roles,
    list_role_mappings,
    reject_role_mapping,
)

__all__ = [
    "approve_role_mapping",
    "create_recertification",
    "create_role_mapping",
    "decide_recertification",
    "evaluate_ai_pdp_for_proxy",
    "list_access_roles",
    "list_policy_decisions",
    "list_recertifications",
    "list_restricted_access_logs",
    "list_role_mappings",
    "list_role_policies",
    "list_sensitivity_classes",
    "record_ai_interaction_for_proxy",
    "reject_role_mapping",
    "run_policy_test",
]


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
    if isinstance(session, AsyncSession):
        overrides, db_denies = await load_approved_role_mappings(session, company_id=payload.company_id, held_roles=simulated_caller.roles)
        matching_ov = tuple(o for o in overrides if o.role_code in simulated_caller.roles)
        if matching_ov:
            merged_denies = tuple(sorted(set(simulated_caller.explicit_denies) | set(db_denies)))
            simulated_caller = replace(
                simulated_caller, role_mapping_overrides=matching_ov, explicit_denies=merged_denies
            )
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
        await session.flush()
        rec.provisioning_request_id = provisioning_id

    await session.commit()
    return RecertificationDecisionResponse(
        recertification_id=rec.recertification_id,
        decision=payload.decision,
        decided_at=now,
        provisioning_request_id=provisioning_id,
    )


async def create_recertification(
    session: AsyncSession, caller: CallerIdentity, payload: RecertificationCreate
) -> HrAccessRecertifications:
    """Create a pending quarterly recertification item enforcing reviewer != subject SoD."""
    emp = (
        await session.execute(
            select(HrEmployees).where(
                HrEmployees.employee_id == payload.subject_employee_id,
                HrEmployees.company_id == caller.company_id,
            )
        )
    ).scalar_one_or_none()
    if emp is None:
        raise NotFoundError("Subject employee")
    if emp.user_id is not None and emp.user_id == payload.reviewer_user_id:
        raise ForbiddenError(
            "Segregation of duties: subject employee cannot be assigned as reviewer.",
            code="SOD_VIOLATION",
        )

    rec = HrAccessRecertifications(
        campaign_code=payload.campaign_code.strip().upper(),
        subject_employee_id=payload.subject_employee_id,
        shared_role_id=payload.shared_role_id,
        reviewer_user_id=payload.reviewer_user_id,
        decision="PENDING",
        created_by_user_id=caller.user_id,
    )
    session.add(rec)
    await session.commit()
    await session.refresh(rec)
    return rec


async def list_recertifications(
    session: AsyncSession,
    *,
    company_id: UUID,
    campaign_code: str | None = None,
    decision: str | None = None,
    limit: int = 100,
    offset: int = 0,
) -> list[HrAccessRecertifications]:
    """List access recertification review items scoped to caller company."""
    stmt = (
        select(HrAccessRecertifications)
        .join(HrEmployees, HrEmployees.employee_id == HrAccessRecertifications.subject_employee_id)
        .where(HrEmployees.company_id == company_id)
        .order_by(HrAccessRecertifications.created_at.desc())
    )
    if campaign_code is not None:
        stmt = stmt.where(HrAccessRecertifications.campaign_code == campaign_code.strip().upper())
    if decision is not None:
        stmt = stmt.where(HrAccessRecertifications.decision == decision.upper())
    return list((await session.execute(stmt.limit(limit).offset(offset))).scalars().all())


async def list_policy_decisions(
    session: AsyncSession,
    caller: CallerIdentity,
    *,
    channel: str | None = None,
    decision: str | None = None,
    limit: int = 100,
    offset: int = 0,
) -> list[HrPolicyDecisions]:
    """List company-scoped policy decision logs ordered newest first."""
    company_user_ids = select(HrEmployees.user_id).where(
        HrEmployees.company_id == caller.company_id, HrEmployees.user_id.is_not(None)
    )
    company_branch_ids = select(HrBranches.branch_id).where(HrBranches.company_id == caller.company_id)
    stmt = (
        select(HrPolicyDecisions)
        .where(
            or_(
                HrPolicyDecisions.subject_user_id.in_(company_user_ids),
                HrPolicyDecisions.resource_branch_id.in_(company_branch_ids),
                HrPolicyDecisions.subject_user_id == caller.user_id,
            )
        )
        .order_by(HrPolicyDecisions.decided_at.desc())
    )
    if channel is not None:
        stmt = stmt.where(HrPolicyDecisions.channel == channel.upper())
    if decision is not None:
        stmt = stmt.where(HrPolicyDecisions.decision == decision.upper())
    return list((await session.execute(stmt.limit(limit).offset(offset))).scalars().all())


async def list_restricted_access_logs(
    session: AsyncSession,
    *,
    company_id: UUID,
    employee_id: UUID | None = None,
    record_type: str | None = None,
    limit: int = 100,
    offset: int = 0,
) -> list[HrRestrictedAccessLog]:
    """List company-scoped restricted record read audit logs ordered newest first."""
    stmt = (
        select(HrRestrictedAccessLog)
        .join(HrEmployees, HrEmployees.employee_id == HrRestrictedAccessLog.employee_id)
        .where(HrEmployees.company_id == company_id)
        .order_by(HrRestrictedAccessLog.accessed_at.desc())
    )
    if employee_id is not None:
        stmt = stmt.where(HrRestrictedAccessLog.employee_id == employee_id)
    if record_type is not None:
        stmt = stmt.where(HrRestrictedAccessLog.record_type == record_type.upper())
    return list((await session.execute(stmt.limit(limit).offset(offset))).scalars().all())


async def evaluate_ai_pdp_for_proxy(
    session: AsyncSession, caller: CallerIdentity, payload: AiPdpEvaluateRequest
) -> AiPdpEvaluateOut:
    """Evaluate AI-channel PDP for DB-less ai_assistant and persist hr_policy_decisions."""
    from app.mcp.guardrails import HIGH_IMPACT_UI_GUIDANCE

    resource = ResourceContext(
        resource_type=payload.resource_type,
        company_id=caller.company_id,
        sensitivity_class=payload.sensitivity_class,
        resource_id=payload.resource_id,
        branch_id=payload.branch_id,
        owner_employee_id=payload.owner_employee_id,
        aggregation_level=payload.aggregation_level,
        domain=payload.domain,
    )
    winning_action = payload.actions[0]
    verdict = evaluate_policy(caller, resource, winning_action, channel="AI", purpose=payload.purpose)
    if verdict.decision != "ALLOW" and not payload.high_impact:
        for candidate in payload.actions[1:]:
            alt = evaluate_policy(caller, resource, candidate, channel="AI", purpose=payload.purpose)
            if alt.decision == "ALLOW":
                winning_action, verdict = candidate, alt
                break

    await record_policy_decision(
        session, caller=caller, resource=resource, action=winning_action, channel="AI", purpose=payload.purpose, result=verdict
    )
    await session.commit()
    allowed = verdict.decision == "ALLOW" and not payload.high_impact and winning_action not in HIGH_IMPACT_ACTIONS
    return AiPdpEvaluateOut(
        decision_id=str(verdict.decision_id),
        decision="ALLOW" if allowed else "DENY",
        reason_code="HIGH_IMPACT_ACTION" if payload.high_impact else verdict.reason_code,
        allowed=allowed,
        message=verdict.detail,
        guidance=HIGH_IMPACT_UI_GUIDANCE.get(winning_action) if not allowed else None,
    )


# @nist ac-6 "Require active authenticated role and caller-owned decision_id on AI proxy logs"
async def _assert_ai_interaction_caller_and_decision(
    session: AsyncSession, caller: CallerIdentity, decision_id: str | None
) -> None:
    if not caller.is_active or not (set(caller.roles) & set(ROLE_POLICIES)):
        raise ForbiddenError(
            "Inactive or unprivileged caller cannot record AI interactions.",
            code="MISSING_PERMISSION",
        )
    if not decision_id or not isinstance(session, AsyncSession):
        return
    try:
        dec_uuid = UUID(str(decision_id))
    except ValueError as exc:
        raise ForbiddenError("Invalid policy decision reference.", code="TENANT_MISMATCH") from exc
    owner = (
        await session.execute(
            select(HrPolicyDecisions.subject_user_id).where(HrPolicyDecisions.decision_id == dec_uuid)
        )
    ).scalar_one_or_none()
    if owner is None or owner != caller.user_id:
        raise ForbiddenError(
            "Cannot reference another caller's or unknown policy decision.",
            code="TENANT_MISMATCH",
        )


async def record_ai_interaction_for_proxy(
    session: AsyncSession, caller: CallerIdentity, payload: AiInteractionRecordRequest
) -> HrAiInteractions:
    """Persist redacted AI interaction and AiInteractionLogged outbox for DB-less ai_assistant."""
    from app.mcp.guardrails import redact_ai_text
    from app.services.outbox import enqueue_outbox_event

    await _assert_ai_interaction_caller_and_decision(session, caller, payload.decision_id)

    decision_list = {"decision_ids": [payload.decision_id]} if payload.decision_id else {"decision_ids": []}
    row = HrAiInteractions(
        user_id=caller.user_id,
        session_ref=payload.session_ref,
        prompt_redacted=redact_ai_text(payload.prompt_summary)[:2000],
        resolved_action=payload.resolved_action,
        resolved_resources=payload.resolved_resources,
        decision=payload.decision,
        reason_code=payload.reason_code,
        decision_ids=decision_list,
        response_summary=redact_ai_text(payload.response_summary)[:1000] if payload.response_summary else None,
    )
    session.add(row)
    await session.flush()
    enqueue_outbox_event(
        session,
        aggregate_type="AI_INTERACTION",
        aggregate_id=row.interaction_id,
        event_type="AiInteractionLogged",
        payload={
            "decision_id": payload.decision_id or str(row.interaction_id),
            "user_id": str(caller.user_id),
            "decision": payload.decision,
            "reason_code": payload.reason_code,
            "resolved_action": payload.resolved_action,
        },
    )
    await session.commit()
    await session.refresh(row)
    return row
