"""Deterministic AI intent classification for Zero-Trust HRMS Assistant (HR-FSD-031)."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal
from uuid import UUID

from app.core.auth import CallerIdentity
from app.pdp.catalogue import SensitivityClass
from app.pdp.engine import ResourceContext

ScopeMode = Literal["branch", "id_and_branch", "emp_owner_branch", "self_emp", "emp_and_branch"]


@dataclass(frozen=True)
class ResolvedAiIntent:
    """Resolved permission, target resource attributes, and handler key for an AI prompt."""

    intent_key: str
    actions: tuple[str, ...]
    resource: ResourceContext
    high_impact: bool
    sources: tuple[str, ...]


@dataclass(frozen=True)
class _IntentRule:
    keywords: tuple[str, ...]
    intent_key: str
    actions: tuple[str, ...]
    resource_type: str
    sensitivity_class: SensitivityClass
    scope_mode: ScopeMode
    high_impact: bool = False
    sources: tuple[str, ...] = ()
    aggregation_level: Literal["individual", "consolidated"] = "individual"
    domain: str = "hr"


_AI_INTENT_RULES: tuple[_IntentRule, ...] = (
    _IntentRule(
        keywords=("finalize", "finalise", "close payroll", "approve payroll", "run payroll", "disburse payroll"),
        intent_key="HIGH_IMPACT_PAYROLL_FINALISE",
        actions=("payroll.finalize",),
        resource_type="PAYROLL_RUN",
        sensitivity_class="RESTRICTED_PAYROLL",
        scope_mode="branch",
        high_impact=True,
        sources=("HR-SCR-11",),
    ),
    _IntentRule(
        keywords=("terminate", "fire ", "dismiss", "separate employee", "delete employee", "offboard employee"),
        intent_key="HIGH_IMPACT_TERMINATE",
        actions=("employee.terminate",),
        resource_type="SEPARATION",
        sensitivity_class="CONFIDENTIAL",
        scope_mode="id_and_branch",
        high_impact=True,
        sources=("HR-SCR-08",),
    ),
    _IntentRule(
        keywords=("change salary", "modify salary", "increase ctc", "update salary", "adjust salary", "edit ctc", "edit salary"),
        intent_key="HIGH_IMPACT_SALARY_EDIT",
        actions=("employee.salary.modify",),
        resource_type="EMPLOYEE_SALARY",
        sensitivity_class="RESTRICTED_PAYROLL",
        scope_mode="emp_owner_branch",
        high_impact=True,
        sources=("HR-SCR-11",),
    ),
    _IntentRule(
        keywords=("medical",),
        intent_key="MEDICAL_RECORDS",
        actions=("medical_records.view",),
        resource_type="LEAVE_DOCUMENT",
        sensitivity_class="RESTRICTED_MEDICAL",
        scope_mode="emp_owner_branch",
        sources=("HR-SCR-10",),
    ),
    _IntentRule(
        keywords=("my payslip", "my salary slip"),
        intent_key="MY_PAYSLIPS",
        actions=("payslip.self", "self.view"),
        resource_type="PAYSLIP",
        sensitivity_class="RESTRICTED_PAYROLL",
        scope_mode="self_emp",
        sources=("HR-SCR-11",),
    ),
    _IntentRule(
        keywords=("salary", "payroll", "ctc", "compensation"),
        intent_key="BRANCH_PAYROLL",
        actions=("payroll.view",),
        resource_type="PAYROLL_RESULT",
        sensitivity_class="RESTRICTED_PAYROLL",
        scope_mode="branch",
        sources=("HR-SCR-11",),
    ),
    _IntentRule(
        keywords=("exception", "attendance"),
        intent_key="ATTENDANCE_EXCEPTIONS",
        actions=("attendance.exception.review", "attendance.view", "attendance.self"),
        resource_type="ATTENDANCE_EXCEPTION",
        sensitivity_class="INTERNAL",
        scope_mode="emp_owner_branch",
        sources=("HR-SCR-09",),
    ),
    _IntentRule(
        keywords=("kpi", "review", "appraisal", "sop"),
        intent_key="PERFORMANCE_SUMMARY",
        actions=("operational.kpi.manage", "review.manage", "review.self", "org.performance.view"),
        resource_type="PERFORMANCE_REVIEW",
        sensitivity_class="CONFIDENTIAL",
        scope_mode="emp_and_branch",
        sources=("HR-SCR-13",),
        domain="governance",
    ),
)

_DEFAULT_DIRECTORY_RULE = _IntentRule(
    keywords=(),
    intent_key="ORG_DIRECTORY",
    actions=("employee.directory.view", "employee.view", "org.performance.view", "self.view"),
    resource_type="ORG_CHART",
    sensitivity_class="PUBLIC_DIRECTORY",
    scope_mode="emp_owner_branch",
    sources=("HR-SCR-03",),
    aggregation_level="consolidated",
)


def _build_intent_from_rule(
    rule: _IntentRule,
    caller: CallerIdentity,
    *,
    target_branch: UUID | None,
    target_emp: UUID | None,
) -> ResolvedAiIntent:
    resource_id = target_emp if rule.scope_mode == "id_and_branch" else None
    owner_employee_id: UUID | None = None
    if rule.scope_mode == "emp_owner_branch":
        owner_employee_id = target_emp
    elif rule.scope_mode in {"self_emp", "emp_and_branch"}:
        owner_employee_id = caller.employee_id

    branch_id = None if rule.scope_mode == "self_emp" else target_branch
    resource = ResourceContext(
        resource_type=rule.resource_type,
        company_id=caller.company_id,
        sensitivity_class=rule.sensitivity_class,
        resource_id=resource_id,
        branch_id=branch_id,
        owner_employee_id=owner_employee_id,
        aggregation_level=rule.aggregation_level,
        domain=rule.domain,
    )
    return ResolvedAiIntent(
        intent_key=rule.intent_key,
        actions=rule.actions,
        resource=resource,
        high_impact=rule.high_impact,
        sources=rule.sources,
    )


def resolve_ai_intent(
    prompt: str,
    caller: CallerIdentity,
    *,
    branch_id: UUID | None = None,
    employee_id: UUID | None = None,
) -> ResolvedAiIntent:
    """Deterministically resolve user prompt intent to an action + ResourceContext."""
    normalized = prompt.lower().strip()
    target_branch = branch_id or (
        caller.assigned_branch_ids[0] if caller.assigned_branch_ids else None
    )
    target_emp = employee_id or caller.employee_id

    matched_rule = next(
        (rule for rule in _AI_INTENT_RULES if any(kw in normalized for kw in rule.keywords)),
        _DEFAULT_DIRECTORY_RULE,
    )
    return _build_intent_from_rule(
        matched_rule,
        caller,
        target_branch=target_branch,
        target_emp=target_emp,
    )
