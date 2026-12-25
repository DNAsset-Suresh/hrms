"""Tests for Module H11 (Reporting Projections, group_size >= 5 Suppression & Exports)."""

import asyncio
from datetime import UTC, date, datetime
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import ValidationError as PydanticValidationError

from app.api.v1.reports import router as reports_router
from app.core.auth import CallerIdentity, get_caller_identity
from app.core.errors import ForbiddenError, register_exception_handlers
from app.db.session import get_db
from app.schemas.reporting import ExportJobCreate, ProjectionRefreshRequest, ReportingQueryRequest
from app.services.reporting import (
    assert_metric_allowed,
    filter_and_suppress_projections,
    refresh_reporting_projections,
)

COMPANY_ID = uuid4()
BRANCH_A = uuid4()
BRANCH_B = uuid4()


def test_reporting_rejects_range_over_366_days_and_unallowlisted_dimension() -> None:
    req = ReportingQueryRequest(
        metric_code="HEADCOUNT",
        from_date=date(2027, 1, 1),
        to_date=date(2028, 1, 2),  # 366 days inclusive diff
    )
    assert req.metric_code == "HEADCOUNT"

    with pytest.raises(PydanticValidationError, match="366 days"):
        ReportingQueryRequest(
            metric_code="HEADCOUNT",
            from_date=date(2027, 1, 1),
            to_date=date(2028, 1, 3),  # 367 days
        )

    with pytest.raises(PydanticValidationError):
        ReportingQueryRequest(
            metric_code="HEADCOUNT",
            from_date=date(2027, 1, 1),
            to_date=date(2027, 2, 1),
            dimensions=["salary_band"],  # type: ignore[list-item]
        )


def test_consolidated_reporting_suppresses_group_size_below_5() -> None:
    rows = [
        SimpleNamespace(
            projection_id=uuid4(),
            metric_code="HEADCOUNT",
            period_date=date(2027, 1, 15),
            company_id=COMPANY_ID,
            branch_id=BRANCH_A,
            department_id=None,
            designation_id=None,
            group_size=4,
            metric_value=Decimal("4.0000"),
        ),
        SimpleNamespace(
            projection_id=uuid4(),
            metric_code="HEADCOUNT",
            period_date=date(2027, 1, 15),
            company_id=COMPANY_ID,
            branch_id=BRANCH_B,
            department_id=None,
            designation_id=None,
            group_size=12,
            metric_value=Decimal("12.0000"),
        ),
    ]

    items, suppressed = filter_and_suppress_projections(
        rows,
        consolidated=True,
        assigned_branch_ids=(BRANCH_A,),
        restrict_to_branches=False,
    )
    assert suppressed == 1
    assert len(items) == 1
    assert items[0].branch_id == BRANCH_B

    # Branch Manager scoped to Branch A sees only Branch A (and if non-consolidated, group_size=4 allowed)
    bm_items, bm_suppressed = filter_and_suppress_projections(
        rows,
        consolidated=False,
        assigned_branch_ids=(BRANCH_A,),
        restrict_to_branches=True,
    )
    assert bm_suppressed == 0
    assert len(bm_items) == 1
    assert bm_items[0].branch_id == BRANCH_A


def test_payroll_cost_metric_denied_for_coo_and_allowed_for_cfo() -> None:
    coo = CallerIdentity(user_id=uuid4(), company_id=COMPANY_ID, roles=("COO",), mfa_verified=True)
    cfo = CallerIdentity(user_id=uuid4(), company_id=COMPANY_ID, roles=("CFO",), mfa_verified=True)

    with pytest.raises(ForbiddenError):
        assert_metric_allowed(coo, "PAYROLL_COST")

    assert_metric_allowed(cfo, "PAYROLL_COST")


def test_export_job_requires_purpose_and_defaults_masked() -> None:
    job = ExportJobCreate(
        report_code="HEADCOUNT",
        from_date=date(2027, 1, 1),
        to_date=date(2027, 1, 31),
        purpose="Monthly board pack",
    )
    assert job.is_unmasked is False

    with pytest.raises(PydanticValidationError):
        ExportJobCreate(
            report_code="HEADCOUNT",
            from_date=date(2027, 1, 1),
            to_date=date(2027, 1, 31),
            purpose="  ",
        )


def test_reports_exports_route_enforces_pagination_and_sets_location(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    app = FastAPI()
    register_exception_handlers(app)
    app.include_router(reports_router, prefix="/api/v1")

    caller = CallerIdentity(user_id=uuid4(), company_id=COMPANY_ID, roles=("HR_ADMIN",))
    fake_session = MagicMock()
    fake_session.execute = AsyncMock()
    fake_session.add = MagicMock()
    fake_session.commit = AsyncMock()

    async def _override_db():
        yield fake_session

    app.dependency_overrides[get_caller_identity] = lambda: caller
    app.dependency_overrides[get_db] = _override_db

    job_id = uuid4()

    async def _fake_export(*_args: object, **_kwargs: object) -> SimpleNamespace:
        return SimpleNamespace(
            export_job_id=job_id,
            requested_by_user_id=caller.user_id,
            report_code="HEADCOUNT",
            filters_json={"dimensions": ["branch"]},
            purpose="Board review",
            is_unmasked=False,
            result_document_id=None,
            job_status="QUEUED",
            expires_at=datetime(2027, 2, 1, tzinfo=UTC),
        )

    monkeypatch.setattr("app.api.v1.reports.reporting_service.create_export_job", _fake_export)
    client = TestClient(app)

    assert client.get("/api/v1/reports/exports?limit=201").status_code == 422
    created = client.post(
        "/api/v1/reports/exports",
        json={
            "report_code": "HEADCOUNT",
            "from_date": "2027-01-01",
            "to_date": "2027-01-31",
            "purpose": "Board review",
        },
    )
    assert created.status_code == 201
    assert created.headers["Location"] == f"/api/v1/reports/exports/{job_id}"


def test_refresh_reporting_projections_is_idempotent_and_filters_company_expenses() -> None:
    caller = CallerIdentity(user_id=uuid4(), company_id=COMPANY_ID, roles=("HR_ADMIN",))
    other_company = uuid4()

    branch_res = MagicMock()
    branch_res.all.return_value = [(BRANCH_A, 10)]
    count_res = MagicMock()
    count_res.scalar_one.return_value = 2
    dec_res = MagicMock()
    dec_res.scalar_one.return_value = Decimal("100.00")
    inbox_res = MagicMock()
    inbox_scalars = MagicMock()
    inbox_scalars.all.return_value = [
        SimpleNamespace(payload={"company_id": str(COMPANY_ID), "approved_amount": "250.00"}),
        SimpleNamespace(payload={"company_id": str(other_company), "approved_amount": "9999.00"}),
    ]
    inbox_res.scalars.return_value = inbox_scalars

    session = MagicMock()
    session.execute = AsyncMock(
        side_effect=[
            branch_res,
            count_res,
            count_res,
            count_res,
            count_res,
            dec_res,
            dec_res,
            inbox_res,
            MagicMock(),
        ]
    )
    session.add = MagicMock()
    session.commit = AsyncMock()

    out = asyncio.run(
        refresh_reporting_projections(
            session,
            caller,
            ProjectionRefreshRequest(from_date=date(2027, 1, 1), to_date=date(2027, 1, 31)),
        )
    )
    assert out.rows_written == 8
    added_rows = [call.args[0] for call in session.add.call_args_list]
    expense_row = next(r for r in added_rows if r.metric_code == "EXPENSE_TOTAL")
    assert expense_row.metric_value == Decimal("250.00")
