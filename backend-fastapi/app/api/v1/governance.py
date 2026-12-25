"""Access Governance & Policy Test Harness endpoints (HR-SCR-14, HR-FSD-029/030)."""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity, get_caller_identity
from app.db.session import get_db
from app.pdp.dependencies import require_pdp
from app.pdp.engine import PdpDecisionResult
from app.schemas.governance import (
    PolicyTestRequest,
    PolicyTestResponse,
    RecertificationDecisionRequest,
    RecertificationDecisionResponse,
    RolePolicySummaryOut,
    SensitivityClassOut,
)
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
