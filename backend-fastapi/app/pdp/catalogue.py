"""Declarative RBAC + ABAC policy catalogue derived from HRMS SRS §3.5 & FSD §4.1."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

SensitivityClass = Literal[
    "PUBLIC_DIRECTORY",
    "INTERNAL",
    "CONFIDENTIAL",
    "RESTRICTED_PAYROLL",
    "RESTRICTED_MEDICAL",
    "RESTRICTED_LEGAL",
    "BOARD",
]

ScopeType = Literal[
    "COMPANY",
    "BRANCH",
    "DEPARTMENT_SUBTREE",
    "TEAM",
    "CONSOLIDATED",
    "TECHNOLOGY",
    "SELF",
    "CONFIG_ONLY",
]


@dataclass(frozen=True)
class SensitivityRule:
    """Metadata controlling purpose and MFA requirements per sensitivity class."""

    class_code: SensitivityClass
    requires_purpose: bool
    requires_mfa_step_up: bool


@dataclass(frozen=True)
class RolePolicy:
    """Declarative permission, scope, and sensitivity policy for a single role."""

    role_code: str
    permissions: frozenset[str]
    scope: ScopeType
    allowed_classes: frozenset[SensitivityClass]
    denied_classes: frozenset[SensitivityClass] = frozenset()


SENSITIVITY_CLASSES: dict[SensitivityClass, SensitivityRule] = {
    "PUBLIC_DIRECTORY": SensitivityRule("PUBLIC_DIRECTORY", requires_purpose=False, requires_mfa_step_up=False),
    "INTERNAL": SensitivityRule("INTERNAL", requires_purpose=False, requires_mfa_step_up=False),
    "CONFIDENTIAL": SensitivityRule("CONFIDENTIAL", requires_purpose=False, requires_mfa_step_up=False),
    "RESTRICTED_PAYROLL": SensitivityRule("RESTRICTED_PAYROLL", requires_purpose=True, requires_mfa_step_up=True),
    "RESTRICTED_MEDICAL": SensitivityRule("RESTRICTED_MEDICAL", requires_purpose=True, requires_mfa_step_up=True),
    "RESTRICTED_LEGAL": SensitivityRule("RESTRICTED_LEGAL", requires_purpose=True, requires_mfa_step_up=True),
    "BOARD": SensitivityRule("BOARD", requires_purpose=False, requires_mfa_step_up=False),
}

PURPOSE_REQUIRED_ACTIONS: frozenset[str] = frozenset({
    "hr.statutory.unmask",
    "medical_records.view",
    "payroll.finalize",
    "report.export.unmasked",
})

MFA_REQUIRED_ACTIONS: frozenset[str] = frozenset({
    "hr.statutory.unmask",
    "medical_records.view",
    "payroll.finalize",
})

HIGH_IMPACT_ACTIONS: frozenset[str] = frozenset({
    "payroll.finalize",
    "employee.terminate",
    "employee.salary.modify",
})

_SELF_PERMISSIONS = frozenset({
    "self.view",
    "self.update",
    "attendance.self",
    "leave.self",
    "expense.self",
    "payslip.self",
    "review.self",
})

_INTERNAL_CLASSES: frozenset[SensitivityClass] = frozenset({"PUBLIC_DIRECTORY", "INTERNAL"})
_NON_MEDICAL_STANDARD: frozenset[SensitivityClass] = frozenset({"PUBLIC_DIRECTORY", "INTERNAL", "CONFIDENTIAL"})
_HR_MEDICAL_CLASSES: frozenset[SensitivityClass] = frozenset({
    "PUBLIC_DIRECTORY",
    "INTERNAL",
    "CONFIDENTIAL",
    "RESTRICTED_MEDICAL",
})
_SELF_ALL_CLASSES: frozenset[SensitivityClass] = frozenset({
    "PUBLIC_DIRECTORY",
    "INTERNAL",
    "CONFIDENTIAL",
    "RESTRICTED_MEDICAL",
    "RESTRICTED_PAYROLL",
})

ROLE_POLICIES: dict[str, RolePolicy] = {
    "BOARD_CHAIRPERSON": RolePolicy(
        role_code="BOARD_CHAIRPERSON",
        permissions=frozenset({"org.performance.view", "branch.summary.view", "board.documents.view"}),
        scope="CONSOLIDATED",
        allowed_classes=frozenset({"PUBLIC_DIRECTORY", "BOARD"}),
        denied_classes=frozenset({"RESTRICTED_MEDICAL", "RESTRICTED_PAYROLL"}),
    ),
    "BOARD_MEMBER": RolePolicy(
        role_code="BOARD_MEMBER",
        permissions=frozenset({"org.performance.view", "branch.summary.view", "board.documents.view"}),
        scope="CONSOLIDATED",
        allowed_classes=frozenset({"PUBLIC_DIRECTORY", "BOARD"}),
        denied_classes=frozenset({"RESTRICTED_MEDICAL", "RESTRICTED_PAYROLL"}),
    ),
    "CEO": RolePolicy(
        role_code="CEO",
        permissions=frozenset({
            "org.performance.view",
            "branch.summary.view",
            "employee.directory.view",
            "hr.dashboard.view",
            "board.documents.view",
        }),
        scope="COMPANY",
        allowed_classes=frozenset({"PUBLIC_DIRECTORY", "INTERNAL", "CONFIDENTIAL", "BOARD"}),
        denied_classes=frozenset({"RESTRICTED_MEDICAL"}),
    ),
    "CTO": RolePolicy(
        role_code="CTO",
        permissions=frozenset({
            "it.systems.manage",
            "it.assets.view",
            "security.audit.view",
            "employee.directory.view",
            "policy.test.run",
        }),
        scope="TECHNOLOGY",
        allowed_classes=frozenset({"PUBLIC_DIRECTORY", "INTERNAL"}),
        denied_classes=frozenset({"RESTRICTED_PAYROLL", "RESTRICTED_MEDICAL"}),
    ),
    "CFO": RolePolicy(
        role_code="CFO",
        permissions=frozenset({
            "payroll.view",
            "payroll.finalize",
            "payroll.cost.view",
            "expense.approve.final",
            "branch.accounts.view",
            "finance.submissions.review",
        }),
        scope="COMPANY",
        allowed_classes=frozenset({"PUBLIC_DIRECTORY", "INTERNAL", "CONFIDENTIAL", "RESTRICTED_PAYROLL"}),
        denied_classes=frozenset({"RESTRICTED_MEDICAL"}),
    ),
    "CMO": RolePolicy(
        role_code="CMO",
        permissions=frozenset({"employee.directory.view", "team.view"}),
        scope="DEPARTMENT_SUBTREE",
        allowed_classes=_INTERNAL_CLASSES,
        denied_classes=frozenset({"RESTRICTED_PAYROLL", "RESTRICTED_MEDICAL"}),
    ),
    "COO": RolePolicy(
        role_code="COO",
        permissions=frozenset({
            "branch.summary.view",
            "attendance.view",
            "operational.kpi.manage",
            "sop.publish",
            "employee.view",
        }),
        scope="COMPANY",
        allowed_classes=_NON_MEDICAL_STANDARD,
        denied_classes=frozenset({"RESTRICTED_PAYROLL", "RESTRICTED_MEDICAL"}),
    ),
    "OVERALL_ADMIN": RolePolicy(
        role_code="OVERALL_ADMIN",
        permissions=frozenset({
            "org.configure",
            "org.department.manage",
            "org.designation.manage",
            "org.position.manage",
            "user.administer",
            "role.mapping.manage",
            "policy.test.run",
        }),
        scope="CONFIG_ONLY",
        allowed_classes=_INTERNAL_CLASSES,
        denied_classes=frozenset({"CONFIDENTIAL", "RESTRICTED_PAYROLL", "RESTRICTED_MEDICAL", "RESTRICTED_LEGAL"}),
    ),
    "FINANCIAL_ADMIN": RolePolicy(
        role_code="FINANCIAL_ADMIN",
        permissions=frozenset({
            "payroll.configure",
            "payroll.prepare",
            "payroll.view",
            "payroll.finalize",
            "expense.verify",
            "branch.accounts.view",
        }),
        scope="COMPANY",
        allowed_classes=frozenset({"PUBLIC_DIRECTORY", "INTERNAL", "CONFIDENTIAL", "RESTRICTED_PAYROLL"}),
        denied_classes=frozenset({"RESTRICTED_MEDICAL"}),
    ),
    "HR_ADMIN": RolePolicy(
        role_code="HR_ADMIN",
        permissions=frozenset({
            "employee.lifecycle.manage",
            "employee.view",
            "attendance.manage",
            "attendance.exception.review",
            "leave.manage",
            "leave.approve",
            "hr.records.view",
            "hr.dashboard.view",
            "report.export.unmasked",
            "medical_records.view",
            "hr.statutory.unmask",
            "recruitment.manage",
            "onboarding.manage",
            "org.department.manage",
            "org.designation.manage",
            "org.position.manage",
            "policy.test.run",
        }),
        scope="COMPANY",
        allowed_classes=_HR_MEDICAL_CLASSES,
        denied_classes=frozenset({"RESTRICTED_PAYROLL"}),
    ),
    "LEGAL_ADMIN": RolePolicy(
        role_code="LEGAL_ADMIN",
        permissions=frozenset({"legal.records.view", "contract.manage", "employee.legal_case.view"}),
        scope="COMPANY",
        allowed_classes=frozenset({"PUBLIC_DIRECTORY", "INTERNAL", "CONFIDENTIAL", "RESTRICTED_LEGAL"}),
        denied_classes=frozenset({"RESTRICTED_PAYROLL", "RESTRICTED_MEDICAL"}),
    ),
    "DEPARTMENT_HEAD": RolePolicy(
        role_code="DEPARTMENT_HEAD",
        permissions=frozenset({
            "employee.view",
            "attendance.view",
            "attendance.exception.review",
            "leave.recommend",
            "leave.approve",
            "review.manage",
            "operational.kpi.manage",
            "sop.publish",
        }),
        scope="DEPARTMENT_SUBTREE",
        allowed_classes=_NON_MEDICAL_STANDARD,
        denied_classes=frozenset({"RESTRICTED_PAYROLL", "RESTRICTED_MEDICAL"}),
    ),
    "DEPARTMENT_MANAGER": RolePolicy(
        role_code="DEPARTMENT_MANAGER",
        permissions=frozenset({
            "employee.view",
            "attendance.view",
            "attendance.exception.review",
            "leave.recommend",
            "leave.approve",
            "review.manage",
        }),
        scope="DEPARTMENT_SUBTREE",
        allowed_classes=_NON_MEDICAL_STANDARD,
        denied_classes=frozenset({"RESTRICTED_PAYROLL", "RESTRICTED_MEDICAL"}),
    ),
    "TEAM_LEAD": RolePolicy(
        role_code="TEAM_LEAD",
        permissions=frozenset({"team.view", "attendance.exception.review", "leave.recommend"}),
        scope="TEAM",
        allowed_classes=_INTERNAL_CLASSES,
        denied_classes=frozenset({"RESTRICTED_PAYROLL", "RESTRICTED_MEDICAL"}),
    ),
    "BRANCH_SUPERVISOR": RolePolicy(
        role_code="BRANCH_SUPERVISOR",
        permissions=frozenset({"team.view", "attendance.exception.review", "leave.recommend"}),
        scope="TEAM",
        allowed_classes=_INTERNAL_CLASSES,
        denied_classes=frozenset({"RESTRICTED_PAYROLL", "RESTRICTED_MEDICAL"}),
    ),
    "BRANCH_MANAGER": RolePolicy(
        role_code="BRANCH_MANAGER",
        permissions=frozenset({
            "attendance.view",
            "attendance.exception.review",
            "leave.view",
            "leave.recommend",
            "employee.view",
        }),
        scope="BRANCH",
        allowed_classes=_NON_MEDICAL_STANDARD,
        denied_classes=frozenset({"RESTRICTED_PAYROLL", "RESTRICTED_MEDICAL"}),
    ),
    "ASSOCIATE_FINANCE_OFFICER": RolePolicy(
        role_code="ASSOCIATE_FINANCE_OFFICER",
        permissions=frozenset({
            "branch.expenses.manage",
            "branch.accounts.view",
            "finance.submissions.create",
            "self.view",
            "review.self",
        }),
        scope="BRANCH",
        allowed_classes=_INTERNAL_CLASSES,
        denied_classes=frozenset({"RESTRICTED_PAYROLL", "RESTRICTED_MEDICAL"}),
    ),
    "ASSOCIATE_LEGAL_OFFICER": RolePolicy(
        role_code="ASSOCIATE_LEGAL_OFFICER",
        permissions=frozenset({"branch.legal.view", "branch.legal.manage", "self.view", "review.self"}),
        scope="BRANCH",
        allowed_classes=frozenset({"PUBLIC_DIRECTORY", "INTERNAL", "RESTRICTED_LEGAL"}),
        denied_classes=frozenset({"RESTRICTED_PAYROLL", "RESTRICTED_MEDICAL"}),
    ),
    "SITE_INSPECTION_OFFICER": RolePolicy(
        role_code="SITE_INSPECTION_OFFICER",
        permissions=frozenset({"self.view", "attendance.self", "leave.self", "review.self"}),
        scope="SELF",
        allowed_classes=_NON_MEDICAL_STANDARD,
        denied_classes=frozenset({"RESTRICTED_PAYROLL", "RESTRICTED_MEDICAL"}),
    ),
    "EMPLOYEE": RolePolicy(
        role_code="EMPLOYEE",
        permissions=_SELF_PERMISSIONS,
        scope="SELF",
        allowed_classes=_SELF_ALL_CLASSES,
    ),
    "DEPARTMENT_EMPLOYEE": RolePolicy(
        role_code="DEPARTMENT_EMPLOYEE",
        permissions=_SELF_PERMISSIONS,
        scope="SELF",
        allowed_classes=_SELF_ALL_CLASSES,
    ),
    "BRANCH_DEPT_MANAGER": RolePolicy(
        role_code="BRANCH_DEPT_MANAGER",
        permissions=frozenset({
            "employee.view",
            "attendance.view",
            "attendance.exception.review",
            "leave.recommend",
            "leave.approve",
            "review.manage",
        }),
        scope="DEPARTMENT_SUBTREE",
        allowed_classes=_NON_MEDICAL_STANDARD,
        denied_classes=frozenset({"RESTRICTED_PAYROLL", "RESTRICTED_MEDICAL"}),
    ),
    "BRANCH_TEAM_LEAD": RolePolicy(
        role_code="BRANCH_TEAM_LEAD",
        permissions=frozenset({"team.view", "attendance.exception.review", "leave.recommend"}),
        scope="TEAM",
        allowed_classes=_INTERNAL_CLASSES,
        denied_classes=frozenset({"RESTRICTED_PAYROLL", "RESTRICTED_MEDICAL"}),
    ),
}
