"""FastAPI PDP dependencies binding evaluation, audit logging, and PostgreSQL RLS."""

from __future__ import annotations

from collections.abc import Callable
from typing import Literal

from fastapi import Depends, Header
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity, get_caller_identity
from app.core.errors import ForbiddenError
from app.db.session import get_db
from app.pdp.catalogue import ROLE_POLICIES, SensitivityClass
from app.pdp.engine import PdpDecisionResult, ResourceContext, evaluate_policy, record_policy_decision
from app.pdp.rls import apply_caller_rls_context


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

    try:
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
    except IntegrityError:
        await session.rollback()
        if final_result.decision != "ALLOW":
            raise ForbiddenError(final_result.detail, code=final_result.reason_code) from None
        raise

    if final_result.decision != "ALLOW":
        raise ForbiddenError(final_result.detail, code=final_result.reason_code)

    await apply_caller_rls_context(session, caller)
    return final_result


def require_any_pdp(
    actions: tuple[str, ...],
    *,
    resource_type: str,
    sensitivity_class: SensitivityClass = "INTERNAL",
    domain: str = "hr",
    aggregation_level: Literal["individual", "consolidated"] = "individual",
    self_scoped: bool = False,
    scope_from_caller: bool = False,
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
            branch_id=caller.assigned_branch_ids[0] if (scope_from_caller and caller.assigned_branch_ids) else None,
            department_id=caller.department_subtree_ids[0] if (scope_from_caller and caller.department_subtree_ids) else None,
            team_id=caller.team_ids[0] if (scope_from_caller and caller.team_ids) else None,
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


def has_any_role_permission(caller: CallerIdentity, actions: tuple[str, ...]) -> bool:
    """Return True when active caller holds at least one listed role permission."""
    if not caller.is_active:
        return False
    needed = set(actions)
    return any(
        bool(policy.permissions & needed)
        for role_code in caller.roles
        if (policy := ROLE_POLICIES.get(role_code.upper())) is not None
    )


def assert_any_role_permission(
    caller: CallerIdentity, actions: tuple[str, ...], message: str = "Caller lacks required permission."
) -> None:
    """Raise ForbiddenError (MISSING_PERMISSION) before DB lookup if caller has none of actions."""
    if not has_any_role_permission(caller, actions):
        raise ForbiddenError(message, code="MISSING_PERMISSION")
