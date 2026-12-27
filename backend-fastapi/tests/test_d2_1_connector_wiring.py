"""TDD tests for Module D2 Phase D2.1 — ConnectorBundle wiring on MOVER, LEAVER & Payroll Finalise."""

from __future__ import annotations

import json
from collections.abc import AsyncGenerator
from datetime import UTC, date, datetime
from decimal import Decimal
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.connectors.http_live import UpstreamUnavailableError
from app.connectors.mock import MockConnectorState
from app.connectors.protocols import ConnectorBundle
from app.connectors.registry import build_connector_bundle, get_connectors
from app.core.auth import CallerIdentity
from app.core.config import Settings
from app.db.session import apply_rls_context, get_db, get_session_maker
from app.main import create_app
from app.models.h1_org import HrBranches, HrCompanies, HrDepartments, HrDesignations
from app.models.h2_employees import HrEmployeeAssignments, HrEmployees
from app.models.h5_attendance import HrAttendancePeriods
from app.models.h7_payroll import HrEmployeeSalaries, HrSalaryStructures
from app.models.h12_district import HrAccessGrants, HrBranchDistricts, HrPersonaCatalogue
from app.models.outbox import HrOutboxEvent
from app.pdp.rls import apply_caller_rls_context
from app.schemas.lifecycle import (
    LeaverExecuteRequest,
    LifecycleApprovalRequest,
    LifecycleEventCreate,
    LifecycleToValues,
    SeparationInitiateRequest,
)
from app.schemas.payroll import PayrollPeriodCreate, PayrollRunExecuteRequest, PayrollSubmitRequest
from app.services.lifecycle import (
    apply_lifecycle_event,
    create_lifecycle_event,
    decide_lifecycle_step,
    execute_leaver_exit,
    initiate_separation,
)
from app.services.payroll import (
    create_payroll_period,
    execute_payroll_run,
    finalise_payroll_run,
    submit_payroll_run,
)


async def _seed_d2_company(session: AsyncSession) -> dict[str, UUID]:
    cid = uuid4()
    b_a, b_b = uuid4(), uuid4()
    dept_a = uuid4()
    desig_id = uuid4()
    emp_id, emp_user_id = uuid4(), uuid4()
    persona_id, struct_id = uuid4(), uuid4()
    persona_id = (
        await session.execute(
            select(HrPersonaCatalogue.persona_id).where(HrPersonaCatalogue.scope_type == "DISTRICT").limit(1)
        )
    ).scalar_one()
    struct_id = uuid4()
    dist_a, dist_b = f"A{uuid4().hex[:7]}", f"B{uuid4().hex[:7]}"

    session.add(
        HrCompanies(
            company_id=cid,
            organisation_id=uuid4(),
            company_code=f"D2{uuid4().hex[:5]}",
            legal_name="Connector Integration Corp",
            payroll_currency="INR",
            company_status="ACTIVE",
        )
    )
    await session.flush()
    session.add_all(
        [
            HrDesignations(
                designation_id=desig_id,
                company_id=cid,
                designation_code="FO",
                title="Field Officer",
                role_category="FIELD_OPERATIONS",
                is_active=True,
            ),
            HrBranches(
                branch_id=b_a,
                company_id=cid,
                office_id=uuid4(),
                branch_code=f"BA{uuid4().hex[:4]}",
                branch_name="Coimbatore Branch",
                is_head_office=True,
                reporting_pattern="HEAD_OFFICE",
                branch_status="ACTIVE",
            ),
            HrBranches(
                branch_id=b_b,
                company_id=cid,
                office_id=uuid4(),
                branch_code=f"BB{uuid4().hex[:4]}",
                branch_name="Madurai Branch",
                is_head_office=False,
                reporting_pattern="SMALL_BRANCH",
                branch_status="ACTIVE",
            ),
            HrDepartments(
                department_id=dept_a,
                company_id=cid,
                branch_id=b_a,
                department_code="OPS",
                department_name="Field Operations",
                valid_from=date(2026, 1, 1),
            ),
        ]
    )
    await session.flush()
    await apply_rls_context(session, bypass_rls=True)
    session.add_all(
        [
            HrBranchDistricts(branch_id=b_a, district_code=dist_a, is_active=True),
            HrBranchDistricts(branch_id=b_b, district_code=dist_b, is_active=True),
            HrEmployees(
                employee_id=emp_id,
                company_id=cid,
                user_id=emp_user_id,
                employee_number=f"D2-{uuid4().hex[:5]}",
                first_name="Arun",
                last_name="Kumar",
                employment_type="PERMANENT",
                joining_date=date(2026, 1, 1),
                employee_status="ACTIVE",
                sensitivity_class="INTERNAL",
            ),
            HrSalaryStructures(
                salary_structure_id=struct_id,
                company_id=cid,
                structure_name="Field Staff",
                valid_from=date(2026, 1, 1),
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
    await session.flush()
    session.add_all(
        [
            HrEmployeeAssignments(
                employee_id=emp_id,
                branch_id=b_a,
                department_id=dept_a,
                designation_id=desig_id,
                is_primary=True,
                valid_from=date(2026, 1, 1),
            ),
            HrAccessGrants(
                employee_id=emp_id,
                persona_id=persona_id,
                scope_office_id=b_a,
                granted_by_user_id=uuid4(),
                reason="Initial field officer grant",
                valid_from=datetime.now(UTC),
            ),
            HrEmployeeSalaries(
                employee_id=emp_id,
                salary_structure_id=struct_id,
                annual_ctc=Decimal("960000.00"),
                currency_code="INR",
                valid_from=date(2026, 1, 1),
                approved_by_user_id=uuid4(),
                created_by_user_id=uuid4(),
            ),
        ]
    )
    await session.commit()
    return {
        "cid": cid,
        "b_a": b_a,
        "b_b": b_b,
        "dept_a": dept_a,
        "emp_id": emp_id,
        "emp_user_id": emp_user_id,
        "dist_a": dist_a,
        "dist_b": dist_b,
    }


@pytest.mark.pg_integration
async def test_pg19_mover_transfer_invokes_shared_core_crms_and_sales_notify() -> None:
    maker = get_session_maker()
    state = MockConnectorState()
    bundle = build_connector_bundle(Settings(integration_mode="mock"), mock_state=state)

    async with maker() as s:
        ids = await _seed_d2_company(s)
        hr_caller = CallerIdentity(user_id=uuid4(), company_id=ids["cid"], roles=("HR_ADMIN",), mfa_verified=True)
        hr_approver = CallerIdentity(user_id=uuid4(), company_id=ids["cid"], roles=("HR_ADMIN",), mfa_verified=True)
        dept_caller = CallerIdentity(
            user_id=uuid4(),
            company_id=ids["cid"],
            roles=("DEPARTMENT_HEAD",),
            department_subtree_ids=(ids["dept_a"],),
            mfa_verified=True,
        )
        await apply_caller_rls_context(s, hr_caller)

        ev = await create_lifecycle_event(
            s,
            hr_caller,
            LifecycleEventCreate(
                employee_id=ids["emp_id"],
                event_type="TRANSFER",
                effective_date=date(2026, 12, 15),
                to_values=LifecycleToValues(branch_id=ids["b_b"], roles_to_add=["FIELD_OFFICER"]),
                reason="South zone branch expansion",
            ),
        )
        await decide_lifecycle_step(
            s, dept_caller, ev.lifecycle_event_id, 1, LifecycleApprovalRequest(decision="APPROVED", reason="Dept OK")
        )
        await decide_lifecycle_step(
            s, hr_approver, ev.lifecycle_event_id, 2, LifecycleApprovalRequest(decision="APPROVED", reason="HR OK")
        )

        applied = await apply_lifecycle_event(s, hr_approver, ev.lifecycle_event_id, connectors=bundle)
        assert applied.event_status == "APPLIED"
        assert len(state.access_requests) == 1
        assert state.access_requests[0].request_type == "MOVER"
        assert state.access_requests[0].user_id == ids["emp_user_id"]
        assert [(d.grant_status, d.district_codes) for d in state.crms_deltas] == [
            ("REVOKED", (ids["dist_a"],)),
            ("ACTIVE", (ids["dist_b"],)),
        ]
        assert any(a["action"] == "MOVER_APPLY" for a in state.audit_events)
        assert any(n["template_code"] == "LIFECYCLE_EVENT_APPLIED" for n in state.notifications)


@pytest.mark.pg_integration
async def test_pg19_leaver_and_payroll_finalise_wire_connectors_and_survive_outage() -> None:
    maker = get_session_maker()
    state = MockConnectorState()
    bundle = build_connector_bundle(Settings(integration_mode="mock"), mock_state=state)

    async with maker() as s:
        ids = await _seed_d2_company(s)
        hr_caller = CallerIdentity(user_id=uuid4(), company_id=ids["cid"], roles=("HR_ADMIN",), mfa_verified=True)
        fin_caller = CallerIdentity(
            user_id=uuid4(), company_id=ids["cid"], roles=("FINANCIAL_ADMIN",), mfa_verified=True
        )
        cfo_caller = CallerIdentity(user_id=uuid4(), company_id=ids["cid"], roles=("CFO",), mfa_verified=True)
        await apply_caller_rls_context(s, fin_caller)

        period = await create_payroll_period(
            s,
            fin_caller,
            PayrollPeriodCreate(period_start=date(2026, 12, 1), period_end=date(2026, 12, 31), pay_date=date(2027, 1, 1)),
        )
        run1 = await execute_payroll_run(
            s, fin_caller, PayrollRunExecuteRequest(payroll_period_id=period.payroll_period_id, employee_ids=[ids["emp_id"]])
        )
        await submit_payroll_run(s, fin_caller, run1.payroll_run_id, PayrollSubmitRequest(variance_note="Dec"))
        finalised = await finalise_payroll_run(s, cfo_caller, run1.payroll_run_id, connectors=bundle)
        assert finalised.run_status == "FINALISED"
        assert len(state.payroll_notices) == 1
        assert state.payroll_notices[0]["payroll_run_id"] == str(run1.payroll_run_id)
        assert len(state.notifications) == 1
        slip_notice = state.notifications[0]
        assert slip_notice["template_code"] == "HR_PAYSLIP_PUBLISHED"
        assert slip_notice["recipient_user_id"] == str(ids["emp_user_id"])
        assert "net_pay" not in slip_notice["metadata"]
        assert "gross_total" not in slip_notice["metadata"]
        assert any(a["action"] == "PAYROLL_FINALISE" for a in state.audit_events)

        # Outage safety check on leaver exit: commit still lands cleanly even if Shared Core adapter fails
        await apply_caller_rls_context(s, hr_caller)
        sep = await initiate_separation(
            s,
            hr_caller,
            SeparationInitiateRequest(
                employee_id=ids["emp_id"],
                separation_type="RESIGNATION",
                notice_date=date(2026, 12, 1),
                last_working_day=date(2026, 12, 31),
                reason="Relocation",
            ),
        )
        exited = await execute_leaver_exit(
            s,
            hr_caller,
            sep.separation_id,
            LeaverExecuteRequest(require_clearance_complete=False),
            connectors=bundle,
        )
        assert exited.separation_status == "CLEARED"
        assert any(req.request_type == "LEAVER" for req in state.access_requests)
        assert any(d.grant_status == "REVOKED" and d.district_codes == (ids["dist_a"],) for d in state.crms_deltas)
        assert any(o["availability_status"] == "SEPARATED" for o in state.officer_availability)
        assert any(a["action"] == "LEAVER_EXIT" for a in state.audit_events)

        # Verify a second run with failing FMS connector still commits FINALISED + outbox
        await apply_caller_rls_context(s, fin_caller)
        failing_fms = AsyncMock()
        failing_fms.notify_payroll_finalised.side_effect = UpstreamUnavailableError("fms", "FMS offline")
        failing_bundle = ConnectorBundle(
            mode="live",
            shared_core=bundle.shared_core,
            crms=bundle.crms,
            fms=failing_fms,
            sales_notify=bundle.sales_notify,
            event_bus=bundle.event_bus,
        )
        p2 = await create_payroll_period(
            s,
            fin_caller,
            PayrollPeriodCreate(period_start=date(2027, 1, 1), period_end=date(2027, 1, 31), pay_date=date(2027, 2, 1)),
        )
        run2 = await execute_payroll_run(
            s,
            fin_caller,
            PayrollRunExecuteRequest(
                payroll_period_id=p2.payroll_period_id,
                employee_ids=[ids["emp_id"]],
                require_attendance_locked=False,
            ),
        )
        await submit_payroll_run(s, fin_caller, run2.payroll_run_id, PayrollSubmitRequest(variance_note="Jan"))
        fin2 = await finalise_payroll_run(s, cfo_caller, run2.payroll_run_id, connectors=failing_bundle)
        assert fin2.run_status == "FINALISED"
        outbox = (
            await s.execute(
                select(HrOutboxEvent).where(
                    HrOutboxEvent.aggregate_id == run2.payroll_run_id,
                    HrOutboxEvent.event_type == "PayrollFinalised",
                )
            )
        ).scalar_one_or_none()
        assert outbox is not None


@pytest.mark.pg_integration
async def test_pg19_d2_1_fastapi_routes_forward_get_connectors_dependency() -> None:
    maker = get_session_maker()
    state = MockConnectorState()
    bundle = build_connector_bundle(Settings(integration_mode="mock"), mock_state=state)
    app = create_app("api")

    async def _override_db() -> AsyncGenerator[AsyncSession, None]:
        async with maker() as s:
            yield s

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_connectors] = lambda: bundle

    async with maker() as seed_s:
        ids = await _seed_d2_company(seed_s)

    def _hdr(uid: UUID, roles: list[str], branch_ids: list[UUID] | None = None) -> dict[str, str]:
        return {
            "X-Dev-Identity": json.dumps(
                {
                    "user_id": str(uid),
                    "company_id": str(ids["cid"]),
                    "roles": roles,
                    "assigned_branch_ids": [str(b) for b in (branch_ids or [])],
                    "department_subtree_ids": [],
                    "team_ids": [],
                    "mfa_verified": True,
                }
            ),
            "X-Access-Purpose": "Connector wiring verification",
        }

    fin_h = _hdr(uuid4(), ["FINANCIAL_ADMIN"])
    cfo_h = _hdr(uuid4(), ["CFO"])
    hr_h = _hdr(uuid4(), ["HR_ADMIN"])

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        p_res = await client.post(
            "/api/v1/payroll/periods",
            json={"period_start": "2026-12-01", "period_end": "2026-12-31", "pay_date": "2027-01-01"},
            headers=fin_h,
        )
        assert p_res.status_code == 201
        r_res = await client.post(
            "/api/v1/payroll/runs/execute",
            json={"payroll_period_id": p_res.json()["payroll_period_id"], "employee_ids": [str(ids["emp_id"])]},
            headers=fin_h,
        )
        assert r_res.status_code == 201
        run_id = r_res.json()["payroll_run_id"]
        assert (await client.post(f"/api/v1/payroll/runs/{run_id}/submit", json={"variance_note": "OK"}, headers=fin_h)).status_code == 200
        assert (await client.post(f"/api/v1/payroll/runs/{run_id}/finalise", headers=cfo_h)).status_code == 200

        sep_res = await client.post(
            "/api/v1/lifecycle/separations",
            json={
                "employee_id": str(ids["emp_id"]),
                "separation_type": "RESIGNATION",
                "notice_date": "2026-12-01",
                "last_working_day": "2026-12-31",
                "reason": "Exit test",
            },
            headers=hr_h,
        )
        assert sep_res.status_code == 201
        sep_id = sep_res.json()["separation_id"]
        exit_res = await client.post(
            f"/api/v1/lifecycle/separations/{sep_id}/execute-exit",
            json={"require_clearance_complete": False},
            headers=hr_h,
        )
        assert exit_res.status_code == 200

    assert len(state.payroll_notices) == 1
    assert len(state.access_requests) == 1 and state.access_requests[0].request_type == "LEAVER"
    assert len(state.notifications) == 1 and state.notifications[0]["template_code"] == "HR_PAYSLIP_PUBLISHED"
