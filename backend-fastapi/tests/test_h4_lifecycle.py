"""Tests for Module H4 — Lifecycle Movers, Separation, <=1h Leaver SLA & MCP Guardrail."""

import asyncio
from datetime import UTC, date, datetime, timedelta
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import ValidationError as PydanticValidationError
from sqlalchemy.exc import IntegrityError

from app.api.v1.lifecycle import router as lifecycle_router
from app.core.auth import CallerIdentity, get_caller_identity
from app.core.errors import (
    ConflictError,
    ForbiddenError,
    ValidationAppError,
    register_exception_handlers,
)
from app.db import session as db_session_mod
from app.db.session import get_db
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


def test_integrity_error_maps_to_409_without_leaking_sql_details() -> None:
    app = FastAPI()
    register_exception_handlers(app)

    @app.get("/conflict")
    async def trigger_conflict() -> None:
        raise IntegrityError(
            "INSERT INTO hr_employees ...",
            {},
            Exception("duplicate key value violates unique constraint uq_hr_emp"),
        )

    client = TestClient(app, raise_server_exceptions=False)
    resp = client.get("/conflict")

    assert resp.status_code == 409
    assert resp.json()["error"]["code"] == "CONFLICT"
    assert "hr_employees" not in resp.text
    assert "uq_hr_emp" not in resp.text
    assert "duplicate key" not in resp.text


def test_get_db_rolls_back_session_on_exception(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_session = MagicMock()
    fake_session.rollback = AsyncMock()

    class _FakeSessionCtx:
        async def __aenter__(self) -> MagicMock:
            return fake_session

        async def __aexit__(self, *_args: object) -> None:
            return None

    monkeypatch.setattr(db_session_mod, "get_session_maker", lambda: _FakeSessionCtx)

    async def _exercise() -> None:
        gen = get_db()
        yielded = await gen.__anext__()
        assert yielded is fake_session
        with pytest.raises(RuntimeError, match="boom"):
            await gen.athrow(RuntimeError("boom"))

    asyncio.run(_exercise())
    assert fake_session.rollback.await_count == 1


def test_lifecycle_routes_reject_invalid_step_no_and_excessive_pagination() -> None:
    app = FastAPI()
    register_exception_handlers(app)
    app.include_router(lifecycle_router, prefix="/api/v1")

    caller = CallerIdentity(
        user_id=uuid4(),
        company_id=COMPANY_ID,
        employee_id=uuid4(),
        roles=("HR_ADMIN",),
        mfa_verified=True,
    )
    fake_session = MagicMock()
    fake_session.execute = AsyncMock()
    fake_session.add = MagicMock()
    fake_session.commit = AsyncMock()

    async def _override_db():
        yield fake_session

    app.dependency_overrides[get_caller_identity] = lambda: caller
    app.dependency_overrides[get_db] = _override_db

    client = TestClient(app)
    bad_limit = client.get("/api/v1/lifecycle/events?limit=201")
    bad_offset = client.get("/api/v1/lifecycle/events?offset=-1")
    bad_step = client.post(
        f"/api/v1/lifecycle/events/{uuid4()}/approvals/0",
        json={"decision": "APPROVED", "reason": "Approved step"},
    )

    assert bad_limit.status_code == 422
    assert bad_limit.json()["error"]["code"] == "REQUEST_VALIDATION_ERROR"
    assert bad_offset.status_code == 422
    assert bad_offset.json()["error"]["code"] == "REQUEST_VALIDATION_ERROR"
    assert bad_step.status_code == 422
    assert bad_step.json()["error"]["code"] == "REQUEST_VALIDATION_ERROR"
