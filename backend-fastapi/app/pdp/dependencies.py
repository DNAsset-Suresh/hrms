"""FastAPI PDP dependencies binding evaluation, audit logging, and PostgreSQL RLS."""

from __future__ import annotations

from collections.abc import Callable
from typing import Literal

from fastapi import Depends, Header
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity, get_caller_identity
from app.core.errors import ForbiddenError
from app.db.session import apply_rls_context, get_db
from app.pdp.catalogue import SensitivityClass
from app.pdp.engine import PdpDecisionResult, ResourceContext, evaluate_policy, record_policy_decision


def require_pdp(
    action: str,
    *,
    resource_type: str,
    sensitivity_class: SensitivityClass = "INTERNAL",
    domain: str = "hr",
    aggregation_level: Literal["individual", "consolidated"] = "individual",
) -> Callable[..., object]:
    """Build a FastAPI dependency that enforces the 6-step PDP and binds RLS GUCs."""

    async def _dependency(
        caller: CallerIdentity = Depends(get_caller_identity),
        session: AsyncSession = Depends(get_db),
        x_access_purpose: str | None = Header(default=None, alias="X-Access-Purpose"),
    ) -> PdpDecisionResult:
        resource = ResourceContext(
            resource_type=resource_type,
            company_id=caller.company_id,
            sensitivity_class=sensitivity_class,
            aggregation_level=aggregation_level,
            domain=domain,
        )
        result = evaluate_policy(caller, resource, action, channel="API", purpose=x_access_purpose)
        await record_policy_decision(
            session,
            caller=caller,
            resource=resource,
            action=action,
            channel="API",
            purpose=x_access_purpose,
            result=result,
        )
        await session.commit()

        if result.decision != "ALLOW":
            raise ForbiddenError(result.detail, code=result.reason_code)

        await apply_rls_context(
            session,
            company_id=caller.company_id,
            branch_ids=list(caller.assigned_branch_ids) if caller.assigned_branch_ids else None,
        )
        return result

    return _dependency
