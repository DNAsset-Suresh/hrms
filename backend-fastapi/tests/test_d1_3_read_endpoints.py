"""TDD tests for Module D1 Phase D1.3 — Payroll & Lifecycle GET read endpoints + ABAC/PDP."""

from __future__ import annotations

import json
from collections.abc import AsyncGenerator
from datetime import UTC, date, datetime
from decimal import Decimal
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import apply_rls_context, get_db, get_session_maker
from app.main import create_app
from app.models.h1_org import HrBranches, HrCompanies, HrDesignations
from app.models.h2_employees import HrEmployeeAssignments, HrEmployees
from app.models.h5_attendance import HrAttendancePeriods


def _dev_headers(
    *,
    user_id: UUID,
    company_id: UUID,
    roles: list[str],
    branch_ids: list[UUID] | None = None,
    mfa_verified: bool = True,
    purpose: str | None = None,
) -> dict[str, str]:
    identity = {
        "user_id": str(user_id),
        "company_id": str(company_id),
        "roles": roles,
        "assigned_branch_ids": [str(b) for b in (branch_ids or [])],
        "department_subtree_ids": [],
        "team_ids": [],
        "mfa_verified": mfa_verified,
    }
    headers = {"X-Dev-Identity": json.dumps(identity)}
    if purpose:
        headers["X-Access-Purpose"] = purpose
    return headers


async def _seed_company_pair(session: AsyncSession) -> dict[str, UUID]:
    cid_a, cid_b = uuid4(), uuid4()
    b1, b2, b_other = uuid4(), uuid4(), uuid4()
    desig_a, desig_b = uuid4(), uuid4()
    emp_a1, emp_a2, emp_b = uuid4(), uuid4(), uuid4()

    session.add_all(
        [
            HrCompanies(
                company_id=cid_a,
                organisation_id=uuid4(),
                company_code=f"A{uuid4().hex[:6]}",
                legal_name="Alpha Payroll Corp",
                payroll_currency="INR",
                company_status="ACTIVE",
            ),
            HrCompanies(
                company_id=cid_b,
                organisation_id=uuid4(),
                company_code=f"B{uuid4().hex[:6]}",
                legal_name="Beta Isolated Corp",
                payroll_currency="INR",
                company_status="ACTIVE",
            ),
        ]
    )
    await session.flush()
    session.add_all(
        [
            HrDesignations(
                designation_id=desig_a,
                company_id=cid_a,
                designation_code="EXEC",
                title="Executive",
                role_category="BRANCH_FUNCTIONAL",
                is_active=True,
            ),
            HrDesignations(
                designation_id=desig_b,
                company_id=cid_b,
                designation_code="EXEC",
                title="Executive",
                role_category="BRANCH_FUNCTIONAL",
                is_active=True,
            ),
            HrBranches(
                branch_id=b1,
                company_id=cid_a,
                office_id=uuid4(),
                branch_code=f"B1{uuid4().hex[:5]}",
                branch_name="Chennai North",
                is_head_office=True,
                reporting_pattern="HEAD_OFFICE",
                branch_status="ACTIVE",
            ),
            HrBranches(
                branch_id=b2,
                company_id=cid_a,
                office_id=uuid4(),
                branch_code=f"B2{uuid4().hex[:5]}",
                branch_name="Madurai South",
                is_head_office=False,
                reporting_pattern="SMALL_BRANCH",
                branch_status="ACTIVE",
            ),
            HrBranches(
                branch_id=b_other,
                company_id=cid_b,
                office_id=uuid4(),
                branch_code=f"BO{uuid4().hex[:5]}",
                branch_name="Beta Branch",
                is_head_office=True,
                reporting_pattern="HEAD_OFFICE",
                branch_status="ACTIVE",
            ),
        ]
    )
    await apply_rls_context(session, bypass_rls=True)
    session.add_all(
        [
            HrEmployees(
                employee_id=emp_a1,
                company_id=cid_a,
                employee_number=f"EA1-{uuid4().hex[:4]}",
                first_name="Asha",
                last_name="Sundar",
                employment_type="PERMANENT",
                joining_date=date(2026, 1, 1),
                employee_status="ACTIVE",
                sensitivity_class="INTERNAL",
            ),
            HrEmployees(
                employee_id=emp_a2,
                company_id=cid_a,
                employee_number=f"EA2-{uuid4().hex[:4]}",
                first_name="Kiran",
                last_name="Rao",
                employment_type="PERMANENT",
                joining_date=date(2026, 1, 1),
                employee_status="ACTIVE",
                sensitivity_class="INTERNAL",
            ),
            HrEmployees(
                employee_id=emp_b,
                company_id=cid_b,
                employee_number=f"EB1-{uuid4().hex[:4]}",
                first_name="Zoya",
                last_name="Khan",
                employment_type="PERMANENT",
                joining_date=date(2026, 1, 1),
                employee_status="ACTIVE",
                sensitivity_class="INTERNAL",
            ),
            HrAttendancePeriods(
                company_id=cid_a,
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
                employee_id=emp_a1, branch_id=b1, designation_id=desig_a, is_primary=True, valid_from=date(2026, 1, 1)
            ),
            HrEmployeeAssignments(
                employee_id=emp_a2, branch_id=b2, designation_id=desig_a, is_primary=True, valid_from=date(2026, 1, 1)
            ),
            HrEmployeeAssignments(
                employee_id=emp_b, branch_id=b_other, designation_id=desig_b, is_primary=True, valid_from=date(2026, 1, 1)
            ),
        ]
    )
    await session.commit()
    return {
        "cid_a": cid_a,
        "cid_b": cid_b,
        "b1": b1,
        "b2": b2,
        "emp_a1": emp_a1,
        "emp_a2": emp_a2,
        "emp_b": emp_b,
    }


@pytest.mark.pg_integration
async def test_pg19_d1_3_payroll_and_separation_get_endpoints_with_pdp_and_abac() -> None:
    maker = get_session_maker()
    app = create_app("api")

    async def _override_db() -> AsyncGenerator[AsyncSession, None]:
        async with maker() as s:
            yield s

    app.dependency_overrides[get_db] = _override_db
    async with maker() as seed_s:
        ids = await _seed_company_pair(seed_s)

    fin_id, approver_id, hr_id, bm1_id, emp_user_id = uuid4(), uuid4(), uuid4(), uuid4(), uuid4()
    fin_a = _dev_headers(
        user_id=fin_id,
        company_id=ids["cid_a"],
        roles=["FINANCIAL_ADMIN"],
        purpose="Payroll & compensation review",
    )
    fin_a_no_purpose = _dev_headers(user_id=fin_id, company_id=ids["cid_a"], roles=["FINANCIAL_ADMIN"])
    fin_b = _dev_headers(
        user_id=uuid4(),
        company_id=ids["cid_b"],
        roles=["FINANCIAL_ADMIN"],
        purpose="Tenant B isolation check",
    )
    hr_a = _dev_headers(user_id=hr_id, company_id=ids["cid_a"], roles=["HR_ADMIN"])
    bm1_a = _dev_headers(
        user_id=bm1_id,
        company_id=ids["cid_a"],
        roles=["BRANCH_MANAGER"],
        branch_ids=[ids["b1"]],
    )
    emp_a = _dev_headers(user_id=emp_user_id, company_id=ids["cid_a"], roles=["EMPLOYEE"])

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        comp_res = await client.post(
            "/api/v1/payroll/components",
            json={
                "component_code": "BASIC",
                "component_type": "EARNING",
                "calculation_type": "FIXED",
                "payslip_order": 1,
            },
            headers=fin_a,
        )
        assert comp_res.status_code == 201
        comp_id = comp_res.json()["component_id"]

        struct_res = await client.post(
            "/api/v1/payroll/structures",
            json={
                "structure_name": "Standard Grade",
                "valid_from": "2026-01-01",
                "components": [{"component_id": comp_id}],
            },
            headers=fin_a,
        )
        assert struct_res.status_code == 201
        struct_id = struct_res.json()["salary_structure_id"]

        sal_res = await client.post(
            "/api/v1/payroll/salaries",
            json={
                "employee_id": str(ids["emp_a1"]),
                "salary_structure_id": struct_id,
                "annual_ctc": "1200000.00",
                "currency_code": "INR",
                "valid_from": "2026-01-01",
                "approved_by_user_id": str(approver_id),
            },
            headers=fin_a,
        )
        assert sal_res.status_code == 201

        rule_res = await client.post(
            "/api/v1/payroll/statutory-rules",
            json={
                "scheme_code": "PF",
                "state_code": "TN",
                "rule_json": {"rate": 0.12},
                "valid_from": "2026-01-01",
                "reviewed_by": "CA Sundaram",
            },
            headers=fin_a,
        )
        assert rule_res.status_code == 201

        period_res = await client.post(
            "/api/v1/payroll/periods",
            json={"period_start": "2026-12-01", "period_end": "2026-12-31", "pay_date": "2027-01-01"},
            headers=fin_a,
        )
        assert period_res.status_code == 201
        period_id = period_res.json()["payroll_period_id"]

        run_res = await client.post(
            "/api/v1/payroll/runs/execute",
            json={"payroll_period_id": period_id, "employee_ids": [str(ids["emp_a1"])]},
            headers=fin_a,
        )
        assert run_res.status_code == 201

        # 6 Payroll GET endpoints
        comp_codes = [r["component_code"] for r in (await client.get("/api/v1/payroll/components", headers=fin_a)).json()]
        assert "BASIC" in comp_codes
        assert [r["salary_structure_id"] for r in (await client.get("/api/v1/payroll/structures", headers=fin_a)).json()] == [struct_id]
        assert [r["reviewed_by"] for r in (await client.get("/api/v1/payroll/statutory-rules", headers=fin_a)).json()] == ["CA Sundaram"]
        assert [r["payroll_period_id"] for r in (await client.get("/api/v1/payroll/periods", headers=fin_a)).json()] == [period_id]

        # RESTRICTED_PAYROLL GETs enforce purpose + MFA and exclude HR_ADMIN/EMPLOYEE
        assert (await client.get("/api/v1/payroll/runs", headers=fin_a_no_purpose)).status_code == 403
        assert (await client.get("/api/v1/payroll/runs", headers=hr_a)).status_code == 403
        assert (await client.get("/api/v1/payroll/salaries", headers=fin_a_no_purpose)).status_code == 403
        assert (await client.get("/api/v1/payroll/salaries", headers=emp_a)).status_code == 403

        runs_list = (await client.get("/api/v1/payroll/runs", headers=fin_a)).json()
        assert len(runs_list) == 1
        assert runs_list[0]["payroll_period_id"] == period_id

        salaries_list = (await client.get("/api/v1/payroll/salaries", headers=fin_a)).json()
        assert len(salaries_list) == 1
        assert Decimal(str(salaries_list[0]["annual_ctc"])) == Decimal("1200000.00")

        # Tenant B sees empty collections
        assert (await client.get("/api/v1/payroll/components", headers=fin_b)).json() == []
        assert (await client.get("/api/v1/payroll/runs", headers=fin_b)).json() == []
        assert (await client.get("/api/v1/payroll/salaries", headers=fin_b)).json() == []

        # Separations GET endpoint with branch ABAC + exit_interview_notes redaction
        for target_emp, note in ((ids["emp_a1"], "B1 confidential interview"), (ids["emp_a2"], "B2 confidential interview")):
            sep_post = await client.post(
                "/api/v1/lifecycle/separations",
                json={
                    "employee_id": str(target_emp),
                    "separation_type": "RESIGNATION",
                    "notice_date": "2026-12-01",
                    "last_working_day": "2026-12-31",
                    "exit_interview_notes": note,
                    "reason": "Relocation",
                },
                headers=hr_a,
            )
            assert sep_post.status_code == 201

        hr_seps = (await client.get("/api/v1/lifecycle/separations", headers=hr_a)).json()
        assert len(hr_seps) == 2
        assert all(s["exit_interview_notes"] is not None for s in hr_seps)

        bm_seps = (await client.get("/api/v1/lifecycle/separations", headers=bm1_a)).json()
        assert len(bm_seps) == 1
        assert bm_seps[0]["employee_id"] == str(ids["emp_a1"])
        assert bm_seps[0]["exit_interview_notes"] is None
