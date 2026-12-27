"""Tests for Module R1.6: notifications inbox, MCP R1 parity tools & 12-role exit gate."""

from __future__ import annotations

import json
from collections.abc import AsyncGenerator
from datetime import date
from unittest.mock import AsyncMock, MagicMock
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker, create_async_engine

from app.core.auth import CallerIdentity, get_caller_identity
from app.core.config import get_settings
from app.db.session import apply_rls_context, get_db
from app.main import create_app
from app.mcp.guardrails import bind_mcp_caller
from app.mcp.server import mcp
from app.mcp.tools import governance_list_policy_decisions
from app.mcp.tools_org_emp import employees_directory_options
from app.mcp.tools_reporting import reporting_list_exports
from app.mcp.tools_time import leave_list_my_balances, leave_list_requests
from app.models.h1_org import HrBranches, HrCompanies, HrDesignations
from app.models.h2_employees import HrEmployeeAssignments, HrEmployees
from app.models.h6_leave import HrLeaveTypes
from app.models.h10_governance import HrAiInteractions
from app.pdp.engine import ResourceContext, evaluate_policy
from app.services.notifications import create_user_notification
from app.worker.r1_jobs import run_probation_and_onboarding_alerts


def _dev_headers(*, user_id: UUID, company_id: UUID, roles: list[str], mfa_verified: bool = True) -> dict[str, str]:
    return {
        "X-Dev-Identity": json.dumps(
            {"user_id": str(user_id), "company_id": str(company_id), "roles": roles, "mfa_verified": mfa_verified}
        )
    }


def _pg_factory() -> tuple[AsyncEngine, async_sessionmaker[AsyncSession]]:
    engine = create_async_engine(get_settings().database_url, echo=False, pool_pre_ping=True)
    return engine, async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)


def test_r1_6_notifications_validation_and_unauthenticated() -> None:
    app = create_app("api")
    unauth_client = TestClient(app)
    assert unauth_client.post("/api/v1/notifications/read-all").status_code == 401

    app.dependency_overrides[get_caller_identity] = lambda: CallerIdentity(
        user_id=uuid4(), company_id=uuid4(), roles=("EMPLOYEE",)
    )
    app.dependency_overrides[get_db] = lambda: object()
    assert TestClient(app).get("/api/v1/notifications?limit=0").status_code == 422

    app.dependency_overrides[get_caller_identity] = lambda: CallerIdentity(
        user_id=uuid4(), company_id=uuid4(), roles=("EMPLOYEE",), is_active=False
    )
    app.dependency_overrides[get_db] = lambda: AsyncMock(spec=AsyncSession)
    denied = TestClient(app).get("/api/v1/notifications/unread-count")
    assert denied.status_code == 403 and denied.json()["error"]["code"] == "INACTIVE_ACCOUNT"


async def test_r1_6_notification_redacts_statutory_values() -> None:
    sess = MagicMock()
    row = await create_user_notification(
        sess,
        company_id=uuid4(),
        recipient_user_id=uuid4(),
        notif_type="hr_update",
        title="Verify PAN ABCDE1234F",
        message="Updated UAN 100200300400 and PAN ABCDE1234F with Bearer secret.tok.val",
        metadata={"annual_ctc": "1200000.00", "window_stage": "T_30"},
    )
    assert row is not None
    assert "ABCDE1234F" not in row.title and "ABCDE1234F" not in row.message
    assert "100200300400" not in row.message and "secret.tok.val" not in row.message
    assert isinstance(row.metadata_json, dict) and row.metadata_json["annual_ctc"] == "[REDACTED]"


async def test_r1_6_mcp_new_tools_registered_and_fail_closed() -> None:
    tool_names = {t.name for t in await mcp.list_tools()}
    for expected in (
        "employees_directory_options",
        "leave_list_my_balances",
        "leave_list_requests",
        "governance_list_policy_decisions",
        "reporting_list_exports",
    ):
        assert expected in tool_names

    emp_caller = CallerIdentity(user_id=uuid4(), company_id=uuid4(), roles=("EMPLOYEE",), employee_id=uuid4())
    with bind_mcp_caller(emp_caller):
        denial = await governance_list_policy_decisions(limit=10)
    assert denial["decision"] == "DENY"
    assert denial["reason_code"] == "MISSING_PERMISSION"


@pytest.mark.parametrize(
    ("role", "action", "sensitivity", "channel", "expected"),
    [
        ("HR_ADMIN", "employee.view", "CONFIDENTIAL", "API", "ALLOW"),
        ("HR_ADMIN", "payroll.finalize", "RESTRICTED_PAYROLL", "API", "DENY"),
        ("OVERALL_ADMIN", "org.configure", "INTERNAL", "API", "ALLOW"),
        ("OVERALL_ADMIN", "employee.view", "CONFIDENTIAL", "API", "DENY"),
        ("FINANCIAL_ADMIN", "payroll.view", "RESTRICTED_PAYROLL", "API", "ALLOW"),
        ("FINANCIAL_ADMIN", "medical_records.view", "RESTRICTED_MEDICAL", "AI", "DENY"),
        ("LEGAL_ADMIN", "employee.legal_case.view", "RESTRICTED_LEGAL", "API", "ALLOW"),
        ("BRANCH_MANAGER", "attendance.exception.review", "INTERNAL", "API", "ALLOW"),
        ("BRANCH_MANAGER", "medical_records.view", "RESTRICTED_MEDICAL", "API", "DENY"),
        ("BRANCH_SUPERVISOR", "team.view", "INTERNAL", "API", "ALLOW"),
        ("DEPARTMENT_HEAD", "leave.approve", "CONFIDENTIAL", "API", "ALLOW"),
        ("DEPARTMENT_MANAGER", "review.manage", "CONFIDENTIAL", "API", "ALLOW"),
        ("TEAM_LEAD", "leave.recommend", "INTERNAL", "AI", "ALLOW"),
        ("EMPLOYEE", "self.view", "CONFIDENTIAL", "API", "ALLOW"),
        ("CTO", "security.audit.view", "INTERNAL", "AI", "ALLOW"),
        ("CFO", "payroll.cost.view", "RESTRICTED_PAYROLL", "API", "ALLOW"),
        ("CEO", "branch.summary.view", "BOARD", "API", "ALLOW"),
        ("COO", "operational.kpi.manage", "INTERNAL", "API", "ALLOW"),
        ("BOARD_MEMBER", "board.documents.view", "BOARD", "API", "ALLOW"),
        ("BOARD_CHAIRPERSON", "employee.view", "RESTRICTED_MEDICAL", "AI", "DENY"),
    ],
)
def test_r1_6_r1_12_role_data_protection_matrix(
    role: str, action: str, sensitivity: str, channel: str, expected: str
) -> None:
    cid, br_id, dept_id, team_id, emp_id = uuid4(), uuid4(), uuid4(), uuid4(), uuid4()
    caller = CallerIdentity(
        user_id=uuid4(),
        company_id=cid,
        roles=(role,),
        employee_id=emp_id,
        assigned_branch_ids=(br_id,),
        department_subtree_ids=(dept_id,),
        team_ids=(team_id,),
        mfa_verified=True,
    )
    res = ResourceContext(
        resource_type="R1_MATRIX_CHECK",
        company_id=cid,
        sensitivity_class=sensitivity,  # type: ignore[arg-type]
        branch_id=br_id,
        department_id=dept_id,
        team_id=team_id,
        owner_employee_id=emp_id,
        aggregation_level="consolidated" if "BOARD" in role else "individual",
        group_size=6 if "BOARD" in role else None,
        domain="governance" if role == "CTO" or action == "org.configure" else ("consolidated" if "BOARD" in role else "hr"),
    )
    purpose = "Exit-gate matrix audit" if sensitivity.startswith("RESTRICTED_") else None
    verdict = evaluate_policy(caller, res, action, channel=channel, purpose=purpose)  # type: ignore[arg-type]
    assert verdict.decision == expected


async def _seed_notifications_and_mcp_fixture(maker: async_sessionmaker[AsyncSession]) -> dict[str, UUID]:
    ids = {
        "cid_a": uuid4(), "cid_b": uuid4(), "br_a": uuid4(), "br_b": uuid4(), "desig": uuid4(),
        "emp_a1": uuid4(), "emp_a2": uuid4(), "uid_a1": uuid4(), "uid_a2": uuid4(), "uid_b1": uuid4(),
        "uid_cto": uuid4(), "uid_oa": uuid4(),
    }
    async with maker() as s:
        s.add_all([
            HrCompanies(company_id=ids["cid_a"], organisation_id=uuid4(), company_code=f"N6A{uuid4().hex[:5]}", legal_name="N6 A", payroll_currency="INR", company_status="ACTIVE"),
            HrCompanies(company_id=ids["cid_b"], organisation_id=uuid4(), company_code=f"N6B{uuid4().hex[:5]}", legal_name="N6 B", payroll_currency="INR", company_status="ACTIVE"),
        ])
        await s.flush()
        s.add(HrDesignations(designation_id=ids["desig"], company_id=ids["cid_a"], designation_code="EMPLOYEE", title="Employee", role_category="DEPARTMENT_HIERARCHY", is_active=True))
        s.add_all([
            HrBranches(branch_id=ids["br_a"], company_id=ids["cid_a"], office_id=uuid4(), branch_code=f"N1{uuid4().hex[:5]}", branch_name="N1", is_head_office=True, reporting_pattern="HEAD_OFFICE", branch_status="ACTIVE"),
            HrBranches(branch_id=ids["br_b"], company_id=ids["cid_b"], office_id=uuid4(), branch_code=f"N2{uuid4().hex[:5]}", branch_name="N2", is_head_office=True, reporting_pattern="HEAD_OFFICE", branch_status="ACTIVE"),
        ])
        s.add(HrLeaveTypes(company_id=ids["cid_a"], leave_code="EL", leave_name="Earned Leave", is_paid=True, allows_half_day=True))
        await s.flush()
        await apply_rls_context(s, bypass_rls=True)
        s.add_all([
            HrEmployees(employee_id=ids["emp_a1"], company_id=ids["cid_a"], employee_number=f"N6-{uuid4().hex[:4]}", user_id=ids["uid_a1"], first_name="Kavya", employment_type="PERMANENT", joining_date=date(2026, 1, 1), probation_end_date=date(2027, 1, 15), employee_status="ACTIVE", sensitivity_class="CONFIDENTIAL"),
            HrEmployees(employee_id=ids["emp_a2"], company_id=ids["cid_a"], employee_number=f"N6-{uuid4().hex[:4]}", user_id=ids["uid_a2"], first_name="Suresh", employment_type="PERMANENT", joining_date=date(2026, 1, 1), employee_status="ACTIVE", sensitivity_class="CONFIDENTIAL"),
        ])
        await s.flush()
        s.add_all([
            HrEmployeeAssignments(employee_id=ids["emp_a1"], branch_id=ids["br_a"], designation_id=ids["desig"], is_primary=True, valid_from=date(2026, 1, 1)),
            HrEmployeeAssignments(employee_id=ids["emp_a2"], branch_id=ids["br_a"], designation_id=ids["desig"], is_primary=True, valid_from=date(2026, 1, 1)),
        ])
        await s.commit()
    return ids


@pytest.mark.pg_integration
async def test_pg19_r1_6_notifications_inbox_rls_worker_alerts_and_dismiss() -> None:
    engine, maker = _pg_factory()
    app = create_app("api")

    async def _override_db() -> AsyncGenerator[AsyncSession, None]:
        async with maker() as s:
            yield s

    app.dependency_overrides[get_db] = _override_db
    try:
        ids = await _seed_notifications_and_mcp_fixture(maker)
        async with maker() as s:
            await apply_rls_context(s, bypass_rls=True)
            await run_probation_and_onboarding_alerts(s, as_of_date=date(2027, 1, 1))
            await run_probation_and_onboarding_alerts(s, as_of_date=date(2027, 1, 1))
            await create_user_notification(s, company_id=ids["cid_a"], recipient_user_id=ids["uid_a1"], notif_type="leave_decision", title="Leave Approved", message="Your 2-day leave request was approved.")
            await s.commit()

        a1_hdrs = _dev_headers(user_id=ids["uid_a1"], company_id=ids["cid_a"], roles=["EMPLOYEE"])
        a2_hdrs = _dev_headers(user_id=ids["uid_a2"], company_id=ids["cid_a"], roles=["EMPLOYEE"])
        b1_hdrs = _dev_headers(user_id=ids["uid_b1"], company_id=ids["cid_b"], roles=["HR_ADMIN"])

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            assert (await client.get("/api/v1/notifications/unread-count", headers=a1_hdrs)).json()["unreadCount"] == 2
            listed = (await client.get("/api/v1/notifications?limit=12", headers=a1_hdrs)).json()
            assert len(listed["items"]) == 2
            nid = listed["items"][0]["id"]
            assert (await client.post(f"/api/v1/notifications/{nid}/read", headers=a2_hdrs)).status_code == 404
            assert (await client.get("/api/v1/notifications?limit=12", headers=b1_hdrs)).json()["items"] == []
            assert (await client.post(f"/api/v1/notifications/{nid}/read", headers=a1_hdrs)).json()["read"] is True
            assert (await client.post("/api/v1/notifications/read-all", headers=a1_hdrs)).json()["unreadCount"] == 0
            assert (await client.delete(f"/api/v1/notifications/{nid}", headers=a1_hdrs)).status_code == 204
            assert len((await client.get("/api/v1/notifications?limit=12", headers=a1_hdrs)).json()["items"]) == 1
    finally:
        await engine.dispose()


@pytest.mark.pg_integration
async def test_pg19_r1_6_mcp_parity_tools_end_to_end_and_audit() -> None:
    engine, maker = _pg_factory()
    try:
        ids = await _seed_notifications_and_mcp_fixture(maker)
        emp_caller = CallerIdentity(user_id=ids["uid_a1"], company_id=ids["cid_a"], roles=("EMPLOYEE",), employee_id=ids["emp_a1"], assigned_branch_ids=(ids["br_a"],))
        cto_caller = CallerIdentity(user_id=ids["uid_cto"], company_id=ids["cid_a"], roles=("CTO",))
        oa_caller = CallerIdentity(user_id=ids["uid_oa"], company_id=ids["cid_a"], roles=("OVERALL_ADMIN",))

        with bind_mcp_caller(emp_caller):
            opts = await employees_directory_options(search="Kavya")
            assert opts["allowed"] is True and len(opts["data"]["items"]) == 1
            assert "annual_ctc" not in opts["data"]["items"][0]
            bals = await leave_list_my_balances()
            assert bals["allowed"] is True and len(bals["data"]["items"]) >= 1
            reqs = await leave_list_requests()
            assert reqs["allowed"] is True and isinstance(reqs["data"]["items"], list)

        with bind_mcp_caller(cto_caller):
            decs = await governance_list_policy_decisions(limit=10)
            exps = await reporting_list_exports(limit=10)
            assert decs["allowed"] is True and isinstance(decs["data"]["items"], list)
            assert exps["allowed"] is True and isinstance(exps["data"]["items"], list)

        with bind_mcp_caller(oa_caller):
            oa_denial = await leave_list_requests()
            assert oa_denial["decision"] == "DENY"
            assert oa_denial["reason_code"] in ("EXPLICIT_DENY", "RESTRICTED_CLASS", "MISSING_PERMISSION")

        async with maker() as verify_s:
            await apply_rls_context(verify_s, bypass_rls=True)
            logs = (await verify_s.execute(select(HrAiInteractions).where(HrAiInteractions.user_id == ids["uid_a1"]))).scalars().all()
            assert len(logs) >= 3
    finally:
        await engine.dispose()
