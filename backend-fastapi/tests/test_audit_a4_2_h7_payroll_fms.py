"""Module A4 Phase A4.2 Audit Tests — H7 Payroll & BTP FMS Security, ABAC & Concurrency (TDD)."""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncGenerator
from datetime import UTC, date, datetime
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import text

from app.db.session import apply_rls_context, get_session_maker
from app.main import app
from app.models.h1_org import HrBranches, HrCompanies, HrDepartments, HrDesignations
from app.models.h2_employees import HrEmployeeAssignments, HrEmployees
from app.models.h5_attendance import HrAttendancePeriods


def _hdr(
    *,
    user_id: UUID,
    company_id: UUID,
    roles: list[str],
    employee_id: UUID | None = None,
    branch_ids: list[UUID] | None = None,
    mfa_verified: bool = True,
    purpose: str = "Payroll audit verification",
) -> dict[str, str]:
    payload: dict[str, object] = {
        "user_id": str(user_id),
        "company_id": str(company_id),
        "roles": roles,
        "assigned_branch_ids": [str(b) for b in (branch_ids or [])],
        "mfa_verified": mfa_verified,
    }
    if employee_id is not None:
        payload["employee_id"] = str(employee_id)
    return {
        "X-Dev-Identity": json.dumps(payload),
        "X-Access-Purpose": purpose,
    }


@pytest.fixture
async def seeded_a4_2_tenants() -> AsyncGenerator[dict[str, UUID]]:
    maker = get_session_maker()
    cid_a, cid_b = uuid4(), uuid4()
    b_a1, b_a2, b_b1 = uuid4(), uuid4(), uuid4()
    d_a1, d_b1 = uuid4(), uuid4()
    desig_a, desig_b = uuid4(), uuid4()
    emp_a1, emp_a2, emp_b1 = uuid4(), uuid4(), uuid4()
    emp_a1_uid, emp_a2_uid, emp_b1_uid = uuid4(), uuid4(), uuid4()
    hr_a_uid, fin_a_uid, cfo_a_uid = uuid4(), uuid4(), uuid4()
    fin_b_uid, afo_a1_uid, bm_a1_uid = uuid4(), uuid4(), uuid4()

    async with maker() as s:
        await apply_rls_context(s, bypass_rls=True)
        s.add_all(
            [
                HrCompanies(
                    company_id=cid_a,
                    organisation_id=uuid4(),
                    company_code=f"PA-{cid_a.hex[:6]}",
                    legal_name="PayCo Alpha",
                    payroll_currency="INR",
                    company_status="ACTIVE",
                ),
                HrCompanies(
                    company_id=cid_b,
                    organisation_id=uuid4(),
                    company_code=f"PB-{cid_b.hex[:6]}",
                    legal_name="PayCo Beta",
                    payroll_currency="INR",
                    company_status="ACTIVE",
                ),
            ]
        )
        await s.flush()
        s.add_all(
            [
                HrBranches(
                    branch_id=b_a1,
                    company_id=cid_a,
                    office_id=uuid4(),
                    branch_code=f"A1-{b_a1.hex[:5]}",
                    branch_name="Alpha One",
                    is_head_office=True,
                    reporting_pattern="HEAD_OFFICE",
                    branch_status="ACTIVE",
                ),
                HrBranches(
                    branch_id=b_a2,
                    company_id=cid_a,
                    office_id=uuid4(),
                    branch_code=f"A2-{b_a2.hex[:5]}",
                    branch_name="Alpha Two",
                    is_head_office=False,
                    reporting_pattern="LARGE_BRANCH",
                    branch_status="ACTIVE",
                ),
                HrBranches(
                    branch_id=b_b1,
                    company_id=cid_b,
                    office_id=uuid4(),
                    branch_code=f"B1-{b_b1.hex[:5]}",
                    branch_name="Beta One",
                    is_head_office=True,
                    reporting_pattern="HEAD_OFFICE",
                    branch_status="ACTIVE",
                ),
                HrDepartments(
                    department_id=d_a1,
                    company_id=cid_a,
                    branch_id=b_a1,
                    department_code="FIN-A",
                    department_name="Alpha Finance",
                    valid_from=date(2025, 1, 1),
                ),
                HrDepartments(
                    department_id=d_b1,
                    company_id=cid_b,
                    branch_id=b_b1,
                    department_code="FIN-B",
                    department_name="Beta Finance",
                    valid_from=date(2025, 1, 1),
                ),
                HrDesignations(
                    designation_id=desig_a,
                    company_id=cid_a,
                    designation_code="FIN_ANALYST",
                    title="Finance Analyst",
                    role_category="HO_FUNCTIONAL",
                    is_active=True,
                ),
                HrDesignations(
                    designation_id=desig_b,
                    company_id=cid_b,
                    designation_code="FIN_ANALYST",
                    title="Finance Analyst B",
                    role_category="HO_FUNCTIONAL",
                    is_active=True,
                ),
            ]
        )
        await s.flush()
        s.add_all(
            [
                HrEmployees(
                    employee_id=emp_a1,
                    company_id=cid_a,
                    user_id=emp_a1_uid,
                    employee_number=f"EA1-{emp_a1.hex[:5]}",
                    first_name="Asha",
                    last_name="One",
                    joining_date=date(2025, 1, 1),
                    employment_type="PERMANENT",
                    employee_status="ACTIVE",
                    sensitivity_class="CONFIDENTIAL",
                ),
                HrEmployees(
                    employee_id=emp_a2,
                    company_id=cid_a,
                    user_id=emp_a2_uid,
                    employee_number=f"EA2-{emp_a2.hex[:5]}",
                    first_name="Bala",
                    last_name="Two",
                    joining_date=date(2025, 1, 1),
                    employment_type="PERMANENT",
                    employee_status="ACTIVE",
                    sensitivity_class="CONFIDENTIAL",
                ),
                HrEmployees(
                    employee_id=emp_b1,
                    company_id=cid_b,
                    user_id=emp_b1_uid,
                    employee_number=f"EB1-{emp_b1.hex[:5]}",
                    first_name="Chetan",
                    last_name="Beta",
                    joining_date=date(2025, 1, 1),
                    employment_type="PERMANENT",
                    employee_status="ACTIVE",
                    sensitivity_class="CONFIDENTIAL",
                ),
            ]
        )
        await s.flush()
        s.add_all(
            [
                HrEmployeeAssignments(employee_id=emp_a1, branch_id=b_a1, department_id=d_a1, designation_id=desig_a, valid_from=date(2025, 1, 1), is_primary=True),
                HrEmployeeAssignments(employee_id=emp_a2, branch_id=b_a2, department_id=d_a1, designation_id=desig_a, valid_from=date(2025, 1, 1), is_primary=True),
                HrEmployeeAssignments(employee_id=emp_b1, branch_id=b_b1, department_id=d_b1, designation_id=desig_b, valid_from=date(2025, 1, 1), is_primary=True),
                HrAttendancePeriods(
                    company_id=cid_a,
                    period_start=date(2027, 4, 1),
                    period_end=date(2027, 4, 30),
                    locked_by_user_id=hr_a_uid,
                    locked_at=datetime.now(UTC),
                ),
            ]
        )
        await s.commit()

    yield {
        "cid_a": cid_a,
        "cid_b": cid_b,
        "b_a1": b_a1,
        "b_a2": b_a2,
        "b_b1": b_b1,
        "emp_a1": emp_a1,
        "emp_a2": emp_a2,
        "emp_b1": emp_b1,
        "emp_a1_uid": emp_a1_uid,
        "emp_a2_uid": emp_a2_uid,
        "hr_a_uid": hr_a_uid,
        "fin_a_uid": fin_a_uid,
        "cfo_a_uid": cfo_a_uid,
        "fin_b_uid": fin_b_uid,
        "afo_a1_uid": afo_a1_uid,
        "bm_a1_uid": bm_a1_uid,
    }

    async with maker() as s:
        await apply_rls_context(s, bypass_rls=True)
        for sql in (
            "DELETE FROM hr_inbox_event_consumptions WHERE company_id = ANY(:cids)",
            "DELETE FROM hr_inbox_events WHERE payload->>'company_id' = :ca OR payload->>'company_id' = :cb OR payload->>'employee_id' = :ea1",
            "DELETE FROM hr_payslips WHERE payroll_result_id IN (SELECT r.payroll_result_id FROM hr_payroll_results r JOIN hr_payroll_runs u ON u.payroll_run_id = r.payroll_run_id JOIN hr_payroll_periods p ON p.payroll_period_id = u.payroll_period_id WHERE p.company_id = ANY(:cids))",
            "DELETE FROM hr_payroll_exports WHERE payroll_run_id IN (SELECT u.payroll_run_id FROM hr_payroll_runs u JOIN hr_payroll_periods p ON p.payroll_period_id = u.payroll_period_id WHERE p.company_id = ANY(:cids))",
            "DELETE FROM hr_payroll_result_lines WHERE payroll_result_id IN (SELECT r.payroll_result_id FROM hr_payroll_results r JOIN hr_payroll_runs u ON u.payroll_run_id = r.payroll_run_id JOIN hr_payroll_periods p ON p.payroll_period_id = u.payroll_period_id WHERE p.company_id = ANY(:cids))",
            "DELETE FROM hr_payroll_results WHERE payroll_run_id IN (SELECT u.payroll_run_id FROM hr_payroll_runs u JOIN hr_payroll_periods p ON p.payroll_period_id = u.payroll_period_id WHERE p.company_id = ANY(:cids))",
            "DELETE FROM hr_payroll_runs WHERE payroll_period_id IN (SELECT payroll_period_id FROM hr_payroll_periods WHERE company_id = ANY(:cids))",
            "DELETE FROM hr_payroll_periods WHERE company_id = ANY(:cids)",
            "DELETE FROM hr_statutory_rules WHERE company_id = ANY(:cids)",
            "DELETE FROM hr_employee_salaries WHERE employee_id = ANY(:emps)",
            "DELETE FROM hr_salary_structure_components WHERE salary_structure_id IN (SELECT salary_structure_id FROM hr_salary_structures WHERE company_id = ANY(:cids))",
            "DELETE FROM hr_salary_structures WHERE company_id = ANY(:cids)",
            "DELETE FROM hr_salary_components WHERE company_id = ANY(:cids)",
            "DELETE FROM hr_attendance_periods WHERE company_id = ANY(:cids)",
        ):
            await s.execute(
                text(sql),
                {
                    "cids": [cid_a, cid_b],
                    "emps": [emp_a1, emp_a2, emp_b1],
                    "ca": str(cid_a),
                    "cb": str(cid_b),
                    "ea1": str(emp_a1),
                },
            )
        await s.commit()


@pytest.mark.pg_integration
async def test_pg19_a4_2_fms_events_cross_tenant_blocked_and_master_ref_isolation(
    seeded_a4_2_tenants: dict[str, UUID],
) -> None:
    ids = seeded_a4_2_tenants
    fin_a = _hdr(user_id=ids["fin_a_uid"], company_id=ids["cid_a"], roles=["FINANCIAL_ADMIN"])
    cfo_a = _hdr(user_id=ids["cfo_a_uid"], company_id=ids["cid_a"], roles=["CFO"])
    fin_b = _hdr(user_id=ids["fin_b_uid"], company_id=ids["cid_b"], roles=["FINANCIAL_ADMIN"])

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        # Company A sets up component, structure, salary, statutory rule & run
        comp_a = await client.post(
            "/api/v1/payroll/components",
            json={"component_code": "BASIC", "component_type": "EARNING", "calculation_type": "FIXED", "payslip_order": 1},
            headers=fin_a,
        )
        assert comp_a.status_code == 201
        comp_a_id = comp_a.json()["component_id"]

        struct_a = await client.post(
            "/api/v1/payroll/structures",
            json={"structure_name": "Alpha Exec", "valid_from": "2027-01-01", "components": [{"component_id": comp_a_id}]},
            headers=fin_a,
        )
        assert struct_a.status_code == 201
        struct_a_id = struct_a.json()["salary_structure_id"]

        # Company B cannot link Company A component into a Beta salary structure (404, not 201/500)
        bad_struct_b = await client.post(
            "/api/v1/payroll/structures",
            json={"structure_name": "Cross Comp", "valid_from": "2027-01-01", "components": [{"component_id": comp_a_id}]},
            headers=fin_b,
        )
        assert bad_struct_b.status_code == 404

        # Company B cannot assign Company A salary structure to Company B employee (404)
        bad_sal_b = await client.post(
            "/api/v1/payroll/salaries",
            json={
                "employee_id": str(ids["emp_b1"]),
                "salary_structure_id": struct_a_id,
                "annual_ctc": "900000.00",
                "valid_from": "2027-01-01",
                "approved_by_user_id": str(ids["cfo_a_uid"]),
            },
            headers=fin_b,
        )
        assert bad_sal_b.status_code == 404

        # Invalid statutory date range (valid_until < valid_from) rejected with 422
        assert (
            await client.post(
                "/api/v1/payroll/statutory-rules",
                json={
                    "scheme_code": "PF",
                    "rule_json": {"enabled": True},
                    "valid_from": "2027-06-01",
                    "valid_until": "2027-05-01",
                    "reviewed_by": "CA Audit",
                },
                headers=fin_a,
            )
        ).status_code == 422

        # Finalise Company A run
        sal_a = await client.post(
            "/api/v1/payroll/salaries",
            json={
                "employee_id": str(ids["emp_a1"]),
                "salary_structure_id": struct_a_id,
                "annual_ctc": "1200000.00",
                "valid_from": "2027-01-01",
                "approved_by_user_id": str(ids["cfo_a_uid"]),
            },
            headers=fin_a,
        )
        assert sal_a.status_code == 201
        per_a = await client.post(
            "/api/v1/payroll/periods",
            json={"period_start": "2027-04-01", "period_end": "2027-04-30", "pay_date": "2027-05-01"},
            headers=fin_a,
        )
        assert per_a.status_code == 201
        run_a = await client.post(
            "/api/v1/payroll/runs/execute",
            json={"payroll_period_id": per_a.json()["payroll_period_id"], "employee_ids": [str(ids["emp_a1"])]},
            headers=fin_a,
        )
        assert run_a.status_code == 201
        run_a_id = run_a.json()["payroll_run_id"]
        assert (await client.post(f"/api/v1/payroll/runs/{run_a_id}/submit", json={"variance_note": "ok"}, headers=fin_a)).status_code == 200
        assert (await client.post(f"/api/v1/payroll/runs/{run_a_id}/finalise", headers=cfo_a)).status_code == 200

        # Cross-tenant FMS SalaryPaymentCompleted by Company B referencing Company A's run must fail (404)
        cross_pay = await client.post(
            "/api/v1/payroll/fms-events",
            json={
                "message_id": f"cross-pay-{uuid4().hex[:8]}",
                "event_type": "SalaryPaymentCompleted",
                "correlation_id": "corr-cross-pay",
                "payload": {"payroll_run_id": run_a_id},
            },
            headers=fin_b,
        )
        assert cross_pay.status_code == 404

        # Cross-tenant FMS ExpenseApproved with cid_a payload or emp_a1 from Company B must be blocked (403/404)
        cross_exp_cid = await client.post(
            "/api/v1/payroll/fms-events",
            json={
                "message_id": f"cross-exp-c-{uuid4().hex[:8]}",
                "event_type": "ExpenseApproved",
                "correlation_id": "corr-cross-c",
                "payload": {
                    "company_id": str(ids["cid_a"]),
                    "employee_id": str(ids["emp_a1"]),
                    "reimbursement_route": "PAYROLL",
                    "approved_amount": "500.00",
                },
            },
            headers=fin_b,
        )
        assert cross_exp_cid.status_code == 403

        cross_exp_emp = await client.post(
            "/api/v1/payroll/fms-events",
            json={
                "message_id": f"cross-exp-e-{uuid4().hex[:8]}",
                "event_type": "ExpenseApproved",
                "correlation_id": "corr-cross-e",
                "payload": {
                    "employee_id": str(ids["emp_a1"]),
                    "reimbursement_route": "PAYROLL",
                    "approved_amount": "500.00",
                },
            },
            headers=fin_b,
        )
        assert cross_exp_emp.status_code == 404


@pytest.mark.pg_integration
async def test_pg19_a4_2_fms_projections_branch_abac_and_fail_closed(
    seeded_a4_2_tenants: dict[str, UUID],
) -> None:
    ids = seeded_a4_2_tenants
    afo_b1 = _hdr(
        user_id=ids["afo_a1_uid"],
        company_id=ids["cid_a"],
        roles=["ASSOCIATE_FINANCE_OFFICER"],
        branch_ids=[ids["b_a1"]],
    )
    afo_unassigned = _hdr(
        user_id=uuid4(),
        company_id=ids["cid_a"],
        roles=["ASSOCIATE_FINANCE_OFFICER"],
        branch_ids=[],
    )
    fin_a = _hdr(user_id=ids["fin_a_uid"], company_id=ids["cid_a"], roles=["FINANCIAL_ADMIN"])

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        # AFO assigned to B1 sees ONLY B1 employees
        res_ok = await client.get("/api/v1/payroll/fms-projections", headers=afo_b1)
        assert res_ok.status_code == 200
        returned_emp_ids = {row["employee_id"] for row in res_ok.json()}
        assert str(ids["emp_a1"]) in returned_emp_ids
        assert str(ids["emp_a2"]) not in returned_emp_ids

        # Querying another branch explicitly is 403 OUT_OF_SCOPE (never silently ignored)
        res_other_branch = await client.get(
            f"/api/v1/payroll/fms-projections?branch_id={ids['b_a2']}", headers=afo_b1
        )
        assert res_other_branch.status_code == 403
        assert res_other_branch.json()["error"]["code"] == "OUT_OF_SCOPE"

        # AFO with empty branch assignment fails closed (403 OUT_OF_SCOPE)
        res_empty = await client.get("/api/v1/payroll/fms-projections", headers=afo_unassigned)
        assert res_empty.status_code == 403
        assert res_empty.json()["error"]["code"] == "OUT_OF_SCOPE"

        # Company-wide FINANCIAL_ADMIN sees both B1 and B2
        res_fin = await client.get("/api/v1/payroll/fms-projections", headers=fin_a)
        assert res_fin.status_code == 200
        fin_emp_ids = {row["employee_id"] for row in res_fin.json()}
        assert {str(ids["emp_a1"]), str(ids["emp_a2"])}.issubset(fin_emp_ids)


@pytest.mark.pg_integration
async def test_pg19_a4_2_payroll_concurrency_sod_mfa_and_payslip_isolation(
    seeded_a4_2_tenants: dict[str, UUID],
) -> None:
    ids = seeded_a4_2_tenants
    fin_a = _hdr(user_id=ids["fin_a_uid"], company_id=ids["cid_a"], roles=["FINANCIAL_ADMIN"])
    cfo_a = _hdr(user_id=ids["cfo_a_uid"], company_id=ids["cid_a"], roles=["CFO"])
    cfo_no_mfa = _hdr(user_id=ids["cfo_a_uid"], company_id=ids["cid_a"], roles=["CFO"], mfa_verified=False)
    hr_a = _hdr(user_id=ids["hr_a_uid"], company_id=ids["cid_a"], roles=["HR_ADMIN"])
    bm_a1 = _hdr(user_id=ids["bm_a1_uid"], company_id=ids["cid_a"], roles=["BRANCH_MANAGER"], branch_ids=[ids["b_a1"]])
    emp1 = _hdr(user_id=ids["emp_a1_uid"], company_id=ids["cid_a"], roles=["EMPLOYEE"], employee_id=ids["emp_a1"])
    emp2 = _hdr(user_id=ids["emp_a2_uid"], company_id=ids["cid_a"], roles=["EMPLOYEE"], employee_id=ids["emp_a2"])

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        comp_a = await client.post(
            "/api/v1/payroll/components",
            json={"component_code": "BASIC2", "component_type": "EARNING", "calculation_type": "FIXED", "payslip_order": 1},
            headers=fin_a,
        )
        struct_a = await client.post(
            "/api/v1/payroll/structures",
            json={"structure_name": "S1", "valid_from": "2027-01-01", "components": [{"component_id": comp_a.json()["component_id"]}]},
            headers=fin_a,
        )
        await client.post(
            "/api/v1/payroll/salaries",
            json={
                "employee_id": str(ids["emp_a1"]),
                "salary_structure_id": struct_a.json()["salary_structure_id"],
                "annual_ctc": "1200000.00",
                "valid_from": "2027-01-01",
                "approved_by_user_id": str(ids["cfo_a_uid"]),
            },
            headers=fin_a,
        )
        per_a = await client.post(
            "/api/v1/payroll/periods",
            json={"period_start": "2027-04-01", "period_end": "2027-04-30", "pay_date": "2027-05-01"},
            headers=fin_a,
        )
        pid = per_a.json()["payroll_period_id"]

        # Concurrent REGULAR execution on same period -> one 201, one 409 Conflict (never 500)
        ex1, ex2 = await asyncio.gather(
            client.post("/api/v1/payroll/runs/execute", json={"payroll_period_id": pid, "employee_ids": [str(ids["emp_a1"])]}, headers=fin_a),
            client.post("/api/v1/payroll/runs/execute", json={"payroll_period_id": pid, "employee_ids": [str(ids["emp_a1"])]}, headers=fin_a),
        )
        assert sorted([ex1.status_code, ex2.status_code]) == [201, 409]
        run_id = (ex1 if ex1.status_code == 201 else ex2).json()["payroll_run_id"]

        assert (await client.post(f"/api/v1/payroll/runs/{run_id}/submit", json={"variance_note": "ok"}, headers=fin_a)).status_code == 200

        # Preparer SoD & CFO missing MFA & HR_ADMIN/BM blocked
        assert (await client.post(f"/api/v1/payroll/runs/{run_id}/finalise", headers=fin_a)).json()["error"]["code"] == "SOD_VIOLATION"
        cfo_mfa_res = await client.post(f"/api/v1/payroll/runs/{run_id}/finalise", headers=cfo_no_mfa)
        assert cfo_mfa_res.status_code == 403
        assert cfo_mfa_res.json()["error"]["code"] in {"MFA_REQUIRED", "RESTRICTED_CLASS"}
        assert (await client.post(f"/api/v1/payroll/runs/{run_id}/finalise", headers=hr_a)).status_code == 403
        assert (await client.post(f"/api/v1/payroll/runs/{run_id}/finalise", headers=bm_a1)).status_code == 403

        # Concurrent double-finalise -> one 200, one 409 Conflict (never 500 UniqueViolation)
        fn1, fn2 = await asyncio.gather(
            client.post(f"/api/v1/payroll/runs/{run_id}/finalise", headers=cfo_a),
            client.post(f"/api/v1/payroll/runs/{run_id}/finalise", headers=cfo_a),
        )
        assert sorted([fn1.status_code, fn2.status_code]) == [200, 409]

        # Owner downloads real PDF payslip; HR_ADMIN, BM, and another employee get 403
        slips = await client.get("/api/v1/payroll/payslips/me", headers=emp1)
        assert slips.status_code == 200
        assert len(slips.json()) == 1
        doc_id = slips.json()[0]["document_id"]

        dl_owner = await client.get(f"/api/v1/files/{doc_id}/download", headers=emp1)
        assert dl_owner.status_code == 200
        assert (await client.get(f"/api/v1/files/{doc_id}/download", headers=emp2)).status_code == 403
        assert (await client.get(f"/api/v1/files/{doc_id}/download", headers=hr_a)).status_code == 403
        assert (await client.get(f"/api/v1/files/{doc_id}/download", headers=bm_a1)).status_code == 403
