"""Access Governance & Policy Test Harness endpoints (HR-SCR-14, HR-FSD-029/030)."""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.connectors.registry import ConnectorBundle, get_connectors
from app.core.auth import CallerIdentity, get_caller_identity
from app.db.session import get_db
from app.pdp.dependencies import require_any_pdp, require_pdp
from app.pdp.engine import PdpChannel, PdpDecisionResult, PdpVerdict
from app.schemas.ai_assistant import AiInteractionOut
from app.schemas.governance import (
    AccessRoleOut,
    AiInteractionRecordRequest,
    AiPdpEvaluateOut,
    AiPdpEvaluateRequest,
    PolicyDecisionOut,
    PolicyTestRequest,
    PolicyTestResponse,
    RecertificationCreate,
    RecertificationDecisionRequest,
    RecertificationDecisionResponse,
    RecertificationFilterDecision,
    RecertificationOut,
    RestrictedAccessLogOut,
    RoleMappingCreate,
    RoleMappingOut,
    RolePolicySummaryOut,
    SensitivityClassOut,
)
from app.services import ai_assistant as ai_service
from app.services import governance as governance_service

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
    return governance_service.list_sensitivity_classes()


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
    return governance_service.list_role_policies()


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
    return await governance_service.run_policy_test(session, caller, payload)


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
    return await governance_service.decide_recertification(
        session, caller, recertification_id, payload
    )


@router.post("/role-mappings", response_model=RoleMappingOut, status_code=status.HTTP_201_CREATED)
async def create_role_mapping_route(
    payload: RoleMappingCreate,
    response: Response,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    connectors: ConnectorBundle = Depends(get_connectors),
    _pdp: PdpDecisionResult = Depends(
        require_pdp(
            "role.mapping.manage",
            resource_type="ROLE_MAPPING",
            sensitivity_class="INTERNAL",
            domain="governance",
        )
    ),
) -> RoleMappingOut:
    """Propose a designation-to-role mapping; a second person has to approve it."""
    created = await governance_service.create_role_mapping(session, caller, payload, connectors.shared_core)
    response.headers["Location"] = f"/api/v1/governance/role-mappings/{created.role_mapping_id}"
    return created


@router.post("/role-mappings/{role_mapping_id}/approve", response_model=RoleMappingOut)
async def approve_role_mapping_route(
    role_mapping_id: UUID,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp(
            "role.mapping.manage",
            resource_type="ROLE_MAPPING",
            sensitivity_class="INTERNAL",
            domain="governance",
        )
    ),
) -> RoleMappingOut:
    """Approve a pending role mapping revision (enforcing approver != creator SoD)."""
    return await governance_service.approve_role_mapping(session, caller, role_mapping_id)


@router.post("/role-mappings/{role_mapping_id}/reject", response_model=RoleMappingOut)
async def reject_role_mapping_route(
    role_mapping_id: UUID,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp(
            "role.mapping.manage",
            resource_type="ROLE_MAPPING",
            sensitivity_class="INTERNAL",
            domain="governance",
        )
    ),
) -> RoleMappingOut:
    """Turn down or withdraw a pending role mapping."""
    return await governance_service.reject_role_mapping(session, caller, role_mapping_id)


@router.get("/access-roles", response_model=list[AccessRoleOut])
async def list_access_roles_route(
    connectors: ConnectorBundle = Depends(get_connectors),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("role.mapping.manage", "policy.test.run", "security.audit.view"),
            resource_type="ROLE_MAPPING",
            sensitivity_class="INTERNAL",
            domain="governance",
        )
    ),
) -> list[AccessRoleOut]:
    """List the access roles a mapping can point to."""
    return await governance_service.list_access_roles(connectors.shared_core)


@router.get("/role-mappings", response_model=list[RoleMappingOut])
async def list_role_mappings_route(
    designation_id: UUID | None = None,
    active_only: bool = False,
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("role.mapping.manage", "policy.test.run", "security.audit.view"),
            resource_type="ROLE_MAPPING",
            sensitivity_class="INTERNAL",
            domain="governance",
        )
    ),
) -> list[RoleMappingOut]:
    """List designation-to-role mappings in caller company scope."""
    return await governance_service.list_role_mappings(
        session,
        company_id=caller.company_id,
        designation_id=designation_id,
        active_only=active_only,
        limit=limit,
        offset=offset,
    )


@router.post("/recertifications", response_model=RecertificationOut, status_code=status.HTTP_201_CREATED)
async def create_recertification_route(
    payload: RecertificationCreate,
    response: Response,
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
) -> RecertificationOut:
    """Create a quarterly privileged access recertification review item (HR-FR-045)."""
    created = await governance_service.create_recertification(session, caller, payload)
    response.headers["Location"] = f"/api/v1/governance/recertifications/{created.recertification_id}"
    return created  # type: ignore[return-value]


@router.get("/recertifications", response_model=list[RecertificationOut])
async def list_recertifications_route(
    campaign_code: str | None = None,
    decision: RecertificationFilterDecision | None = None,
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("role.mapping.manage", "policy.test.run", "security.audit.view"),
            resource_type="ACCESS_RECERTIFICATION",
            sensitivity_class="INTERNAL",
            domain="governance",
        )
    ),
) -> list[RecertificationOut]:
    """List quarterly access recertification items scoped to caller company."""
    return await governance_service.list_recertifications(
        session,
        company_id=caller.company_id,
        campaign_code=campaign_code,
        decision=decision,
        limit=limit,
        offset=offset,
    )  # type: ignore[return-value]


@router.get("/policy-decisions", response_model=list[PolicyDecisionOut])
async def list_policy_decisions_route(
    channel: PdpChannel | None = None,
    decision: PdpVerdict | None = None,
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("policy.test.run", "security.audit.view", "role.mapping.manage"),
            resource_type="POLICY_DECISION_LOG",
            sensitivity_class="INTERNAL",
            domain="governance",
        )
    ),
) -> list[PolicyDecisionOut]:
    """List recent PDP decisions scoped to caller company users and branches."""
    return await governance_service.list_policy_decisions(
        session,
        caller,
        channel=channel,
        decision=decision,
        limit=limit,
        offset=offset,
    )  # type: ignore[return-value]


@router.get("/restricted-access-logs", response_model=list[RestrictedAccessLogOut])
async def list_restricted_access_logs_route(
    employee_id: UUID | None = None,
    record_type: str | None = None,
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("security.audit.view", "policy.test.run", "role.mapping.manage"),
            resource_type="RESTRICTED_ACCESS_LOG",
            sensitivity_class="INTERNAL",
            domain="governance",
        )
    ),
) -> list[RestrictedAccessLogOut]:
    """List immutable restricted-record access logs in caller company scope."""
    return await governance_service.list_restricted_access_logs(
        session,
        company_id=caller.company_id,
        employee_id=employee_id,
        record_type=record_type,
        limit=limit,
        offset=offset,
    )  # type: ignore[return-value]


@router.post("/ai-pdp", response_model=AiPdpEvaluateOut)
async def evaluate_ai_pdp_route(
    payload: AiPdpEvaluateRequest,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
) -> AiPdpEvaluateOut:
    """Evaluate channel='AI' PDP and write immutable policy audit for DB-less ai_assistant."""
    return await governance_service.evaluate_ai_pdp_for_proxy(session, caller, payload)


@router.post("/ai-interactions", response_model=AiInteractionOut, status_code=status.HTTP_201_CREATED)
async def record_ai_interaction_route(
    payload: AiInteractionRecordRequest,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
) -> AiInteractionOut:
    """Persist redacted AI interaction and outbox event submitted by DB-less ai_assistant."""
    return await governance_service.record_ai_interaction_for_proxy(session, caller, payload)  # type: ignore[return-value]


@router.get("/ai-interactions", response_model=list[AiInteractionOut])
async def list_governance_ai_interactions_route(
    limit: int = Query(default=50, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("self.view", "security.audit.view", "policy.test.run"),
            resource_type="AI_INTERACTION",
            sensitivity_class="INTERNAL",
            self_scoped=True,
            domain="technology",
        )
    ),
) -> list[AiInteractionOut]:
    """List redacted AI interaction logs via hrms-api for DB-less ai_assistant proxy."""
    return await ai_service.list_ai_interactions(  # type: ignore[return-value]
        session, caller, limit=limit, offset=offset
    )
