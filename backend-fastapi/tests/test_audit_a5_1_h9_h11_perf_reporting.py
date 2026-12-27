"""Module A5 Phase A5.1 Audit Tests — H9 Performance & H11 Reporting Security, ABAC & Anonymity (TDD)."""

from __future__ import annotations

import json
from collections.abc import AsyncGenerator
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import select, text

from app.db.session import apply_rls_context, get_session_maker
from app.main import app
from app.models.h1_org import HrBranches, HrCompanies, HrDepartments, HrDesignations
from app.models.h2_employees import HrEmployeeAssignments, HrEmployees
from app.models.h11_reporting import HrExportJobs, HrReportingProjection


def _hdr(
    *,
    user_id: UUID,
    company_id: UUID,
    roles: list[str],
    employee_id: UUID | None = None,
    branch_ids: list[UUID] | None = None,
    dept_ids: list[UUID] | None = None,
    mfa_verified: bool = True,
) -> dict[str, str]:
    payload: dict[str, object] = {
        "user_id": str(user_id),
        "company_id": str(company_id),
        "roles": roles,
        "assigned_branch_ids": [str(b) for b in (branch_ids or [])],
        "department_subtree_ids": [str(d) for d in (dept_ids or [])],
        "mfa_verified": mfa_verified,
    }
    if employee_id is not None:
        payload["employee_id"] = str(employee_id)
    return {
        "X-Dev-Identity": json.dumps(payload),
        "X-Access-Purpose": "Performance and reporting audit",
    }


@pytest.fixture
async def seeded_a5_1_tenants() -> AsyncGenerator[dict[str, UUID]]:
    maker = get_session_maker()
    cid_a, cid_b = uuid4(), uuid4()
    b_a1, b_a2, b_b1 = uuid4(), uuid4(), uuid4()
    d_a1, d_a2, d_b1 = uuid4(), uuid4(), uuid4()
    desig_a, desig_b = uuid4(), uuid4()
    emp_a1, emp_a2, emp_b1 = uuid4(), uuid4(), uuid4()
    uid_a1, uid_a2, uid_b1 = uuid4(), uuid4(), uuid4()
    coo_a_uid, hr_a_uid, hr_b_uid = uuid4(), uuid4(), uuid4()
    dept_head_a1_uid, bm_a1_uid, board_a_uid = uuid4(), uuid4(), uuid4()
    dept_head_a1_emp = uuid4()

    async with maker() as s:
        await apply_rls_context(s, bypass_rls=True)
        s.add_all(
            [
                HrCompanies(
                    company_id=cid_a,
                    organisation_id=uuid4(),
                    company_code=f"RA-{cid_a.hex[:6]}",
                    legal_name="RepCo Alpha",
                    payroll_currency="INR",
                    company_status="ACTIVE",
                ),
                HrCompanies(
                    company_id=cid_b,
                    organisation_id=uuid4(),
                    company_code=f"RB-{cid_b.hex[:6]}",
                    legal_name="RepCo Beta",
                    payroll_currency="INR",
                    company_status="ACTIVE",
                ),
            ]
        )
        await s.flush()
        s.add_all(
            [
                HrBranches(branch_id=b_a1, company_id=cid_a, office_id=uuid4(), branch_code=f"RA1-{b_a1.hex[:5]}", branch_name="Alpha B1", is_head_office=True, reporting_pattern="HEAD_OFFICE", branch_status="ACTIVE"),
                HrBranches(branch_id=b_a2, company_id=cid_a, office_id=uuid4(), branch_code=f"RA2-{b_a2.hex[:5]}", branch_name="Alpha B2", is_head_office=False, reporting_pattern="SMALL_BRANCH", branch_status="ACTIVE"),
                HrBranches(branch_id=b_b1, company_id=cid_b, office_id=uuid4(), branch_code=f"RB1-{b_b1.hex[:5]}", branch_name="Beta B1", is_head_office=True, reporting_pattern="HEAD_OFFICE", branch_status="ACTIVE"),
                HrDepartments(department_id=d_a1, company_id=cid_a, branch_id=b_a1, department_code="OPS1", department_name="Alpha Ops 1", valid_from=date(2025, 1, 1)),
                HrDepartments(department_id=d_a2, company_id=cid_a, branch_id=b_a2, department_code="OPS2", department_name="Alpha Ops 2", valid_from=date(2025, 1, 1)),
                HrDepartments(department_id=d_b1, company_id=cid_b, branch_id=b_b1, department_code="OPSB", department_name="Beta Ops", valid_from=date(2025, 1, 1)),
                HrDesignations(designation_id=desig_a, company_id=cid_a, designation_code="OPS_SPEC", title="Ops Spec", role_category="BRANCH_FUNCTIONAL", is_active=True),
                HrDesignations(designation_id=desig_b, company_id=cid_b, designation_code="OPS_SPEC", title="Ops Spec B", role_category="BRANCH_FUNCTIONAL", is_active=True),
            ]
        )
        await s.flush()
        s.add_all(
            [
                HrEmployees(employee_id=emp_a1, company_id=cid_a, user_id=uid_a1, employee_number=f"EA1-{emp_a1.hex[:5]}", first_name="Asha", last_name="One", joining_date=date(2025, 1, 1), employment_type="PERMANENT", employee_status="ACTIVE", sensitivity_class="CONFIDENTIAL"),
                HrEmployees(employee_id=emp_a2, company_id=cid_a, user_id=uid_a2, employee_number=f"EA2-{emp_a2.hex[:5]}", first_name="Bala", last_name="Two", joining_date=date(2025, 1, 1), employment_type="PERMANENT", employee_status="ACTIVE", sensitivity_class="CONFIDENTIAL"),
                HrEmployees(employee_id=dept_head_a1_emp, company_id=cid_a, user_id=dept_head_a1_uid, employee_number=f"DHA-{dept_head_a1_emp.hex[:5]}", first_name="Deepa", last_name="Head", joining_date=date(2025, 1, 1), employment_type="PERMANENT", employee_status="ACTIVE", sensitivity_class="CONFIDENTIAL"),
                HrEmployees(employee_id=emp_b1, company_id=cid_b, user_id=uid_b1, employee_number=f"EB1-{emp_b1.hex[:5]}", first_name="Chetan", last_name="Beta", joining_date=date(2025, 1, 1), employment_type="PERMANENT", employee_status="ACTIVE", sensitivity_class="CONFIDENTIAL"),
            ]
        )
        await s.flush()
        s.add_all(
            [
                HrEmployeeAssignments(employee_id=emp_a1, branch_id=b_a1, department_id=d_a1, designation_id=desig_a, valid_from=date(2025, 1, 1), is_primary=True),
                HrEmployeeAssignments(employee_id=emp_a2, branch_id=b_a2, department_id=d_a2, designation_id=desig_a, valid_from=date(2025, 1, 1), is_primary=True),
                HrEmployeeAssignments(employee_id=dept_head_a1_emp, branch_id=b_a1, department_id=d_a1, designation_id=desig_a, valid_from=date(2025, 1, 1), is_primary=True),
                HrEmployeeAssignments(employee_id=emp_b1, branch_id=b_b1, department_id=d_b1, designation_id=desig_b, valid_from=date(2025, 1, 1), is_primary=True),
                HrReportingProjection(metric_code="HEADCOUNT", period_date=date(2027, 5, 15), company_id=cid_a, branch_id=b_a1, department_id=d_a1, group_size=3, metric_value=Decimal("3.0000"), refreshed_at=datetime.now(UTC)),
                HrReportingProjection(metric_code="HEADCOUNT", period_date=date(2027, 5, 15), company_id=cid_a, branch_id=b_a2, department_id=d_a2, group_size=8, metric_value=Decimal("8.0000"), refreshed_at=datetime.now(UTC)),
                HrExportJobs(requested_by_user_id=hr_b_uid, report_code="HEADCOUNT", filters_json={"company_id": str(cid_b), "dimensions": ["branch"]}, purpose="Beta audit", is_unmasked=False, result_document_id=uuid4(), expires_at=datetime.now(UTC) - timedelta(hours=2), job_status="DONE"),
            ]
        )
        await s.commit()

    yield {
        "cid_a": cid_a,
        "cid_b": cid_b,
        "b_a1": b_a1,
        "b_a2": b_a2,
        "b_b1": b_b1,
        "d_a1": d_a1,
        "d_a2": d_a2,
        "emp_a1": emp_a1,
        "emp_a2": emp_a2,
        "emp_b1": emp_b1,
        "uid_a1": uid_a1,
        "uid_a2": uid_a2,
        "uid_b1": uid_b1,
        "coo_a_uid": coo_a_uid,
        "hr_a_uid": hr_a_uid,
        "hr_b_uid": hr_b_uid,
        "dept_head_a1_uid": dept_head_a1_uid,
        "dept_head_a1_emp": dept_head_a1_emp,
        "bm_a1_uid": bm_a1_uid,
        "board_a_uid": board_a_uid,
    }

    async with maker() as s:
        await apply_rls_context(s, bypass_rls=True)
        for sql in (
            "DELETE FROM hr_sop_acknowledgements WHERE employee_id = ANY(:emps)",
            "DELETE FROM hr_sop_publications WHERE published_by_user_id = ANY(:uids)",
            "DELETE FROM hr_reviews WHERE employee_id = ANY(:emps)",
            "DELETE FROM hr_goals WHERE employee_id = ANY(:emps)",
            "DELETE FROM hr_kpi_results WHERE kpi_id IN (SELECT kpi_id FROM hr_kpis WHERE company_id = ANY(:cids))",
            "DELETE FROM hr_kpis WHERE company_id = ANY(:cids)",
            "DELETE FROM hr_reporting_projection WHERE company_id = ANY(:cids)",
            "DELETE FROM hr_export_jobs WHERE requested_by_user_id = ANY(:uids)",
        ):
            await s.execute(
                text(sql),
                {
                    "cids": [cid_a, cid_b],
                    "emps": [emp_a1, emp_a2, dept_head_a1_emp, emp_b1],
                    "uids": [coo_a_uid, hr_a_uid, hr_b_uid, uid_a1, dept_head_a1_uid],
                },
            )
        await s.commit()


@pytest.mark.pg_integration
async def test_pg19_a5_1_h9_sop_tenant_isolation_and_goals_kpi_abac(
    seeded_a5_1_tenants: dict[str, UUID],
) -> None:
    ids = seeded_a5_1_tenants
    coo_a = _hdr(user_id=ids["coo_a_uid"], company_id=ids["cid_a"], roles=["COO"])
    dept_head_a1 = _hdr(user_id=ids["dept_head_a1_uid"], company_id=ids["cid_a"], roles=["DEPARTMENT_HEAD"], employee_id=ids["dept_head_a1_emp"], dept_ids=[ids["d_a1"]])
    dept_head_empty = _hdr(user_id=uuid4(), company_id=ids["cid_a"], roles=["DEPARTMENT_HEAD"], employee_id=uuid4(), dept_ids=[])
    emp_a1 = _hdr(user_id=ids["uid_a1"], company_id=ids["cid_a"], roles=["EMPLOYEE"], employee_id=ids["emp_a1"])
    emp_b1 = _hdr(user_id=ids["uid_b1"], company_id=ids["cid_b"], roles=["EMPLOYEE"], employee_id=ids["emp_b1"])

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        # Company A COO publishes an SOP; Company B employee MUST NOT list or acknowledge it
        sop_res = await client.post(
            "/api/v1/performance/sops",
            json={
                "document_id": str(uuid4()),
                "title": "Alpha Internal Security SOP",
                "audience": {"branch_ids": [str(ids["b_a1"])], "department_ids": [str(ids["d_a1"])], "designation_codes": []},
            },
            headers=coo_a,
        )
        assert sop_res.status_code == 201
        sop_id = sop_res.json()["sop_publication_id"]

        pending_a1 = await client.get("/api/v1/performance/sops/pending", headers=emp_a1)
        assert pending_a1.status_code == 200
        assert any(row["sop_publication_id"] == sop_id for row in pending_a1.json())

        pending_b1 = await client.get("/api/v1/performance/sops/pending", headers=emp_b1)
        assert pending_b1.status_code == 200
        assert all(row["sop_publication_id"] != sop_id for row in pending_b1.json())

        assert (await client.post(f"/api/v1/performance/sops/{sop_id}/acknowledge", headers=emp_b1)).status_code == 404

        # Employee (review.self only) CANNOT overwrite another employee's goals (403 OUT_OF_SCOPE IDOR)
        idor_goals = await client.put(
            "/api/v1/performance/goals",
            json={
                "employee_id": str(ids["emp_a2"]),
                "review_cycle_code": "FY27-Q1",
                "goals": [{"goal_text": "Tampered goal", "weight_pct": "100.00"}],
            },
            headers=emp_a1,
        )
        assert idor_goals.status_code == 403
        assert idor_goals.json()["error"]["code"] == "OUT_OF_SCOPE"

        # Dept Head A1 CANNOT set goals or initiate reviews for Dept A2 employee (403 OUT_OF_SCOPE)
        cross_dept_goals = await client.put(
            "/api/v1/performance/goals",
            json={
                "employee_id": str(ids["emp_a2"]),
                "review_cycle_code": "FY27-Q1",
                "goals": [{"goal_text": "Cross dept goal", "weight_pct": "100.00"}],
            },
            headers=dept_head_a1,
        )
        assert cross_dept_goals.status_code == 403
        assert (
            await client.post(
                "/api/v1/performance/reviews/initiate",
                json={"employee_id": str(ids["emp_a2"]), "review_cycle_code": "FY27-Q1"},
                headers=dept_head_a1,
            )
        ).status_code == 403

        # Dept Head with empty subtree fails closed on KPI listing ([]) and cannot post results to other dept KPI (403)
        kpi_a2 = await client.post(
            "/api/v1/performance/kpis",
            json={
                "kpi_code": "OPS2_SLA",
                "kpi_name": "Ops2 SLA",
                "unit": "PERCENT",
                "owner_department_id": str(ids["d_a2"]),
                "target_value": "95.0000",
                "valid_from": "2027-01-01",
            },
            headers=coo_a,
        )
        assert kpi_a2.status_code == 201
        kpi_empty_res = await client.get("/api/v1/performance/kpis", headers=dept_head_empty)
        assert kpi_empty_res.status_code == 403
        assert kpi_empty_res.json()["error"]["code"] == "OUT_OF_SCOPE"
        assert (
            await client.post(
                "/api/v1/performance/kpi-results",
                json={
                    "kpi_id": kpi_a2.json()["kpi_id"],
                    "period_start": "2027-01-01",
                    "period_end": "2027-01-31",
                    "actual_value": "90.0000",
                },
                headers=dept_head_a1,
            )
        ).status_code == 403


@pytest.mark.pg_integration
async def test_pg19_a5_1_h11_anonymity_fail_closed_branch_abac_and_export_tenant_isolation(
    seeded_a5_1_tenants: dict[str, UUID],
) -> None:
    ids = seeded_a5_1_tenants
    board_a = _hdr(user_id=ids["board_a_uid"], company_id=ids["cid_a"], roles=["BOARD_MEMBER"])
    bm_a1 = _hdr(user_id=ids["bm_a1_uid"], company_id=ids["cid_a"], roles=["BRANCH_MANAGER"], branch_ids=[ids["b_a1"]])
    bm_empty = _hdr(user_id=uuid4(), company_id=ids["cid_a"], roles=["BRANCH_MANAGER"], branch_ids=[])
    hr_a = _hdr(user_id=ids["hr_a_uid"], company_id=ids["cid_a"], roles=["HR_ADMIN"], mfa_verified=True)
    hr_b = _hdr(user_id=ids["hr_b_uid"], company_id=ids["cid_b"], roles=["HR_ADMIN"], mfa_verified=True)

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        # Board Member: metrics consolidated=False is forced consolidated, suppressing B1 (group_size=3 < 5)
        met = await client.post(
            "/api/v1/reports/metrics",
            json={"metric_code": "HEADCOUNT", "from_date": "2027-05-01", "to_date": "2027-05-31", "dimensions": ["branch"], "consolidated": False},
            headers=board_a,
        )
        assert met.status_code == 200
        assert met.json()["suppressed_slice_count"] == 1
        assert len(met.json()["items"]) == 1

        # Board Member: executive-summary with department_id OR export with department dimension is 403 OUT_OF_SCOPE
        assert (
            await client.post(
                "/api/v1/reports/executive-summary",
                json={"from_date": "2027-05-01", "to_date": "2027-05-31", "department_id": str(ids["d_a1"])},
                headers=board_a,
            )
        ).status_code == 403
        assert (
            await client.post(
                "/api/v1/reports/exports",
                json={
                    "report_code": "HEADCOUNT",
                    "from_date": "2027-05-01",
                    "to_date": "2027-05-31",
                    "dimensions": ["department"],
                    "purpose": "Board check",
                },
                headers=board_a,
            )
        ).status_code == 403

        # Branch Manager fail-closed checks
        assert (
            await client.post(
                "/api/v1/reports/executive-summary",
                json={"from_date": "2027-05-01", "to_date": "2027-05-31"},
                headers=bm_empty,
            )
        ).status_code == 403
        assert (
            await client.post(
                "/api/v1/reports/executive-summary",
                json={"from_date": "2027-05-01", "to_date": "2027-05-31", "branch_id": str(ids["b_a2"])},
                headers=bm_a1,
            )
        ).status_code == 403
        assert (
            await client.post(
                "/api/v1/reports/metrics",
                json={"metric_code": "HEADCOUNT", "from_date": "2027-05-01", "to_date": "2027-05-31", "branch_id": str(ids["b_a2"])},
                headers=bm_a1,
            )
        ).status_code == 403

        # HR_A export creation stamps company_id, HR_B cannot see it, and HR_A expire-stale must NOT touch HR_B stale job
        exp_a = await client.post(
            "/api/v1/reports/exports",
            json={
                "report_code": "HEADCOUNT",
                "from_date": "2027-05-01",
                "to_date": "2027-05-31",
                "dimensions": ["branch"],
                "purpose": "Alpha monthly audit",
            },
            headers=hr_a,
        )
        assert exp_a.status_code == 201
        assert exp_a.json()["filters_json"]["company_id"] == str(ids["cid_a"])

        jobs_b = (await client.get("/api/v1/reports/exports", headers=hr_b)).json()
        assert all(j["export_job_id"] != exp_a.json()["export_job_id"] for j in jobs_b)

        await client.post("/api/v1/reports/exports/expire-stale", headers=hr_a)
        async with get_session_maker()() as s:
            await apply_rls_context(s, bypass_rls=True)
            beta_job = (
                await s.execute(select(HrExportJobs).where(HrExportJobs.requested_by_user_id == ids["hr_b_uid"]))
            ).scalar_one()
            assert beta_job.job_status == "DONE"
