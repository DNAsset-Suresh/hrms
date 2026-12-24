"""Tests for Module H11 (Reporting Projections, group_size >= 5 Suppression & Exports)."""

from datetime import date
from decimal import Decimal
from types import SimpleNamespace
from uuid import uuid4

import pytest
from pydantic import ValidationError as PydanticValidationError

from app.core.auth import CallerIdentity
from app.core.errors import ForbiddenError
from app.schemas.reporting import ExportJobCreate, ReportingQueryRequest
from app.services.reporting import _assert_metric_allowed, filter_and_suppress_projections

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
        _assert_metric_allowed(coo, "PAYROLL_COST")

    _assert_metric_allowed(cfo, "PAYROLL_COST")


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
