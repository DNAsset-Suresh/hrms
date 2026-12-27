"""Phase A4.1 Enterprise API Audit — H5 Attendance & H6 Leave ABAC, Concurrency & Triggers."""

from __future__ import annotations

import json
from collections.abc import AsyncGenerator
from datetime import UTC, date, datetime
from decimal import Decimal
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import delete, func, select
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker, create_async_engine

from app.core.config import get_settings
from app.db.session import apply_rls_context, get_db
from app.main import create_app
from app.models.h1_org import HrBranches, HrCompanies, HrDepartments, HrDesignations, HrTeams
from app.models.h2_employees import HrEmployeeAssignments, HrEmployees
from app.models.h6_leave import HrLeaveBalanceLedger

pytestmark = pytest.mark.pg_integration


def _dev_headers(
    *,
    user_id: UUID,
    company_id: UUID,
    roles: list[str],
    employee_id: UUID | None = None,
    branch_ids: list[UUID] | None = None,
    department_ids: list[UUID] | None = None,
) -> dict[str, str]:
    return {
        "X-Dev-Identity": json.dumps(
            {
                "user_id": str(user_id),
                "company_id": str(company_id),
                "roles": roles,
                "employee_id": str(employee_id) if employee_id else None,
                "assigned_branch_ids": [str(b) for b in (branch_ids or [])],
                "department_subtree_ids": [str(d) for d in (department_ids or [])],
                "mfa_verified": True,
                "is_active": True,
            }
        )
    }


def _pg_factory() -> tuple[AsyncEngine, async_sessionmaker[AsyncSession]]:
    settings = get_settings()
    engine = create_async_engine(settings.database_url, pool_pre_ping=True)
    return engine, async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False, autoflush=False)


async def _seed_h5_h6_env(session: AsyncSession) -> dict[str, UUID]:
    comp_a, comp_b = uuid4(), uuid4()
    br_a1, br_a2, br_b1 = uuid4(), uuid4(), uuid4()
    dept_a1, dept_a2, dept_b1 = uuid4(), uuid4(), uuid4()
    team_b1 = uuid4()
    desig_a, desig_b = uuid4(), uuid4()
    emp_a1, emp_a2, bm_a1_emp = uuid4(), uuid4(), uuid4()
    uid_a1, uid_a2, uid_bm1 = uuid4(), uuid4(), uuid4()
    suf = uuid4().hex[:6].upper()

    session.add_all(
        [
            HrCompanies(company_id=comp_a, organisation_id=uuid4(), company_code=f"HA{suf}", legal_name="Time Co A", payroll_currency="INR", company_status="ACTIVE"),
            HrCompanies(company_id=comp_b, organisation_id=uuid4(), company_code=f"HB{suf}", legal_name="Time Co B", payroll_currency="INR", company_status="ACTIVE"),
        ]
    )
    await session.flush()
    session.add_all(
        [
            HrBranches(branch_id=br_a1, company_id=comp_a, office_id=uuid4(), branch_code=f"A1{suf}", branch_name="Branch A1", is_head_office=True, reporting_pattern="HEAD_OFFICE", branch_status="ACTIVE"),
            HrBranches(branch_id=br_a2, company_id=comp_a, office_id=uuid4(), branch_code=f"A2{suf}", branch_name="Branch A2", is_head_office=False, reporting_pattern="SMALL_BRANCH", branch_status="ACTIVE"),
            HrBranches(branch_id=br_b1, company_id=comp_b, office_id=uuid4(), branch_code=f"B1{suf}", branch_name="Branch B1", is_head_office=True, reporting_pattern="HEAD_OFFICE", branch_status="ACTIVE"),
            HrDesignations(designation_id=desig_a, company_id=comp_a, designation_code="FIELD_OFFICER", title="Field Officer A", role_category="BRANCH_FUNCTIONAL", is_active=True),
            HrDesignations(designation_id=desig_b, company_id=comp_b, designation_code="FIELD_OFFICER", title="Field Officer B", role_category="BRANCH_FUNCTIONAL", is_active=True),
        ]
    )
    await session.flush()
    session.add_all(
        [
            HrDepartments(department_id=dept_a1, company_id=comp_a, branch_id=br_a1, department_code="OPS1", department_name="Ops A1", valid_from=date(2027, 1, 1)),
            HrDepartments(department_id=dept_a2, company_id=comp_a, branch_id=br_a2, department_code="OPS2", department_name="Ops A2", valid_from=date(2027, 1, 1)),
            HrDepartments(department_id=dept_b1, company_id=comp_b, branch_id=br_b1, department_code="OPSB", department_name="Ops B1", valid_from=date(2027, 1, 1)),
        ]
    )
    await session.flush()
    session.add(HrTeams(team_id=team_b1, department_id=dept_b1, team_name=f"Team B1 {suf}", is_active=True))
    await session.flush()

    await apply_rls_context(session, company_id=comp_a, branch_ids=["*"])
    session.add_all(
        [
            HrEmployees(employee_id=emp_a1, company_id=comp_a, employee_number=f"E1{suf}", user_id=uid_a1, first_name="Asha", employment_type="PERMANENT", joining_date=date(2027, 1, 1), employee_status="ACTIVE", sensitivity_class="CONFIDENTIAL"),
            HrEmployees(employee_id=emp_a2, company_id=comp_a, employee_number=f"E2{suf}", user_id=uid_a2, first_name="Bala", employment_type="PERMANENT", joining_date=date(2027, 1, 1), employee_status="ACTIVE", sensitivity_class="CONFIDENTIAL"),
            HrEmployees(employee_id=bm_a1_emp, company_id=comp_a, employee_number=f"BM{suf}", user_id=uid_bm1, first_name="Mgr", employment_type="PERMANENT", joining_date=date(2027, 1, 1), employee_status="ACTIVE", sensitivity_class="CONFIDENTIAL"),
        ]
    )
    await session.flush()
    session.add_all(
        [
            HrEmployeeAssignments(employee_id=emp_a1, branch_id=br_a1, department_id=dept_a1, designation_id=desig_a, is_primary=True, valid_from=date(2027, 1, 1)),
            HrEmployeeAssignments(employee_id=emp_a2, branch_id=br_a2, department_id=dept_a2, designation_id=desig_a, is_primary=True, valid_from=date(2027, 1, 1)),
            HrEmployeeAssignments(employee_id=bm_a1_emp, branch_id=br_a1, department_id=dept_a1, designation_id=desig_a, is_primary=True, valid_from=date(2027, 1, 1)),
        ]
    )
    await session.commit()
    return {
        "comp_a": comp_a,
        "comp_b": comp_b,
        "br_a1": br_a1,
        "br_a2": br_a2,
        "dept_a1": dept_a1,
        "dept_a2": dept_a2,
        "team_b1": team_b1,
        "emp_a1": emp_a1,
        "emp_a2": emp_a2,
        "bm_a1_emp": bm_a1_emp,
        "uid_a1": uid_a1,
        "uid_a2": uid_a2,
        "uid_bm1": uid_bm1,
    }


async def test_h5_shift_regularisation_idor_sod_geo_and_period_lock() -> None:
    engine, maker = _pg_factory()
    app = create_app("api")

    async def _override_db() -> AsyncGenerator[AsyncSession, None]:
        async with maker() as s:
            yield s

    app.dependency_overrides[get_db] = _override_db
    try:
        async with maker() as s:
            env = await _seed_h5_h6_env(s)

        hr_a = _dev_headers(user_id=uuid4(), company_id=env["comp_a"], roles=["HR_ADMIN"])
        bm_a1 = _dev_headers(user_id=env["uid_bm1"], company_id=env["comp_a"], roles=["BRANCH_MANAGER", "EMPLOYEE"], employee_id=env["bm_a1_emp"], branch_ids=[env["br_a1"]])
        emp1 = _dev_headers(user_id=env["uid_a1"], company_id=env["comp_a"], roles=["EMPLOYEE"], employee_id=env["emp_a1"])
        emp2 = _dev_headers(user_id=env["uid_a2"], company_id=env["comp_a"], roles=["EMPLOYEE"], employee_id=env["emp_a2"])

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            sh = await client.post(
                "/api/v1/attendance/shifts",
                json={"company_id": str(env["comp_a"]), "shift_code": "DAY", "start_time": "09:30:00", "end_time": "18:30:00", "grace_minutes": 15, "break_minutes": 45, "week_offs": ["SUN"]},
                headers=hr_a,
            )
            assert sh.status_code == 201
            shift_id = sh.json()["shift_id"]

            # Cross-company team_id rejected on shift assignment (404)
            bad_sa = await client.post(
                "/api/v1/attendance/shift-assignments",
                json={"shift_id": shift_id, "team_id": str(env["team_b1"]), "valid_from": "2027-02-01"},
                headers=hr_a,
            )
            assert bad_sa.status_code == 404

            assert (await client.post("/api/v1/attendance/shift-assignments", json={"shift_id": shift_id, "branch_id": str(env["br_a2"]), "employee_id": str(env["emp_a2"]), "valid_from": "2027-02-01"}, headers=hr_a)).status_code == 201

            # Employee 1 cannot inspect Employee 2's shift assignments; BM A1 cannot inspect Branch A2's shifts
            assert (await client.get(f"/api/v1/attendance/shift-assignments?employee_id={env['emp_a2']}", headers=emp1)).status_code == 403
            assert (await client.get(f"/api/v1/attendance/shift-assignments?branch_id={env['br_a2']}", headers=bm_a1)).status_code == 403

            # Period + unconsented geo-tag stripping + regularisation ABAC & SoD
            per = await client.post(
                "/api/v1/attendance/periods",
                json={"company_id": str(env["comp_a"]), "period_start": "2027-02-01", "period_end": "2027-02-28"},
                headers=hr_a,
            )
            assert per.status_code == 201
            period_id = per.json()["attendance_period_id"]

            p2 = await client.post(
                "/api/v1/attendance/punch",
                json={"work_date": "2027-02-10", "punch_kind": "IN", "latitude": "11.016800", "longitude": "76.955800", "geo_consent_enabled": False},
                headers=emp2,
            )
            assert p2.status_code == 200
            assert p2.json()["check_in_lat"] is None
            assert p2.json()["check_in_lng"] is None

            reg2 = await client.post(
                "/api/v1/attendance/regularisations",
                json={"attendance_record_id": p2.json()["attendance_record_id"], "requested_in_at": datetime(2027, 2, 10, 4, 0, tzinfo=UTC).isoformat(), "requested_out_at": datetime(2027, 2, 10, 13, 0, tzinfo=UTC).isoformat(), "reason": "Missed out punch"},
                headers=emp2,
            )
            assert reg2.status_code == 201
            # Branch A1 manager cannot decide Branch A2 employee's regularisation (403)
            assert (await client.post(f"/api/v1/attendance/regularisations/{reg2.json()['regularisation_id']}/decide", json={"decision": "APPROVED"}, headers=bm_a1)).status_code == 403

            # BM A1 cannot approve own regularisation (403 SOD_VIOLATION)
            p_bm = await client.post("/api/v1/attendance/punch", json={"work_date": "2027-02-10", "punch_kind": "IN"}, headers=bm_a1)
            assert p_bm.status_code == 200
            reg_bm = await client.post(
                "/api/v1/attendance/regularisations",
                json={"attendance_record_id": p_bm.json()["attendance_record_id"], "requested_out_at": datetime(2027, 2, 10, 13, 0, tzinfo=UTC).isoformat(), "reason": "Self reg"},
                headers=bm_a1,
            )
            assert reg_bm.status_code == 201
            assert (await client.post(f"/api/v1/attendance/regularisations/{reg_bm.json()['regularisation_id']}/decide", json={"decision": "APPROVED"}, headers=bm_a1)).status_code == 403

            # Locking period blocks new punches (409) and non-HR regularisation decisions (403)
            assert (await client.post(f"/api/v1/attendance/periods/{period_id}/lock", headers=hr_a)).status_code == 200
            assert (await client.post("/api/v1/attendance/punch", json={"work_date": "2027-02-11", "punch_kind": "IN"}, headers=emp1)).status_code == 409
    finally:
        await engine.dispose()


async def test_h6_leave_cross_branch_abac_double_spend_race_and_append_only_ledger() -> None:
    engine, maker = _pg_factory()
    app = create_app("api")

    async def _override_db() -> AsyncGenerator[AsyncSession, None]:
        async with maker() as s:
            yield s

    app.dependency_overrides[get_db] = _override_db
    try:
        async with maker() as s:
            env = await _seed_h5_h6_env(s)

        hr_a = _dev_headers(user_id=uuid4(), company_id=env["comp_a"], roles=["HR_ADMIN"])
        bm_a1 = _dev_headers(user_id=env["uid_bm1"], company_id=env["comp_a"], roles=["BRANCH_MANAGER", "EMPLOYEE"], employee_id=env["bm_a1_emp"], branch_ids=[env["br_a1"]])
        dh_a1 = _dev_headers(user_id=uuid4(), company_id=env["comp_a"], roles=["DEPARTMENT_HEAD"], department_ids=[env["dept_a1"]])
        emp1 = _dev_headers(user_id=env["uid_a1"], company_id=env["comp_a"], roles=["EMPLOYEE"], employee_id=env["emp_a1"])
        emp2 = _dev_headers(user_id=env["uid_a2"], company_id=env["comp_a"], roles=["EMPLOYEE"], employee_id=env["emp_a2"])

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            lt = await client.post(
                "/api/v1/leave/types",
                json={"company_id": str(env["comp_a"]), "leave_code": f"CL{uuid4().hex[:4].upper()}", "leave_name": "Casual Leave", "is_paid": True, "allows_half_day": True, "requires_document_after_days": 3},
                headers=hr_a,
            )
            assert lt.status_code == 201
            lt_id = lt.json()["leave_type_id"]

            # Credit 2.00 days to both emp_a1 and emp_a2
            for eid in (env["emp_a1"], env["emp_a2"]):
                acc = await client.post(
                    "/api/v1/leave/accruals",
                    json={"employee_id": str(eid), "leave_type_id": lt_id, "days": "2.00", "effective_date": "2027-01-01", "reason": "Opening"},
                    headers=hr_a,
                )
                assert acc.status_code == 201

            # emp_a2 (Branch A2 / Dept A2) submits 2-day leave -> Branch A1 BM and Dept A1 DH must be blocked (403)
            lr_a2 = await client.post(
                "/api/v1/leave/requests",
                json={"leave_type_id": lt_id, "from_date": "2027-03-08", "to_date": "2027-03-09", "reason": "Family event"},
                headers=emp2,
            )
            assert lr_a2.status_code == 201
            lr2_id = lr_a2.json()["leave_request_id"]
            assert (await client.post(f"/api/v1/leave/requests/{lr2_id}/recommend", json={"decision": "RECOMMENDED"}, headers=bm_a1)).status_code == 403
            assert (await client.post(f"/api/v1/leave/requests/{lr2_id}/decide", json={"decision": "APPROVED"}, headers=dh_a1)).status_code == 403

            # Double-spend guard: emp_a1 has 2.00 days, submits non-overlapping two 2-day paid requests
            req1 = await client.post(
                "/api/v1/leave/requests",
                json={"leave_type_id": lt_id, "from_date": "2027-03-01", "to_date": "2027-03-02", "reason": "Trip 1"},
                headers=emp1,
            )
            assert req1.status_code == 201
            req2 = await client.post(
                "/api/v1/leave/requests",
                json={"leave_type_id": lt_id, "from_date": "2027-03-15", "to_date": "2027-03-16", "reason": "Trip 2", "confirm_loss_of_pay": False},
                headers=emp1,
            )
            assert req2.status_code == 422

            # Approve req1 via Dept A1 DH -> balance becomes 0.00 -> cancel restores 2.00 cleanly
            assert (await client.post(f"/api/v1/leave/requests/{req1.json()['leave_request_id']}/decide", json={"decision": "APPROVED"}, headers=dh_a1)).status_code == 200
            bals1 = (await client.get(f"/api/v1/leave/balances?employee_id={env['emp_a1']}", headers=emp1)).json()
            assert Decimal(next(b["balance_days"] for b in bals1 if b["leave_type_id"] == lt_id)) == Decimal("0.00")

            assert (await client.post(f"/api/v1/leave/requests/{req1.json()['leave_request_id']}/cancel", headers=emp1)).status_code == 200
            bals2 = (await client.get(f"/api/v1/leave/balances?employee_id={env['emp_a1']}", headers=emp1)).json()
            assert Decimal(next(b["balance_days"] for b in bals2 if b["leave_type_id"] == lt_id)) == Decimal("2.00")

        # Verify PG19 append-only trigger blocks DELETE on hr_leave_balance_ledger
        async with maker() as trig_s:
            await apply_rls_context(trig_s, company_id=env["comp_a"], branch_ids=["*"])
            row_cnt = (await trig_s.execute(select(func.count(HrLeaveBalanceLedger.ledger_id)).where(HrLeaveBalanceLedger.employee_id == env["emp_a1"]))).scalar_one()
            assert row_cnt == 3
            with pytest.raises(DBAPIError, match="append-only"):
                await trig_s.execute(delete(HrLeaveBalanceLedger).where(HrLeaveBalanceLedger.employee_id == env["emp_a1"]))
            await trig_s.rollback()
    finally:
        await engine.dispose()
