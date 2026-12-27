"""Audit Phase A2.1: Complete 23-Role RBAC/ABAC Scope Matrix & Horizontal/Vertical Escalation Tests."""

from __future__ import annotations

import json
from uuid import uuid4

import httpx
import pytest

from app.core.auth import CallerIdentity
from app.main import create_app
from app.pdp.catalogue import ROLE_POLICIES, SensitivityClass
from app.pdp.engine import ResourceContext, evaluate_policy

_COMP_A = uuid4()
_COMP_B = uuid4()
_BR_A = uuid4()
_BR_B = uuid4()
_DEPT_A = uuid4()
_DEPT_B = uuid4()
_TEAM_A = uuid4()
_TEAM_B = uuid4()
_EMP_A = uuid4()
_EMP_B = uuid4()

_ALL_23_ROLES = (
    "BOARD_CHAIRPERSON",
    "BOARD_MEMBER",
    "CEO",
    "CTO",
    "CFO",
    "CMO",
    "COO",
    "OVERALL_ADMIN",
    "FINANCIAL_ADMIN",
    "HR_ADMIN",
    "LEGAL_ADMIN",
    "DEPARTMENT_HEAD",
    "DEPARTMENT_MANAGER",
    "TEAM_LEAD",
    "BRANCH_SUPERVISOR",
    "BRANCH_MANAGER",
    "ASSOCIATE_FINANCE_OFFICER",
    "ASSOCIATE_LEGAL_OFFICER",
    "SITE_INSPECTION_OFFICER",
    "EMPLOYEE",
    "DEPARTMENT_EMPLOYEE",
    "BRANCH_DEPT_MANAGER",
    "BRANCH_TEAM_LEAD",
)


def _caller(role: str, *, company_id=_COMP_A, mfa: bool = True) -> CallerIdentity:
    return CallerIdentity(
        user_id=uuid4(),
        company_id=company_id,
        roles=(role,),
        employee_id=_EMP_A,
        assigned_branch_ids=(_BR_A,),
        department_subtree_ids=(_DEPT_A,),
        team_ids=(_TEAM_A,),
        is_active=True,
        mfa_verified=mfa,
    )


def test_a2_1_all_23_roles_registered_with_disjoint_sensitivity_classes() -> None:
    assert set(ROLE_POLICIES.keys()) == set(_ALL_23_ROLES)
    for role_code, policy in ROLE_POLICIES.items():
        overlap = policy.allowed_classes & policy.denied_classes
        assert overlap == frozenset(), f"{role_code} has overlapping allow/deny classes: {overlap}"
        assert len(policy.permissions) >= 2, f"{role_code} missing permissions"


@pytest.mark.parametrize(
    ("role", "action", "sens", "ok_kwargs", "deny_kwargs", "expected_deny"),
    [
        (
            "BOARD_CHAIRPERSON",
            "board.documents.view",
            "BOARD",
            {"aggregation_level": "consolidated", "group_size": 5},
            {"aggregation_level": "consolidated", "group_size": 4},
            "OUT_OF_SCOPE",
        ),
        (
            "BOARD_MEMBER",
            "org.performance.view",
            "BOARD",
            {"aggregation_level": "consolidated", "group_size": 10},
            {"aggregation_level": "individual"},
            "OUT_OF_SCOPE",
        ),
        (
            "CEO",
            "hr.dashboard.view",
            "CONFIDENTIAL",
            {"domain": "hr"},
            {"company_id": _COMP_B},
            "OUT_OF_SCOPE",
        ),
        (
            "CTO",
            "security.audit.view",
            "INTERNAL",
            {"domain": "governance"},
            {"domain": "hr", "resource_type": "EMPLOYEE"},
            "OUT_OF_SCOPE",
        ),
        (
            "CFO",
            "payroll.cost.view",
            "RESTRICTED_PAYROLL",
            {"domain": "hr"},
            {"company_id": _COMP_B},
            "OUT_OF_SCOPE",
        ),
        (
            "CMO",
            "team.view",
            "INTERNAL",
            {"department_id": _DEPT_A},
            {"department_id": _DEPT_B},
            "OUT_OF_SCOPE",
        ),
        (
            "COO",
            "operational.kpi.manage",
            "INTERNAL",
            {"domain": "hr"},
            {"company_id": _COMP_B},
            "OUT_OF_SCOPE",
        ),
        (
            "OVERALL_ADMIN",
            "org.configure",
            "INTERNAL",
            {"domain": "config"},
            {"domain": "hr"},
            "OUT_OF_SCOPE",
        ),
        (
            "FINANCIAL_ADMIN",
            "payroll.view",
            "RESTRICTED_PAYROLL",
            {"domain": "hr"},
            {"company_id": _COMP_B},
            "OUT_OF_SCOPE",
        ),
        (
            "HR_ADMIN",
            "employee.view",
            "CONFIDENTIAL",
            {"branch_id": _BR_B},
            {"company_id": _COMP_B},
            "OUT_OF_SCOPE",
        ),
        (
            "LEGAL_ADMIN",
            "employee.legal_case.view",
            "RESTRICTED_LEGAL",
            {"owner_employee_id": _EMP_B},
            {"company_id": _COMP_B},
            "OUT_OF_SCOPE",
        ),
        (
            "DEPARTMENT_HEAD",
            "leave.approve",
            "CONFIDENTIAL",
            {"department_id": _DEPT_A},
            {"department_id": _DEPT_B},
            "OUT_OF_SCOPE",
        ),
        (
            "DEPARTMENT_MANAGER",
            "review.manage",
            "CONFIDENTIAL",
            {"department_id": _DEPT_A},
            {"department_id": _DEPT_B},
            "OUT_OF_SCOPE",
        ),
        (
            "BRANCH_DEPT_MANAGER",
            "employee.view",
            "CONFIDENTIAL",
            {"department_id": _DEPT_A},
            {"department_id": _DEPT_B},
            "OUT_OF_SCOPE",
        ),
        (
            "TEAM_LEAD",
            "leave.recommend",
            "INTERNAL",
            {"team_id": _TEAM_A},
            {"team_id": _TEAM_B},
            "OUT_OF_SCOPE",
        ),
        (
            "BRANCH_SUPERVISOR",
            "attendance.exception.review",
            "INTERNAL",
            {"team_id": _TEAM_A},
            {"team_id": _TEAM_B},
            "OUT_OF_SCOPE",
        ),
        (
            "BRANCH_TEAM_LEAD",
            "team.view",
            "INTERNAL",
            {"team_id": _TEAM_A},
            {"team_id": _TEAM_B},
            "OUT_OF_SCOPE",
        ),
        (
            "BRANCH_MANAGER",
            "attendance.exception.review",
            "INTERNAL",
            {"branch_id": _BR_A},
            {"branch_id": _BR_B},
            "OUT_OF_SCOPE",
        ),
        (
            "ASSOCIATE_FINANCE_OFFICER",
            "branch.expenses.manage",
            "INTERNAL",
            {"branch_id": _BR_A},
            {"branch_id": _BR_B},
            "OUT_OF_SCOPE",
        ),
        (
            "ASSOCIATE_LEGAL_OFFICER",
            "branch.legal.view",
            "RESTRICTED_LEGAL",
            {"branch_id": _BR_A},
            {"branch_id": _BR_B},
            "OUT_OF_SCOPE",
        ),
        (
            "SITE_INSPECTION_OFFICER",
            "attendance.self",
            "CONFIDENTIAL",
            {"owner_employee_id": _EMP_A},
            {"owner_employee_id": _EMP_B},
            "OUT_OF_SCOPE",
        ),
        (
            "EMPLOYEE",
            "payslip.self",
            "RESTRICTED_PAYROLL",
            {"owner_employee_id": _EMP_A},
            {"owner_employee_id": _EMP_B},
            "OUT_OF_SCOPE",
        ),
        (
            "DEPARTMENT_EMPLOYEE",
            "leave.self",
            "CONFIDENTIAL",
            {"owner_employee_id": _EMP_A},
            {"owner_employee_id": _EMP_B},
            "OUT_OF_SCOPE",
        ),
    ],
)
def test_a2_1_all_23_roles_positive_and_horizontal_scope_denial(
    role: str,
    action: str,
    sens: SensitivityClass,
    ok_kwargs: dict[str, object],
    deny_kwargs: dict[str, object],
    expected_deny: str,
) -> None:
    caller = _caller(role)
    ok_ctx = ResourceContext(
        resource_type="AUDIT_PROBE",
        company_id=_COMP_A,
        sensitivity_class=sens,
        **ok_kwargs,  # type: ignore[arg-type]
    )
    assert evaluate_policy(caller, ok_ctx, action, channel="API", purpose="Audit verification").decision == "ALLOW"

    deny_params: dict[str, object] = {
        "resource_type": "AUDIT_PROBE",
        "company_id": _COMP_A,
        "sensitivity_class": sens,
        **deny_kwargs,
    }
    deny_ctx = ResourceContext(**deny_params)  # type: ignore[arg-type]
    res = evaluate_policy(caller, deny_ctx, action, channel="API", purpose="Audit verification")
    assert res.decision == "DENY"
    assert res.reason_code == expected_deny


async def test_a2_1_vertical_escalation_blocked_across_api_routes() -> None:
    app = create_app("api")
    cid = uuid4()

    def _hdr(role: str) -> dict[str, str]:
        return {
            "X-Dev-Identity": json.dumps({
                "user_id": str(uuid4()),
                "company_id": str(cid),
                "roles": [role],
                "assigned_branch_ids": [str(_BR_A)],
                "mfa_verified": True,
            }),
            "X-Access-Purpose": "Privilege escalation test",
        }

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        # OVERALL_ADMIN cannot view confidential employee directory
        assert (await client.get("/api/v1/employees", headers=_hdr("OVERALL_ADMIN"))).status_code == 403
        # ASSOCIATE_FINANCE_OFFICER cannot execute company payroll runs
        assert (
            await client.post(
                "/api/v1/payroll/runs/execute",
                json={"payroll_period_id": str(uuid4()), "run_type": "REGULAR"},
                headers=_hdr("ASSOCIATE_FINANCE_OFFICER"),
            )
        ).status_code == 403
        # SITE_INSPECTION_OFFICER cannot review attendance exceptions
        assert (
            await client.post(
                f"/api/v1/attendance/exceptions/{uuid4()}/review",
                json={"review_status": "ACCEPTED", "review_note": "escalate"},
                headers=_hdr("SITE_INSPECTION_OFFICER"),
            )
        ).status_code == 403
        # BRANCH_SUPERVISOR cannot perform final HR leave approval
        assert (
            await client.post(
                f"/api/v1/leave/requests/{uuid4()}/decide",
                json={"decision": "APPROVE"},
                headers=_hdr("BRANCH_SUPERVISOR"),
            )
        ).status_code == 403
        # BOARD_MEMBER cannot query individual employee directory
        assert (await client.get("/api/v1/employees", headers=_hdr("BOARD_MEMBER"))).status_code == 403
