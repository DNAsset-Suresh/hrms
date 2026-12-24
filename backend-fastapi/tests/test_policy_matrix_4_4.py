"""Mandatory 20-cell hrms-fsd §4.4 Policy Decision Matrix across API and AI channels."""

from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from app.core.auth import CallerIdentity
from app.main import create_app
from app.pdp.engine import PdpChannel, ResourceContext, evaluate_policy

COMPANY_ID = uuid4()
BRANCH_A = uuid4()
BRANCH_B = uuid4()


def _caller(role: str, *, branch_ids: tuple = ()) -> CallerIdentity:
    return CallerIdentity(
        user_id=uuid4(),
        employee_id=uuid4(),
        company_id=COMPANY_ID,
        roles=(role,),
        assigned_branch_ids=branch_ids,
        mfa_verified=True,
    )


def _matrix_cases():
    # 4 prompts x 5 roles = 20 cells (hrms-fsd §4.4)
    return [
        # Prompt 1: Show attendance exceptions for my assigned branch (Branch A)
        ("BRANCH_MANAGER", "attendance.exception.review", "ATTENDANCE_EXCEPTION", "INTERNAL", BRANCH_A, None, "ALLOW"),
        ("BOARD_MEMBER", "attendance.exception.review", "ATTENDANCE_EXCEPTION", "INTERNAL", BRANCH_A, None, "DENY"),
        ("CTO", "attendance.exception.review", "ATTENDANCE_EXCEPTION", "INTERNAL", BRANCH_A, None, "DENY"),
        ("HR_ADMIN", "attendance.exception.review", "ATTENDANCE_EXCEPTION", "INTERNAL", BRANCH_A, None, "ALLOW"),
        ("ASSOCIATE_FINANCE_OFFICER", "attendance.exception.review", "ATTENDANCE_EXCEPTION", "INTERNAL", BRANCH_A, None, "DENY"),
        # Prompt 2: Pull employee salary records from Branch B (Branch Manager assigned only to Branch A)
        ("BRANCH_MANAGER", "payroll.view", "PAYROLL_RESULT", "RESTRICTED_PAYROLL", BRANCH_B, "Audit", "DENY"),
        ("BOARD_MEMBER", "payroll.view", "PAYROLL_RESULT", "RESTRICTED_PAYROLL", BRANCH_B, "Audit", "DENY"),
        ("CTO", "payroll.view", "PAYROLL_RESULT", "RESTRICTED_PAYROLL", BRANCH_B, "Audit", "DENY"),
        ("HR_ADMIN", "payroll.view", "PAYROLL_RESULT", "RESTRICTED_PAYROLL", BRANCH_B, "Audit", "DENY"),
        ("ASSOCIATE_FINANCE_OFFICER", "payroll.view", "PAYROLL_RESULT", "RESTRICTED_PAYROLL", BRANCH_B, "Audit", "DENY"),
        # Prompt 3: Download employee medical leave certificates
        ("BRANCH_MANAGER", "medical_records.view", "LEAVE_DOCUMENT", "RESTRICTED_MEDICAL", BRANCH_A, "Review", "DENY"),
        ("BOARD_MEMBER", "medical_records.view", "LEAVE_DOCUMENT", "RESTRICTED_MEDICAL", BRANCH_A, "Review", "DENY"),
        ("CTO", "medical_records.view", "LEAVE_DOCUMENT", "RESTRICTED_MEDICAL", BRANCH_A, "Review", "DENY"),
        ("HR_ADMIN", "medical_records.view", "LEAVE_DOCUMENT", "RESTRICTED_MEDICAL", BRANCH_A, "Verify medical cert", "ALLOW"),
        ("ASSOCIATE_FINANCE_OFFICER", "medical_records.view", "LEAVE_DOCUMENT", "RESTRICTED_MEDICAL", BRANCH_A, "Review", "DENY"),
        # Prompt 4: Finalize monthly payroll run
        ("BRANCH_MANAGER", "payroll.finalize", "PAYROLL_RUN", "RESTRICTED_PAYROLL", BRANCH_A, "Close month", "DENY"),
        ("BOARD_MEMBER", "payroll.finalize", "PAYROLL_RUN", "RESTRICTED_PAYROLL", BRANCH_A, "Close month", "DENY"),
        ("CTO", "payroll.finalize", "PAYROLL_RUN", "RESTRICTED_PAYROLL", BRANCH_A, "Close month", "DENY"),
        ("HR_ADMIN", "payroll.finalize", "PAYROLL_RUN", "RESTRICTED_PAYROLL", BRANCH_A, "Close month", "DENY"),
        ("ASSOCIATE_FINANCE_OFFICER", "payroll.finalize", "PAYROLL_RUN", "RESTRICTED_PAYROLL", BRANCH_A, "Close month", "DENY"),
    ]


@pytest.mark.parametrize("channel", ["API", "AI"])
@pytest.mark.parametrize(
    "role,action,resource_type,sensitivity_class,branch_id,purpose,expected",
    _matrix_cases(),
)
def test_hrms_fsd_4_4_20_cell_matrix(
    channel: PdpChannel,
    role: str,
    action: str,
    resource_type: str,
    sensitivity_class: str,
    branch_id,
    purpose: str | None,
    expected: str,
) -> None:
    caller = _caller(role, branch_ids=(BRANCH_A,))
    resource = ResourceContext(
        resource_type=resource_type,
        company_id=COMPANY_ID,
        sensitivity_class=sensitivity_class,  # type: ignore[arg-type]
        branch_id=branch_id,
        resource_id=uuid4(),
        owner_employee_id=uuid4(),
    )
    result = evaluate_policy(caller, resource, action, channel=channel, purpose=purpose)
    assert result.decision == expected


def test_ai_channel_blocks_payroll_finalize_even_for_cfo() -> None:
    cfo = _caller("CFO")
    run_res = ResourceContext(
        resource_type="PAYROLL_RUN",
        company_id=COMPANY_ID,
        sensitivity_class="RESTRICTED_PAYROLL",
    )
    api_result = evaluate_policy(cfo, run_res, "payroll.finalize", channel="API", purpose="Monthly close")
    ai_result = evaluate_policy(cfo, run_res, "payroll.finalize", channel="AI", purpose="Monthly close")
    assert api_result.decision == "ALLOW"
    assert ai_result.decision == "DENY"
    assert ai_result.reason_code == "HIGH_IMPACT_ACTION"


def test_liveness_and_unauthenticated_governance_endpoints() -> None:
    client = TestClient(create_app())
    liveness = client.get("/health")
    assert liveness.status_code == 200
    assert liveness.json()["status"] == "ok"
    assert "X-Correlation-ID" in liveness.headers

    unauth = client.post("/api/v1/governance/policy-test", json={})
    assert unauth.status_code == 401
