"""Unit tests for the 6-step Central PDP evaluation order and fail-closed guarantees."""

from uuid import uuid4

from app.core.auth import CallerIdentity
from app.pdp.engine import ResourceContext, evaluate_policy

COMPANY_A = uuid4()
COMPANY_B = uuid4()
BRANCH_A = uuid4()
BRANCH_B = uuid4()


def test_inactive_account_is_denied() -> None:
    caller = CallerIdentity(
        user_id=uuid4(),
        company_id=COMPANY_A,
        roles=("HR_ADMIN",),
        is_active=False,
    )
    res = ResourceContext(resource_type="EMPLOYEE", company_id=COMPANY_A, sensitivity_class="CONFIDENTIAL")
    decision = evaluate_policy(caller, res, "employee.view")
    assert decision.decision == "DENY"
    assert decision.reason_code == "MISSING_PERMISSION"


def test_explicit_deny_overrides_role_allow() -> None:
    caller = CallerIdentity(
        user_id=uuid4(),
        company_id=COMPANY_A,
        roles=("HR_ADMIN",),
        explicit_denies=("employee.view",),
    )
    res = ResourceContext(resource_type="EMPLOYEE", company_id=COMPANY_A, sensitivity_class="CONFIDENTIAL")
    decision = evaluate_policy(caller, res, "employee.view")
    assert decision.decision == "DENY"
    assert decision.reason_code == "EXPLICIT_DENY"


def test_overall_admin_is_restricted_to_config_and_denied_business_data() -> None:
    overall_admin = CallerIdentity(
        user_id=uuid4(),
        company_id=COMPANY_A,
        roles=("OVERALL_ADMIN",),
        mfa_verified=True,
    )
    config_res = ResourceContext(
        resource_type="POLICY_TEST_HARNESS",
        company_id=COMPANY_A,
        sensitivity_class="INTERNAL",
        domain="governance",
    )
    assert evaluate_policy(overall_admin, config_res, "policy.test.run").decision == "ALLOW"

    medical_res = ResourceContext(
        resource_type="LEAVE_DOCUMENT",
        company_id=COMPANY_A,
        sensitivity_class="RESTRICTED_MEDICAL",
    )
    med_dec = evaluate_policy(overall_admin, medical_res, "medical_records.view", purpose="Audit")
    assert med_dec.decision == "DENY"
    assert med_dec.reason_code == "EXPLICIT_DENY"


def test_restricted_access_requires_purpose_and_mfa_step_up() -> None:
    hr_no_mfa = CallerIdentity(
        user_id=uuid4(),
        company_id=COMPANY_A,
        roles=("HR_ADMIN",),
        mfa_verified=False,
    )
    med_res = ResourceContext(
        resource_type="LEAVE_DOCUMENT",
        company_id=COMPANY_A,
        sensitivity_class="RESTRICTED_MEDICAL",
        resource_id=uuid4(),
        owner_employee_id=uuid4(),
    )
    no_purpose = evaluate_policy(hr_no_mfa, med_res, "medical_records.view")
    assert no_purpose.decision == "DENY"
    assert no_purpose.reason_code == "RESTRICTED_CLASS"

    no_mfa = evaluate_policy(hr_no_mfa, med_res, "medical_records.view", purpose="Verify sick leave")
    assert no_mfa.decision == "DENY"
    assert no_mfa.reason_code == "RESTRICTED_CLASS"

    hr_with_mfa = CallerIdentity(
        user_id=hr_no_mfa.user_id,
        company_id=COMPANY_A,
        roles=("HR_ADMIN",),
        mfa_verified=True,
    )
    allowed = evaluate_policy(hr_with_mfa, med_res, "medical_records.view", purpose="Verify sick leave")
    assert allowed.decision == "ALLOW"
    assert allowed.reason_code == "ALLOWED"


def test_cross_company_and_consolidated_group_size_checks() -> None:
    board = CallerIdentity(user_id=uuid4(), company_id=COMPANY_A, roles=("BOARD_MEMBER",))
    other_company_res = ResourceContext(
        resource_type="REPORTING_PROJECTION",
        company_id=COMPANY_B,
        sensitivity_class="BOARD",
        aggregation_level="consolidated",
        group_size=25,
    )
    assert evaluate_policy(board, other_company_res, "branch.summary.view").decision == "DENY"

    small_group = ResourceContext(
        resource_type="REPORTING_PROJECTION",
        company_id=COMPANY_A,
        sensitivity_class="BOARD",
        aggregation_level="consolidated",
        group_size=4,
    )
    assert evaluate_policy(board, small_group, "branch.summary.view").decision == "DENY"

    valid_group = ResourceContext(
        resource_type="REPORTING_PROJECTION",
        company_id=COMPANY_A,
        sensitivity_class="BOARD",
        aggregation_level="consolidated",
        group_size=5,
    )
    assert evaluate_policy(board, valid_group, "branch.summary.view").decision == "ALLOW"


def test_pdp_fails_closed_on_unexpected_exception() -> None:
    # Passing a malformed roles container that raises inside evaluation must default to DENY.
    bad_caller = CallerIdentity(user_id=uuid4(), company_id=COMPANY_A, roles=None)  # type: ignore[arg-type]
    res = ResourceContext(resource_type="EMPLOYEE", company_id=COMPANY_A)
    decision = evaluate_policy(bad_caller, res, "employee.view")
    assert decision.decision == "DENY"
