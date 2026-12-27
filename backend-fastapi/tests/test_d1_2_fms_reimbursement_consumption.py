"""TDD tests verifying FMS ExpenseApproved reimbursements pay out at most once (Phase D1.2)."""

from __future__ import annotations

from datetime import UTC, date, datetime
from decimal import Decimal
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.db.session import apply_rls_context, get_session_maker
from app.models.h1_org import HrBranches, HrCompanies, HrDesignations
from app.models.h2_employees import HrEmployeeAssignments, HrEmployees
from app.models.h5_attendance import HrAttendancePeriods
from app.models.h7_payroll import (
    HrEmployeeSalaries,
    HrPayrollResultLines,
    HrPayrollResults,
    HrSalaryComponents,
    HrSalaryStructures,
)
from app.models.outbox import HrInboxEventConsumption
from app.pdp.rls import apply_caller_rls_context
from app.schemas.payroll import (
    FmsEventIngestRequest,
    PayrollPeriodCreate,
    PayrollRunExecuteRequest,
    PayrollSubmitRequest,
)
from app.schemas.reporting import ProjectionRefreshRequest
from app.services.payroll import (
    create_payroll_period,
    execute_payroll_run,
    finalise_payroll_run,
    ingest_fms_event,
    submit_payroll_run,
)
from app.services.reporting.refresh_exports import refresh_reporting_projections


async def _seed_payroll_fms_company(session: AsyncSession) -> tuple[UUID, UUID, UUID]:
    cid, br_id, desig_id, emp_id = uuid4(), uuid4(), uuid4(), uuid4()
    struct_id = uuid4()
    session.add(
        HrCompanies(
            company_id=cid,
            organisation_id=uuid4(),
            company_code=f"F{uuid4().hex[:6]}",
            legal_name="FMS Single Payout Corp",
            payroll_currency="INR",
            company_status="ACTIVE",
        )
    )
    await session.flush()
    session.add(
        HrDesignations(
            designation_id=desig_id,
            company_id=cid,
            designation_code="STAFF",
            title="Staff",
            role_category="BRANCH_FUNCTIONAL",
            is_active=True,
        )
    )
    session.add(
        HrBranches(
            branch_id=br_id,
            company_id=cid,
            office_id=uuid4(),
            branch_code=f"B{uuid4().hex[:5]}",
            branch_name="Chennai FMS Branch",
            is_head_office=True,
            reporting_pattern="HEAD_OFFICE",
            branch_status="ACTIVE",
        )
    )
    await apply_rls_context(session, bypass_rls=True)
    session.add(
        HrEmployees(
            employee_id=emp_id,
            company_id=cid,
            employee_number=f"FMS-{uuid4().hex[:5]}",
            first_name="Divya",
            last_name="Rao",
            employment_type="PERMANENT",
            joining_date=date(2026, 1, 1),
            employee_status="ACTIVE",
            sensitivity_class="INTERNAL",
        )
    )
    await session.flush()
    session.add(
        HrEmployeeAssignments(
            employee_id=emp_id,
            branch_id=br_id,
            designation_id=desig_id,
            is_primary=True,
            valid_from=date(2026, 1, 1),
        )
    )
    session.add(
        HrSalaryStructures(
            salary_structure_id=struct_id,
            company_id=cid,
            structure_name="Standard CTC",
            valid_from=date(2026, 1, 1),
        )
    )
    await session.flush()
    session.add(
        HrEmployeeSalaries(
            employee_id=emp_id,
            salary_structure_id=struct_id,
            annual_ctc=Decimal("1200000.00"),
            currency_code="INR",
            valid_from=date(2026, 1, 1),
            approved_by_user_id=uuid4(),
            created_by_user_id=uuid4(),
        )
    )
    session.add_all(
        [
            HrAttendancePeriods(
                company_id=cid,
                period_start=date(2026, 11, 1),
                period_end=date(2026, 11, 30),
                locked_at=datetime.now(UTC),
                locked_by_user_id=uuid4(),
            ),
            HrAttendancePeriods(
                company_id=cid,
                period_start=date(2026, 12, 1),
                period_end=date(2026, 12, 31),
                locked_at=datetime.now(UTC),
                locked_by_user_id=uuid4(),
            ),
        ]
    )
    await session.commit()
    return cid, br_id, emp_id


@pytest.mark.pg_integration
async def test_pg19_fms_expense_approved_paid_once_across_payroll_runs_and_kept_for_reporting() -> None:
    maker = get_session_maker()
    preparer_id, finaliser_id = uuid4(), uuid4()

    async with maker() as s:
        cid, br_id, emp_id = await _seed_payroll_fms_company(s)
        prep_caller = CallerIdentity(
            user_id=preparer_id,
            company_id=cid,
            roles=("HR_ADMIN",),
            assigned_branch_ids=(br_id,),
            mfa_verified=True,
        )
        fin_caller = CallerIdentity(
            user_id=finaliser_id,
            company_id=cid,
            roles=("CFO",),
            mfa_verified=True,
        )
        await apply_caller_rls_context(s, prep_caller)

        msg_id = f"fms-exp-{uuid4().hex[:8]}"
        await ingest_fms_event(
            s,
            FmsEventIngestRequest(
                message_id=msg_id,
                event_type="ExpenseApproved",
                correlation_id="corr-exp-1",
                payload={
                    "company_id": str(cid),
                    "employee_id": str(emp_id),
                    "reimbursement_route": "PAYROLL",
                    "approved_amount": "1200.00",
                },
            ),
        )

        p1 = await create_payroll_period(
            s,
            prep_caller,
            PayrollPeriodCreate(period_start=date(2026, 11, 1), period_end=date(2026, 11, 30), pay_date=date(2026, 12, 1)),
        )
        run1 = await execute_payroll_run(
            s,
            prep_caller,
            PayrollRunExecuteRequest(payroll_period_id=p1.payroll_period_id, employee_ids=[emp_id]),
        )
        assert run1.gross_total == Decimal("101200.00")
        r1_reimb_lines = (
            await s.execute(
                select(HrPayrollResultLines)
                .join(HrPayrollResults, HrPayrollResults.payroll_result_id == HrPayrollResultLines.payroll_result_id)
                .join(HrSalaryComponents, HrSalaryComponents.component_id == HrPayrollResultLines.component_id)
                .where(
                    HrPayrollResults.payroll_run_id == run1.payroll_run_id,
                    HrSalaryComponents.component_code == "FMS_REIMB",
                )
            )
        ).scalars().all()
        assert len(r1_reimb_lines) == 1
        assert r1_reimb_lines[0].amount == Decimal("1200.00")
        assert r1_reimb_lines[0].calculation_basis == {"source": "ExpenseApproved", "message_ids": [msg_id]}

        consumptions = (
            await s.execute(
                select(HrInboxEventConsumption).where(HrInboxEventConsumption.message_id == msg_id)
            )
        ).scalars().all()
        assert len(consumptions) == 1
        assert consumptions[0].payroll_run_id == run1.payroll_run_id
        assert consumptions[0].consumer_name == "PAYROLL_EXPENSE_REIMB"

        await submit_payroll_run(s, prep_caller, run1.payroll_run_id, PayrollSubmitRequest(variance_note="Initial"))
        await finalise_payroll_run(s, fin_caller, run1.payroll_run_id)

        p2 = await create_payroll_period(
            s,
            prep_caller,
            PayrollPeriodCreate(period_start=date(2026, 12, 1), period_end=date(2026, 12, 31), pay_date=date(2027, 1, 1)),
        )
        run2 = await execute_payroll_run(
            s,
            prep_caller,
            PayrollRunExecuteRequest(payroll_period_id=p2.payroll_period_id, employee_ids=[emp_id]),
        )
        # Second payroll run MUST NOT pay the same ExpenseApproved reimbursement a second time!
        assert run2.gross_total == Decimal("100000.00")

        r2_reimb_lines = (
            await s.execute(
                select(HrPayrollResultLines)
                .join(HrPayrollResults, HrPayrollResults.payroll_result_id == HrPayrollResultLines.payroll_result_id)
                .join(HrSalaryComponents, HrSalaryComponents.component_id == HrPayrollResultLines.component_id)
                .where(
                    HrPayrollResults.payroll_run_id == run2.payroll_run_id,
                    HrSalaryComponents.component_code == "FMS_REIMB",
                )
            )
        ).scalars().all()
        assert r2_reimb_lines == []

        proj = await refresh_reporting_projections(
            s,
            fin_caller,
            ProjectionRefreshRequest(from_date=date(2026, 11, 1), to_date=date(2026, 12, 31)),
        )
        assert "EXPENSE_TOTAL" in proj.metrics_refreshed


@pytest.mark.pg_integration
async def test_pg19_fms_expense_company_isolation_and_unique_consumption_guard() -> None:
    maker = get_session_maker()
    preparer_id = uuid4()

    async with maker() as s:
        cid, br_id, emp_id = await _seed_payroll_fms_company(s)
        prep_caller = CallerIdentity(
            user_id=preparer_id,
            company_id=cid,
            roles=("HR_ADMIN",),
            assigned_branch_ids=(br_id,),
            mfa_verified=True,
        )
        await apply_caller_rls_context(s, prep_caller)

        cross_tenant_msg = f"fms-cross-{uuid4().hex[:8]}"
        direct_bank_msg = f"fms-bank-{uuid4().hex[:8]}"
        valid_msg = f"fms-valid-{uuid4().hex[:8]}"

        for msg_id, payload in (
            (
                cross_tenant_msg,
                {
                    "company_id": str(uuid4()),
                    "employee_id": str(emp_id),
                    "reimbursement_route": "PAYROLL",
                    "approved_amount": "500.00",
                },
            ),
            (
                direct_bank_msg,
                {
                    "company_id": str(cid),
                    "employee_id": str(emp_id),
                    "reimbursement_route": "DIRECT_BANK",
                    "approved_amount": "900.00",
                },
            ),
            (
                valid_msg,
                {
                    "company_id": str(cid),
                    "employee_id": str(emp_id),
                    "reimbursement_route": "PAYROLL",
                    "approved_amount": "750.50",
                },
            ),
        ):
            await ingest_fms_event(
                s,
                FmsEventIngestRequest(
                    message_id=msg_id,
                    event_type="ExpenseApproved",
                    correlation_id=f"corr-{msg_id}",
                    payload=payload,
                ),
            )

        period = await create_payroll_period(
            s,
            prep_caller,
            PayrollPeriodCreate(period_start=date(2026, 11, 1), period_end=date(2026, 11, 30), pay_date=date(2026, 12, 1)),
        )
        run = await execute_payroll_run(
            s,
            prep_caller,
            PayrollRunExecuteRequest(payroll_period_id=period.payroll_period_id, employee_ids=[emp_id]),
        )
        assert run.gross_total == Decimal("100750.50")

        cross_rows = (
            await s.execute(
                select(HrInboxEventConsumption).where(HrInboxEventConsumption.message_id == cross_tenant_msg)
            )
        ).scalars().all()
        assert cross_rows == []

        with pytest.raises(IntegrityError):
            s.add(
                HrInboxEventConsumption(
                    message_id=valid_msg,
                    consumer_name="PAYROLL_EXPENSE_REIMB",
                    company_id=cid,
                    payroll_run_id=run.payroll_run_id,
                )
            )
            await s.flush()
        await s.rollback()
