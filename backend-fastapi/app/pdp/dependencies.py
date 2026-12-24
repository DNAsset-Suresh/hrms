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


async def _evaluate_and_enforce(
    *,
    actions: tuple[str, ...],
    caller: CallerIdentity,
    session: AsyncSession,
    resource: ResourceContext,
    purpose: str | None,
) -> PdpDecisionResult:
    """Evaluate one or more candidate actions and enforce the winning ALLOW or final DENY."""
    final_action = actions[0]
    final_result = evaluate_policy(caller, resource, final_action, channel="API", purpose=purpose)

    if final_result.decision != "ALLOW" and len(actions) > 1:
        for candidate_action in actions[1:]:
            candidate_result = evaluate_policy(
                caller, resource, candidate_action, channel="API", purpose=purpose
            )
            if candidate_result.decision == "ALLOW":
                final_action = candidate_action
                final_result = candidate_result
                break

    await record_policy_decision(
        session,
        caller=caller,
        resource=resource,
        action=final_action,
        channel="API",
        purpose=purpose,
        result=final_result,
    )
    await session.commit()

    if final_result.decision != "ALLOW":
        raise ForbiddenError(final_result.detail, code=final_result.reason_code)

    await apply_rls_context(
        session,
        company_id=caller.company_id,
        branch_ids=list(caller.assigned_branch_ids) if caller.assigned_branch_ids else None,
    )
    return final_result


def require_any_pdp(
    actions: tuple[str, ...],
    *,
    resource_type: str,
    sensitivity_class: SensitivityClass = "INTERNAL",
    domain: str = "hr",
    aggregation_level: Literal["individual", "consolidated"] = "individual",
    self_scoped: bool = False,
) -> Callable[..., object]:
    """Build a FastAPI dependency that authorises if any listed action passes the 6-step PDP."""

    async def _dependency(
        caller: CallerIdentity = Depends(get_caller_identity),
        session: AsyncSession = Depends(get_db),
        x_access_purpose: str | None = Header(default=None, alias="X-Access-Purpose"),
    ) -> PdpDecisionResult:
        resource = ResourceContext(
            resource_type=resource_type,
            company_id=caller.company_id,
            sensitivity_class=sensitivity_class,
            owner_employee_id=caller.employee_id if self_scoped else None,
            aggregation_level=aggregation_level,
            domain=domain,
        )
        return await _evaluate_and_enforce(
            actions=actions,
            caller=caller,
            session=session,
            resource=resource,
            purpose=x_access_purpose,
        )

    return _dependency


def require_pdp(
    action: str,
    *,
    resource_type: str,
    sensitivity_class: SensitivityClass = "INTERNAL",
    domain: str = "hr",
    aggregation_level: Literal["individual", "consolidated"] = "individual",
    self_scoped: bool = False,
) -> Callable[..., object]:
    """Build a FastAPI dependency that enforces the 6-step PDP for a single permission."""
    return require_any_pdp(
        (action,),
        resource_type=resource_type,
        sensitivity_class=sensitivity_class,
        domain=domain,
        aggregation_level=aggregation_level,
        self_scoped=self_scoped,
    )
