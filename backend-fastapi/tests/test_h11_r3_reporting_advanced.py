"""Tests for Module H11 (R3 Advanced Analytics, Combined-Filter Suppression & Rollups)."""

from decimal import Decimal
from types import SimpleNamespace
from uuid import uuid4

import pytest

from app.core.auth import CallerIdentity
from app.core.errors import ForbiddenError
from app.services.reporting import (
    _assert_metric_allowed,
    aggregate_executive_metrics,
    assert_dimensions_permitted_for_caller,
)

COMPANY_ID = uuid4()


def test_combined_filter_rollup_suppresses_cells_below_5() -> None:
    rows = [
        SimpleNamespace(metric_code="HEADCOUNT", group_size=2, metric_value=Decimal("2")),
        SimpleNamespace(metric_code="HEADCOUNT", group_size=2, metric_value=Decimal("2")),
        SimpleNamespace(metric_code="VACANCIES", group_size=6, metric_value=Decimal("3")),
    ]

    summaries, suppressed_count = aggregate_executive_metrics(rows)
    by_code = {s.metric_code: s for s in summaries}

    assert suppressed_count == 1
    assert by_code["HEADCOUNT"].suppressed is True
    assert by_code["HEADCOUNT"].total_value is None
    assert by_code["HEADCOUNT"].total_group_size == 4

    assert by_code["VACANCIES"].suppressed is False
    assert by_code["VACANCIES"].total_value == Decimal("3")


def test_board_granular_dimension_and_cto_finance_metrics_denied() -> None:
    board = CallerIdentity(user_id=uuid4(), company_id=COMPANY_ID, roles=("BOARD_MEMBER",))
    cto = CallerIdentity(user_id=uuid4(), company_id=COMPANY_ID, roles=("CTO",))
    cfo = CallerIdentity(
        user_id=uuid4(),
        company_id=COMPANY_ID,
        roles=("CFO",),
        mfa_verified=True,
    )

    with pytest.raises(ForbiddenError, match="Consolidated Board"):
        assert_dimensions_permitted_for_caller(board, ["branch", "designation"])

    assert_dimensions_permitted_for_caller(board, ["company", "branch"])

    with pytest.raises(ForbiddenError, match="CTO role"):
        _assert_metric_allowed(cto, "EXPENSE_TOTAL")

    _assert_metric_allowed(cfo, "PAYROLL_COST")
