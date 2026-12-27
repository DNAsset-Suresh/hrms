"""Central 6-step RBAC + ABAC Policy Decision Point (HRMS FSD §4.2)."""

from __future__ import annotations

# @nist ac-3 "Centralized RBAC + ABAC access enforcement (default deny)"
# @nist ac-6 "Least privilege sensitivity class & self/branch scope checks"
# @nist au-2 "Immutable policy decision and restricted access audit logging"
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from typing import Literal, cast
from uuid import UUID, uuid4

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity, RoleMappingOverride
from app.core.logging import get_correlation_id, get_logger, redact_text
from app.models.h10_governance import HrPolicyDecisions, HrRestrictedAccessLog
from app.pdp.catalogue import (
    HIGH_IMPACT_ACTIONS,
    MFA_REQUIRED_ACTIONS,
    PURPOSE_REQUIRED_ACTIONS,
    ROLE_POLICIES,
    SENSITIVITY_CLASSES,
    RolePolicy,
    ScopeType,
    SensitivityClass,
)

logger = get_logger(__name__)

PdpChannel = Literal["UI", "API", "AI", "TEST"]
PdpVerdict = Literal["ALLOW", "DENY"]
PdpReasonCode = Literal[
    "ALLOWED",
    "MISSING_PERMISSION",
    "OUT_OF_SCOPE",
    "RESTRICTED_CLASS",
    "EXPLICIT_DENY",
    "HIGH_IMPACT_ACTION",
]

CONSOLIDATED_MIN_GROUP_SIZE = 5


@dataclass(frozen=True)
class ResourceContext:
    """Immutable attributes of the target resource evaluated by the PDP."""

    resource_type: str
    company_id: UUID
    sensitivity_class: SensitivityClass = "INTERNAL"
    resource_id: UUID | None = None
    branch_id: UUID | None = None
    department_id: UUID | None = None
    team_id: UUID | None = None
    owner_employee_id: UUID | None = None
    aggregation_level: Literal["individual", "consolidated"] = "individual"
    group_size: int | None = None
    domain: str = "hr"


@dataclass(frozen=True)
class PdpDecisionResult:
    """Immutable outcome produced by evaluate_policy."""

    decision_id: UUID
    decision: PdpVerdict
    reason_code: PdpReasonCode
    detail: str
    decided_at: datetime
    matched_roles: tuple[str, ...] = ()


def _deny(reason_code: PdpReasonCode, detail: str) -> PdpDecisionResult:
    return PdpDecisionResult(
        decision_id=uuid4(),
        decision="DENY",
        reason_code=reason_code,
        detail=detail,
        decided_at=datetime.now(UTC),
    )


_VALID_SCOPES: frozenset[str] = frozenset({
    "COMPANY",
    "BRANCH",
    "DEPARTMENT_SUBTREE",
    "TEAM",
    "CONSOLIDATED",
    "TECHNOLOGY",
    "SELF",
    "CONFIG_ONLY",
})
_OVERALL_ADMIN_ALLOWED: frozenset[SensitivityClass] = frozenset({"PUBLIC_DIRECTORY", "INTERNAL"})
_OVERALL_ADMIN_DENIED: frozenset[SensitivityClass] = frozenset({
    "CONFIDENTIAL",
    "RESTRICTED_PAYROLL",
    "RESTRICTED_MEDICAL",
    "RESTRICTED_LEGAL",
})


def resolve_effective_role_policy(base: RolePolicy, overrides: dict[str, RoleMappingOverride]) -> RolePolicy:
    """Resolve effective RBAC+ABAC RolePolicy after applying DB mapping overrides & OVERALL_ADMIN ceiling."""
    ov = overrides.get(base.role_code)
    policy = base
    if ov is not None:
        scope = cast(ScopeType, ov.scope_code) if ov.scope_code in _VALID_SCOPES else base.scope
        allowed = frozenset(cast(SensitivityClass, c) for c in ov.allowed_classes if c in SENSITIVITY_CLASSES)
        denied = base.denied_classes | frozenset(
            cast(SensitivityClass, c) for c in ov.denied_classes if c in SENSITIVITY_CLASSES
        )
        policy = replace(
            base,
            scope=scope,
            # A mapping can take data classes away from a role, never add one (ADR-0027).
            allowed_classes=(base.allowed_classes & allowed if ov.allowed_classes else base.allowed_classes) - denied,
            denied_classes=denied,
        )
    if base.role_code == "OVERALL_ADMIN":
        return replace(
            policy,
            allowed_classes=policy.allowed_classes & _OVERALL_ADMIN_ALLOWED,
            denied_classes=policy.denied_classes | _OVERALL_ADMIN_DENIED,
        )
    return policy


def _matches_abac_scope(
    policy: RolePolicy,
    caller: CallerIdentity,
    resource: ResourceContext,
    action: str = "",
) -> bool:
    if resource.company_id != caller.company_id:
        return False

    if (
        (action.endswith(".self") or action == "self.update")
        and caller.employee_id is not None
        and resource.owner_employee_id == caller.employee_id
    ):
        return True

    scope = policy.scope
    if scope == "COMPANY":
        return True
    if scope == "BRANCH":
        if resource.branch_id is None and resource.sensitivity_class == "PUBLIC_DIRECTORY":
            return len(caller.assigned_branch_ids) > 0
        return resource.branch_id is not None and resource.branch_id in caller.assigned_branch_ids
    if scope == "DEPARTMENT_SUBTREE":
        if resource.department_id is None and resource.domain == "governance":
            return len(caller.department_subtree_ids) > 0
        return resource.department_id is not None and resource.department_id in caller.department_subtree_ids
    if scope == "TEAM":
        return resource.team_id is not None and resource.team_id in caller.team_ids
    if scope == "CONSOLIDATED":
        if resource.aggregation_level != "consolidated":
            return False
        return resource.group_size is None or resource.group_size >= CONSOLIDATED_MIN_GROUP_SIZE
    if scope == "TECHNOLOGY":
        return (
            resource.domain == "technology"
            or resource.sensitivity_class == "PUBLIC_DIRECTORY"
            or (
                resource.domain == "governance"
                and (resource.resource_type == "POLICY_TEST_HARNESS" or action == "security.audit.view")
            )
        )
    if scope == "SELF":
        return caller.employee_id is not None and resource.owner_employee_id == caller.employee_id
    if scope == "CONFIG_ONLY":
        return resource.domain in {"config", "governance"}
    return False


def _check_role_sensitivity_deny(
    active_policies: list[RolePolicy],
    resource: ResourceContext,
    action: str,
) -> PdpDecisionResult | None:
    if not any(resource.sensitivity_class in p.denied_classes for p in active_policies):
        return None
    non_self_policies = [p for p in active_policies if p.scope != "SELF"]
    self_granting = [p for p in active_policies if p.scope == "SELF" and action in p.permissions]
    if not self_granting and any(resource.sensitivity_class in p.denied_classes for p in non_self_policies):
        return _deny(
            "EXPLICIT_DENY",
            f"Sensitivity class {resource.sensitivity_class} is explicitly denied for caller role.",
        )
    return None


def _check_step6_purpose_and_mfa(
    class_allowed: list[RolePolicy],
    caller: CallerIdentity,
    resource: ResourceContext,
    action: str,
    purpose: str | None,
) -> PdpDecisionResult | None:
    sens_rule = SENSITIVITY_CLASSES[resource.sensitivity_class]
    needs_purpose = sens_rule.requires_purpose or action in PURPOSE_REQUIRED_ACTIONS
    needs_mfa = sens_rule.requires_mfa_step_up or action in MFA_REQUIRED_ACTIONS
    is_self_view_only = all(p.scope == "SELF" for p in class_allowed)

    if needs_purpose and not is_self_view_only and not (purpose and purpose.strip()):
        return _deny("RESTRICTED_CLASS", "A stated business purpose is required for restricted access.")
    if needs_mfa and not is_self_view_only and not caller.mfa_verified:
        return _deny("RESTRICTED_CLASS", "Step-up MFA verification is required for restricted access.")
    return None


def _evaluate_policy_steps(
    caller: CallerIdentity,
    resource: ResourceContext,
    action: str,
    channel: PdpChannel,
    purpose: str | None,
) -> PdpDecisionResult:
    if not caller.is_active:
        return _deny("MISSING_PERMISSION", "Account is inactive or separated.")
    if action in caller.explicit_denies or f"class:{resource.sensitivity_class}" in caller.explicit_denies:
        return _deny("EXPLICIT_DENY", "Access blocked by explicit user override.")

    overrides_map = {ov.role_code: ov for ov in caller.role_mapping_overrides}
    active_policies = [
        resolve_effective_role_policy(ROLE_POLICIES[r], overrides_map) for r in caller.roles if r in ROLE_POLICIES
    ]
    if role_deny := _check_role_sensitivity_deny(active_policies, resource, action):
        return role_deny
    if channel == "AI" and action in HIGH_IMPACT_ACTIONS:
        return _deny(
            "HIGH_IMPACT_ACTION",
            f"Action '{action}' is blocked via AI/MCP; complete it in the authorised HRMS UI.",
        )

    permitting = [p for p in active_policies if action in p.permissions]
    if not permitting:
        return _deny("MISSING_PERMISSION", f"No assigned role grants permission '{action}'.")

    in_scope = [p for p in permitting if _matches_abac_scope(p, caller, resource, action)]
    if not in_scope:
        return _deny("OUT_OF_SCOPE", f"Resource is outside caller ABAC scope for '{action}'.")

    class_allowed = [p for p in in_scope if resource.sensitivity_class in p.allowed_classes]
    if not class_allowed:
        return _deny(
            "RESTRICTED_CLASS",
            f"Role is not permitted to access sensitivity class '{resource.sensitivity_class}'.",
        )

    if step6_deny := _check_step6_purpose_and_mfa(class_allowed, caller, resource, action, purpose):
        return step6_deny

    return PdpDecisionResult(
        decision_id=uuid4(),
        decision="ALLOW",
        reason_code="ALLOWED",
        detail="Authorised by RBAC + ABAC policy.",
        decided_at=datetime.now(UTC),
        matched_roles=tuple(p.role_code for p in class_allowed),
    )


def evaluate_policy(
    caller: CallerIdentity,
    resource: ResourceContext,
    action: str,
    *,
    channel: PdpChannel = "API",
    purpose: str | None = None,
) -> PdpDecisionResult:
    """Evaluate the 6-step RBAC + ABAC PDP order; any failure returns DENY."""
    try:
        return _evaluate_policy_steps(caller, resource, action, channel, purpose)
    except Exception:
        logger.exception("PDP evaluation error; defaulting to DENY.")
        return _deny("MISSING_PERMISSION", "Policy decision engine unavailable; default deny applied.")


async def record_policy_decision(
    session: AsyncSession,
    *,
    caller: CallerIdentity,
    resource: ResourceContext,
    action: str,
    channel: PdpChannel,
    purpose: str | None,
    result: PdpDecisionResult,
) -> None:
    """Persist decision to partitioned hr_policy_decisions and hr_restricted_access_log."""
    safe_purpose = redact_text(purpose.strip()) if purpose else None
    decision_row = HrPolicyDecisions(
        decision_id=result.decision_id,
        subject_user_id=caller.user_id,
        action=action,
        resource_type=resource.resource_type,
        resource_id=resource.resource_id,
        resource_branch_id=resource.branch_id,
        sensitivity_class=resource.sensitivity_class,
        channel=channel,
        decision=result.decision,
        reason_code=result.reason_code,
        purpose=safe_purpose,
        decided_at=result.decided_at,
        correlation_id=get_correlation_id(),
    )
    session.add(decision_row)

    if (
        result.decision == "ALLOW"
        and channel != "TEST"
        and (resource.sensitivity_class.startswith("RESTRICTED_") or action == "hr.statutory.unmask")
        and resource.owner_employee_id is not None
        and resource.resource_id is not None
    ):
        restricted_row = HrRestrictedAccessLog(
            decision_id=result.decision_id,
            user_id=caller.user_id,
            employee_id=resource.owner_employee_id,
            record_type=resource.resource_type,
            record_id=resource.resource_id,
            purpose=safe_purpose or "Self-service access",
            accessed_at=result.decided_at,
        )
        session.add(restricted_row)
