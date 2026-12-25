"""Tests for Module H7 — Payroll, Statutory Calculators, SoD Finalisation & FMS Boundary."""

from decimal import Decimal
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from pydantic import ValidationError as PydanticValidationError

from app.core.auth import CallerIdentity
from app.core.errors import ForbiddenError, ValidationAppError
from app.pdp.engine import ResourceContext, evaluate_policy
from app.schemas.payroll import EmployeeSalaryAssignRequest, FmsEventIngestRequest
from app.services.payroll import (
    assert_finaliser_allowed,
    compute_prorated_gross,
    compute_variance_pct,
    ingest_fms_event,
)
from app.services.payroll.calculator import _sum_pending_fms_reimbursements
from app.services.statutory import (
    calculate_esi,
    calculate_lwf,
    calculate_monthly_tds,
    calculate_pf,
    calculate_professional_tax,
)

COMPANY_ID = uuid4()
BRANCH_A = uuid4()


def test_salary_assignment_rejects_negative_ctc() -> None:
    with pytest.raises(PydanticValidationError):
        EmployeeSalaryAssignRequest(
            employee_id=uuid4(),
            salary_structure_id=uuid4(),
            annual_ctc=Decimal("-100.00"),
            valid_from="2027-01-01",  # type: ignore[arg-type]
            approved_by_user_id=uuid4(),
        )


def test_statutory_calculators_return_decimal_and_basis_snapshots() -> None:
    # PF capped at 15,000 basic ceiling -> 1,800.00
    pf_amt, pf_basis = calculate_pf(Decimal("30000.00"), {"enabled": True})
    assert pf_amt == Decimal("1800.00")
    assert pf_basis["scheme"] == "PF"

    # ESI eligible <= 21,000 full-month gross -> 0.75% of 18,000 = 135.00
    esi_amt, esi_basis = calculate_esi(Decimal("18000.00"), Decimal("18000.00"), {"enabled": True})
    assert esi_amt == Decimal("135.00")
    assert esi_basis["eligible"] is True

    # PT, TDS, LWF
    pt_amt, _ = calculate_professional_tax(Decimal("45000.00"), state_code="TN", month=2, rule_json=None)
    assert pt_amt == Decimal("208.00")

    tds_amt, tds_basis = calculate_monthly_tds(Decimal("1800000.00"), None)
    assert tds_amt > Decimal("0.00")
    assert tds_basis["scheme"] == "TDS"

    lwf_amt, _ = calculate_lwf(Decimal("25000.00"), {"enabled": True, "employee_contribution": "20.00"})
    assert lwf_amt == Decimal("20.00")


def test_proration_and_variance_note_threshold() -> None:
    full_gross, prorated, paid_days = compute_prorated_gross(
        annual_ctc=Decimal("1200000.00"),
        total_period_days=30,
        lop_days=Decimal("3.0"),
    )
    assert full_gross == Decimal("100000.00")
    assert paid_days == Decimal("27.0")
    assert prorated == Decimal("90000.00")

    pct, note_req = compute_variance_pct(Decimal("115000.00"), Decimal("100000.00"))
    assert pct == Decimal("15.00")
    assert note_req is True


def test_payroll_finalise_enforces_sod_roles_and_mfa() -> None:
    preparer_id = uuid4()
    cfo = CallerIdentity(
        user_id=uuid4(),
        company_id=COMPANY_ID,
        employee_id=uuid4(),
        roles=("CFO",),
        mfa_verified=True,
    )
    assert_finaliser_allowed(caller=cfo, prepared_by_user_id=preparer_id)

    # Preparer cannot finalise own run (SOD_VIOLATION)
    self_fin = CallerIdentity(
        user_id=preparer_id,
        company_id=COMPANY_ID,
        employee_id=uuid4(),
        roles=("FINANCIAL_ADMIN",),
        mfa_verified=True,
    )
    with pytest.raises(ForbiddenError, match="preparer"):
        assert_finaliser_allowed(caller=self_fin, prepared_by_user_id=preparer_id)

    # Missing MFA rejected
    cfo_no_mfa = CallerIdentity(
        user_id=uuid4(),
        company_id=COMPANY_ID,
        employee_id=uuid4(),
        roles=("CFO",),
        mfa_verified=False,
    )
    with pytest.raises(ForbiddenError, match="MFA"):
        assert_finaliser_allowed(caller=cfo_no_mfa, prepared_by_user_id=preparer_id)

    # HR Admin, Branch Manager, and AFO denied finalisation via both PDP & service
    for role in ("HR_ADMIN", "BRANCH_MANAGER", "ASSOCIATE_FINANCE_OFFICER"):
        caller = CallerIdentity(
            user_id=uuid4(),
            company_id=COMPANY_ID,
            employee_id=uuid4(),
            roles=(role,),
            assigned_branch_ids=(BRANCH_A,),
            mfa_verified=True,
        )
        verdict = evaluate_policy(
            caller,
            ResourceContext(
                resource_type="PAYROLL_RUN",
                company_id=COMPANY_ID,
                sensitivity_class="RESTRICTED_PAYROLL",
                branch_id=BRANCH_A,
            ),
            "payroll.finalize",
            channel="API",
            purpose="Close payroll",
        )
        assert verdict.decision == "DENY"
        with pytest.raises(ForbiddenError):
            assert_finaliser_allowed(caller=caller, prepared_by_user_id=preparer_id)


@pytest.mark.asyncio
async def test_ingest_fms_event_deduplicates_duplicate_message_ids() -> None:
    session = AsyncMock()
    session.execute = AsyncMock(
        return_value=type("R", (), {"scalar_one_or_none": lambda self: "msg-dup-1"})()
    )
    payload = FmsEventIngestRequest(
        message_id="msg-dup-1",
        event_type="SalaryPaymentCompleted",
        correlation_id="corr-dup-1",
        payload={"payroll_run_id": str(uuid4())},
    )
    res = await ingest_fms_event(session, payload)
    assert res == {"status": "DUPLICATE_IGNORED", "message_id": "msg-dup-1"}


@pytest.mark.asyncio
async def test_ingest_fms_event_rejects_malformed_run_uuid_with_422_app_error() -> None:
    session = AsyncMock()
    session.execute = AsyncMock(
        return_value=type("R", (), {"scalar_one_or_none": lambda self: None})()
    )
    payload = FmsEventIngestRequest(
        message_id="msg-bad-uuid-1",
        event_type="SalaryPaymentCompleted",
        correlation_id="corr-bad-uuid",
        payload={"payroll_run_id": "not-a-valid-uuid"},
    )
    with pytest.raises(ValidationAppError, match="payroll_run_id"):
        await ingest_fms_event(session, payload)


@pytest.mark.asyncio
async def test_fms_reimbursement_rejects_malformed_decimal_amount_with_422_app_error() -> None:
    emp_id = uuid4()
    bad_event = type(
        "E",
        (),
        {"payload": {"employee_id": str(emp_id), "reimbursement_route": "PAYROLL", "approved_amount": "NaN-bad"}},
    )()
    fake_scalars = type("S", (), {"all": lambda self: [bad_event]})()
    session = AsyncMock()
    session.execute = AsyncMock(return_value=type("R", (), {"scalars": lambda self: fake_scalars})())

    with pytest.raises(ValidationAppError, match="approved_amount"):
        await _sum_pending_fms_reimbursements(session, emp_id)
