"""Unit and validation tests for Feature 3A (Outbox) and Feature 3B (H1 Organisation)."""

import asyncio
from datetime import date
from decimal import Decimal
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import ValidationError as PydanticValidationError

from app.api.v1.board import router as board_router
from app.api.v1.org import router as org_router
from app.api.v1.org_departments import router as org_departments_router
from app.core.auth import CallerIdentity, get_caller_identity
from app.core.errors import ConflictError, NotFoundError, ValidationAppError, register_exception_handlers
from app.db.session import get_db
from app.pdp.engine import ResourceContext, evaluate_policy
from app.schemas.org import (
    BoardMemberCreate,
    GradeCreate,
    ReportingLineCreate,
)
from app.services.organisation import (
    assert_position_open_for_requisition,
    close_branch,
    validate_department_tree_link,
    validate_solid_reporting_cycle,
)
from app.services.outbox import sanitize_event_payload

COMPANY_ID = uuid4()
BRANCH_A = uuid4()
BRANCH_B = uuid4()


def test_outbox_payload_strips_restricted_financial_medical_and_statutory_keys() -> None:
    raw = {
        "employee_id": COMPANY_ID,
        "status": "ACTIVE",
        "annual_ctc": 1200000,
        "salary": 100000,
        "pan": "ABCDE1234F",
        "medical_certificate": "secret.pdf",
        "nested": {"uan": "100200300400", "branch_id": BRANCH_A},
    }
    clean = sanitize_event_payload(raw)
    assert clean["employee_id"] == str(COMPANY_ID)
    assert clean["status"] == "ACTIVE"
    assert "annual_ctc" not in clean
    assert "salary" not in clean
    assert "pan" not in clean
    assert "medical_certificate" not in clean
    assert "uan" not in clean["nested"]
    assert clean["nested"]["branch_id"] == str(BRANCH_A)


def test_department_tree_enforces_same_branch_no_cycles_and_max_depth_6() -> None:
    d1, d2, d3, d4, d5, d6 = [uuid4() for _ in range(6)]
    other_branch_dept = uuid4()
    parent_map = {
        d1: None,
        d2: d1,
        d3: d2,
        d4: d3,
        d5: d4,
        d6: d5,
        other_branch_dept: None,
    }
    branch_map = {
        d1: BRANCH_A,
        d2: BRANCH_A,
        d3: BRANCH_A,
        d4: BRANCH_A,
        d5: BRANCH_A,
        d6: BRANCH_A,
        other_branch_dept: BRANCH_B,
    }

    assert validate_department_tree_link(parent_map, branch_map=branch_map, branch_id=BRANCH_A, parent_department_id=d5) == 6

    with pytest.raises(ValidationAppError, match="depth cannot exceed 6"):
        validate_department_tree_link(parent_map, branch_map=branch_map, branch_id=BRANCH_A, parent_department_id=d6)

    with pytest.raises(ValidationAppError, match="same branch"):
        validate_department_tree_link(parent_map, branch_map=branch_map, branch_id=BRANCH_A, parent_department_id=other_branch_dept)

    with pytest.raises(ValidationAppError, match="cycles"):
        validate_department_tree_link(
            parent_map, branch_map=branch_map, branch_id=BRANCH_A, parent_department_id=d3, self_department_id=d1
        )


def test_solid_and_dotted_reporting_line_rules() -> None:
    emp_a, emp_b, emp_c = uuid4(), uuid4(), uuid4()

    with pytest.raises(PydanticValidationError):
        ReportingLineCreate(
            employee_id=emp_a,
            manager_employee_id=emp_a,
            line_type="SOLID",
            valid_from=date(2027, 1, 15),
        )

    with pytest.raises(PydanticValidationError):
        ReportingLineCreate(
            employee_id=emp_a,
            manager_employee_id=emp_b,
            line_type="DOTTED",
            purpose_code=None,
            valid_from=date(2027, 1, 15),
        )

    dotted = ReportingLineCreate(
        employee_id=emp_a,
        manager_employee_id=emp_c,
        line_type="DOTTED",
        purpose_code="FINANCE_POLICY",
        valid_from=date(2027, 1, 15),
    )
    assert dotted.purpose_code == "FINANCE_POLICY"

    active_solid = {emp_b: emp_a, emp_c: emp_b}
    with pytest.raises(ValidationAppError, match="cycle"):
        validate_solid_reporting_cycle(active_solid, employee_id=emp_a, manager_employee_id=emp_c)


def test_frozen_and_closed_positions_block_requisitions() -> None:
    assert_position_open_for_requisition("VACANT")
    with pytest.raises(ConflictError):
        assert_position_open_for_requisition("FROZEN")
    with pytest.raises(ConflictError):
        assert_position_open_for_requisition("CLOSED")


def test_grade_band_validation_and_non_employee_board_member() -> None:
    with pytest.raises(PydanticValidationError):
        GradeCreate(
            company_id=COMPANY_ID,
            grade_code="M2",
            band_min=Decimal("50000.00"),
            band_max=Decimal("40000.00"),
        )

    board_member = BoardMemberCreate(
        company_id=COMPANY_ID,
        user_id=uuid4(),
        employee_id=None,
        board_role="INDEPENDENT_DIRECTOR",
        committees=["AUDIT"],
        term_start=date(2027, 1, 1),
    )
    assert board_member.employee_id is None


def test_org_chart_pdp_allows_branch_manager_and_board_member() -> None:
    bm = CallerIdentity(
        user_id=uuid4(),
        employee_id=uuid4(),
        company_id=COMPANY_ID,
        roles=("BRANCH_MANAGER",),
        assigned_branch_ids=(BRANCH_A,),
    )
    board = CallerIdentity(
        user_id=uuid4(),
        company_id=COMPANY_ID,
        roles=("BOARD_MEMBER",),
    )
    chart_res = ResourceContext(
        resource_type="ORG_CHART",
        company_id=COMPANY_ID,
        sensitivity_class="PUBLIC_DIRECTORY",
        aggregation_level="consolidated",
    )
    assert evaluate_policy(bm, chart_res, "employee.view").decision == "ALLOW"
    assert evaluate_policy(board, chart_res, "org.performance.view").decision == "ALLOW"


def test_close_branch_rejects_cross_company_branch_with_404() -> None:
    caller = CallerIdentity(user_id=uuid4(), company_id=COMPANY_ID, roles=("HR_ADMIN",))
    session = MagicMock()
    execute_result = MagicMock()
    execute_result.scalar_one_or_none.return_value = None
    session.execute = AsyncMock(return_value=execute_result)

    with pytest.raises(NotFoundError):
        asyncio.run(close_branch(session, caller, BRANCH_A, date(2027, 2, 1)))


def test_org_and_board_list_routes_reject_out_of_bounds_pagination() -> None:
    app = FastAPI()
    register_exception_handlers(app)
    app.include_router(org_router, prefix="/api/v1")
    app.include_router(board_router, prefix="/api/v1")
    app.include_router(org_departments_router, prefix="/api/v1")

    caller = CallerIdentity(
        user_id=uuid4(),
        company_id=COMPANY_ID,
        employee_id=uuid4(),
        roles=("HR_ADMIN", "BOARD_MEMBER"),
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
    bad_branch_limit = client.get("/api/v1/org/branches?limit=201")
    bad_dept_offset = client.get("/api/v1/org/departments?offset=-1")
    bad_board_limit = client.get("/api/v1/board/documents?limit=201")

    assert bad_branch_limit.status_code == 422
    assert bad_dept_offset.status_code == 422
    assert bad_board_limit.status_code == 422
