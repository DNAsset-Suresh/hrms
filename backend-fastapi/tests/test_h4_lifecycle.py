"""Tests for Module H4 — Lifecycle Movers, Separation, <=1h Leaver SLA & MCP Guardrail."""

from datetime import UTC, date, datetime, timedelta
from uuid import uuid4

import pytest
from pydantic import ValidationError as PydanticValidationError

from app.core.auth import CallerIdentity
from app.core.errors import ConflictError, ForbiddenError, ValidationAppError
from app.pdp.engine import ResourceContext, evaluate_policy
from app.schemas.lifecycle import SeparationInitiateRequest
from app.services.lifecycle import (
    assert_payroll_lock_allows_effective_date,
    build_lifecycle_approval_steps,
    build_mover_access_delta,
    compute_leaver_sla_status,
)
from app.services.lifecycle.transfers import _parse_uuid

COMPANY_ID = uuid4()
BRANCH_A = uuid4()
BRANCH_B = uuid4()


def test_backdated_lifecycle_event_requires_hr_admin_override_and_flags_arrears() -> None:
    # Arrange
    locked_end = date(2027, 1, 31)
    backdated = date(2027, 1, 15)

    # Act & Assert: rejected without hr_override
    with pytest.raises(ConflictError, match="override is required"):
        assert_payroll_lock_allows_effective_date(
            effective_date=backdated,
            latest_locked_period_end=locked_end,
            hr_override=False,
            caller_roles=("HR_ADMIN",),
        )

    # Act & Assert: non-HR_ADMIN cannot use hr_override
    with pytest.raises(ForbiddenError, match="HR_ADMIN"):
        assert_payroll_lock_allows_effective_date(
            effective_date=backdated,
            latest_locked_period_end=locked_end,
            hr_override=True,
            caller_roles=("DEPARTMENT_HEAD",),
        )

    # Act & Assert: HR_ADMIN override succeeds and marks arrears_required
    assert (
        assert_payroll_lock_allows_effective_date(
            effective_date=backdated,
            latest_locked_period_end=locked_end,
            hr_override=True,
            caller_roles=("HR_ADMIN",),
        )
        is True
    )
    assert (
        assert_payroll_lock_allows_effective_date(
            effective_date=date(2027, 2, 1),
            latest_locked_period_end=locked_end,
            hr_override=False,
            caller_roles=("DEPARTMENT_HEAD",),
        )
        is False
    )


def test_transfer_generates_mover_access_delta_and_two_step_approval() -> None:
    # Arrange
    steps = build_lifecycle_approval_steps("TRANSFER")
    assert steps == [(1, "DEPARTMENT_HEAD"), (2, "HR_ADMIN")]

    from_vals = {"branch_id": str(BRANCH_A), "designation_id": str(uuid4())}
    to_vals = {
        "branch_id": str(BRANCH_B),
        "roles_to_add": ["BRANCH_MANAGER"],
        "roles_to_remove": ["BRANCH_MANAGER"],
    }

    # Act
    add_delta, remove_delta = build_mover_access_delta(from_vals, to_vals)

    # Assert
    assert add_delta is not None and remove_delta is not None
    assert add_delta["branch_id"] == str(BRANCH_B)
    assert remove_delta["branch_id"] == str(BRANCH_A)


def test_separation_date_validation_and_leaver_1h_sla() -> None:
    # Arrange & Assert: LWD before notice date rejected except DEATH
    with pytest.raises(PydanticValidationError, match="last_working_day"):
        SeparationInitiateRequest(
            employee_id=uuid4(),
            separation_type="RESIGNATION",
            notice_date=date(2027, 2, 15),
            last_working_day=date(2027, 2, 1),
            reason="Personal reasons",
        )

    death_req = SeparationInitiateRequest(
        employee_id=uuid4(),
        separation_type="DEATH",
        notice_date=date(2027, 2, 15),
        last_working_day=date(2027, 2, 14),
        reason="Immediate closure",
    )
    assert death_req.separation_type == "DEATH"

    # SLA check: 45 minutes passes, 61 minutes fails <= 1h SLA
    exit_at = datetime(2027, 2, 15, 17, 0, tzinfo=UTC)
    assert compute_leaver_sla_status(exit_time=exit_at, revoked_at=exit_at + timedelta(minutes=45)) is True
    assert compute_leaver_sla_status(exit_time=exit_at, revoked_at=exit_at + timedelta(minutes=61)) is False


def test_mcp_employee_terminate_blocked_as_high_impact_action() -> None:
    # Arrange
    hr_admin = CallerIdentity(
        user_id=uuid4(),
        company_id=COMPANY_ID,
        employee_id=uuid4(),
        roles=("HR_ADMIN",),
        mfa_verified=True,
    )
    res = ResourceContext(
        resource_type="SEPARATION",
        company_id=COMPANY_ID,
        sensitivity_class="CONFIDENTIAL",
        resource_id=uuid4(),
    )

    # Act
    verdict = evaluate_policy(hr_admin, res, "employee.terminate", channel="AI")

    # Assert
    assert verdict.decision == "DENY"
    assert verdict.reason_code == "HIGH_IMPACT_ACTION"


def test_parse_uuid_rejects_malformed_lifecycle_reference_with_422_app_error() -> None:
    with pytest.raises(ValidationAppError, match="branch_id"):
        _parse_uuid("not-a-uuid", field="branch_id")
