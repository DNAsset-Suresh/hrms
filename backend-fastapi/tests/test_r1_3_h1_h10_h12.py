"""Tests for Module R1.3: H1 + H10 + H12 read/export APIs, connectors, role mappings & §4.4 PG19 matrix."""

from __future__ import annotations

import json
from collections.abc import AsyncGenerator
from datetime import date
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker, create_async_engine

from app.connectors.mock_roles import mock_role_id
from app.connectors.registry import build_connector_bundle, get_connectors, get_mock_connector_state
from app.core.auth import CallerIdentity, RoleMappingOverride, get_caller_identity
from app.core.config import get_settings
from app.db.session import apply_rls_context, get_db
from app.main import create_app
from app.mcp.guardrails import bind_mcp_caller, execute_pdp_guarded_tool
from app.models.h1_org import (
    HrBoardMeetings,
    HrBoardMembers,
    HrBranches,
    HrCompanies,
    HrDepartments,
    HrDesignations,
    HrPositions,
    HrReportingLines,
    HrTeams,
)
from app.models.h2_employees import HrEmployeeAssignments, HrEmployees
from app.models.h10_governance import HrPolicyDecisions
from app.models.h12_district import HrBranchDistricts
from app.pdp.engine import ResourceContext, evaluate_policy
from app.schemas.org import OrgChartEdge, OrgChartNode, OrgChartResponse
from app.services.organisation.chart import _render_org_chart_csv, _render_org_chart_svg, _safe_csv_cell


def _dev_headers(
    *,
    user_id: UUID,
    company_id: UUID,
    roles: list[str],
    mfa_verified: bool = True,
    purpose: str | None = None,
) -> dict[str, str]:
    headers = {
        "X-Dev-Identity": json.dumps(
            {
                "user_id": str(user_id),
                "company_id": str(company_id),
                "roles": roles,
                "mfa_verified": mfa_verified,
            }
        )
    }
    if purpose:
        headers["X-Access-Purpose"] = purpose
    return headers


def _pg_factory() -> tuple[AsyncEngine, async_sessionmaker[AsyncSession]]:
    engine = create_async_engine(get_settings().database_url, pool_pre_ping=True)
    return engine, async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False, autoflush=False)


def test_org_chart_csv_neutralizes_formula_injection_and_svg_escapes_html() -> None:
    assert _safe_csv_cell("=CMD('calc')") == "'=CMD('calc')"
    assert _safe_csv_cell("+1+2") == "'+1+2"
    assert _safe_csv_cell("-100") == "'-100"
    assert _safe_csv_cell("@SUM(A1)") == "'@SUM(A1)"
    assert _safe_csv_cell("Normal Name") == "Normal Name"

    mgr_id, emp_id, br_id = uuid4(), uuid4(), uuid4()
    chart = OrgChartResponse(
        nodes=[
            OrgChartNode(
                employee_id=emp_id,
                employee_number="E-001",
                display_name="=cmd|<script>alert(1)</script>",
                designation_title="Officer",
                branch_id=br_id,
                branch_name="Chennai HO",
                department_name="Ops",
            )
        ],
        edges=[OrgChartEdge(employee_id=emp_id, manager_employee_id=mgr_id, line_type="SOLID")],
    )
    csv_text = _render_org_chart_csv(chart).decode("utf-8")
    assert "'=cmd|<script>alert(1)</script>" in csv_text
    assert str(mgr_id) in csv_text

    svg_text = _render_org_chart_svg(chart).decode("utf-8")
    assert "<script>" not in svg_text
    assert "&lt;script&gt;" in svg_text


def test_role_mapping_override_and_overall_admin_invariant() -> None:
    cid, br_id = uuid4(), uuid4()
    # Dynamic DB override blocks CONFIDENTIAL for BRANCH_MANAGER
    bm_override = RoleMappingOverride(
        role_code="BRANCH_MANAGER",
        scope_code="BRANCH",
        allowed_classes=("PUBLIC_DIRECTORY", "INTERNAL"),
        denied_classes=("CONFIDENTIAL", "RESTRICTED_PAYROLL", "RESTRICTED_MEDICAL"),
        version_no=2,
    )
    bm_caller = CallerIdentity(
        user_id=uuid4(),
        company_id=cid,
        roles=("BRANCH_MANAGER",),
        assigned_branch_ids=(br_id,),
        role_mapping_overrides=(bm_override,),
    )
    res_conf = ResourceContext(
        resource_type="EMPLOYEE",
        company_id=cid,
        branch_id=br_id,
        sensitivity_class="CONFIDENTIAL",
    )
    assert evaluate_policy(bm_caller, res_conf, "employee.view").reason_code == "EXPLICIT_DENY"

    # Hard invariant: OVERALL_ADMIN never gains RESTRICTED or CONFIDENTIAL even if override attempts it
    malicious_override = RoleMappingOverride(
        role_code="OVERALL_ADMIN",
        scope_code="COMPANY",
        allowed_classes=("PUBLIC_DIRECTORY", "INTERNAL", "CONFIDENTIAL", "RESTRICTED_PAYROLL"),
        denied_classes=(),
        version_no=99,
    )
    admin = CallerIdentity(
        user_id=uuid4(),
        company_id=cid,
        roles=("OVERALL_ADMIN",),
        mfa_verified=True,
        role_mapping_overrides=(malicious_override,),
    )
    res_payroll = ResourceContext(
        resource_type="PAYROLL_RUN",
        company_id=cid,
        sensitivity_class="RESTRICTED_PAYROLL",
        domain="config",
    )
    assert evaluate_policy(admin, res_payroll, "org.configure", purpose="Audit").decision == "DENY"


def test_r1_3_list_endpoints_reject_out_of_bounds_pagination() -> None:
    app = create_app("api")
    cid, uid = uuid4(), uuid4()
    caller = CallerIdentity(
        user_id=uid,
        company_id=cid,
        roles=("HR_ADMIN", "BOARD_MEMBER", "OVERALL_ADMIN", "CTO"),
    )
    fake_session = MagicMock()
    fake_session.execute = AsyncMock(return_value=SimpleNamespace(scalar_one_or_none=lambda: None))
    fake_session.add = MagicMock()
    fake_session.flush = AsyncMock()
    fake_session.commit = AsyncMock()

    async def _fake_db() -> AsyncGenerator[AsyncSession, None]:
        yield fake_session

    app.dependency_overrides[get_caller_identity] = lambda: caller
    app.dependency_overrides[get_db] = _fake_db
    client = TestClient(app)
    hdrs = _dev_headers(user_id=uid, company_id=cid, roles=["HR_ADMIN"])
    for path in (
        "/api/v1/org/teams?limit=201",
        "/api/v1/org/positions?offset=-1",
        "/api/v1/board/members?limit=0",
        "/api/v1/board/meetings?offset=-1",
        "/api/v1/crms-access/grants?limit=500",
        "/api/v1/governance/role-mappings?limit=201",
        "/api/v1/governance/recertifications?offset=-1",
        "/api/v1/governance/policy-decisions?limit=201",
        "/api/v1/governance/restricted-access-logs?limit=0",
    ):
        assert client.get(path, headers=hdrs).status_code == 422


@pytest.mark.pg_integration
async def test_pg19_r1_3_org_board_chart_export_and_crms_connectors() -> None:
    engine, maker = _pg_factory()
    app = create_app("api")
    mock_bundle = build_connector_bundle(get_settings())
    state = get_mock_connector_state()
    deltas_before = len(state.crms_deltas)
    avail_before = len(state.officer_availability)
    audits_before = len(state.audit_events)

    async def _override_db() -> AsyncGenerator[AsyncSession, None]:
        async with maker() as s:
            yield s

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_connectors] = lambda: mock_bundle
    try:
        cid, br_a, br_b = uuid4(), uuid4(), uuid4()
        dept_id, team_id, desig_id, pos_id = uuid4(), uuid4(), uuid4(), uuid4()
        emp_a, emp_b, hr_uid, bm_a_uid, board_uid, oa_uid = (uuid4() for _ in range(6))

        async with maker() as s:
            s.add(HrCompanies(company_id=cid, organisation_id=uuid4(), company_code=f"O{uuid4().hex[:7]}", legal_name="OrgExport Co", payroll_currency="INR", company_status="ACTIVE"))
            await s.flush()
            s.add(HrDesignations(designation_id=desig_id, company_id=cid, designation_code="SITE_INSPECTION_OFFICER", title="Field Officer", role_category="BRANCH_FUNCTIONAL", is_active=True))
            s.add_all([
                HrBranches(branch_id=br_a, company_id=cid, office_id=uuid4(), branch_code=f"OA{uuid4().hex[:6]}", branch_name="Branch Alpha", is_head_office=False, reporting_pattern="SMALL_BRANCH", branch_status="ACTIVE"),
                HrBranches(branch_id=br_b, company_id=cid, office_id=uuid4(), branch_code=f"OB{uuid4().hex[:6]}", branch_name="Branch Beta", is_head_office=False, reporting_pattern="SMALL_BRANCH", branch_status="ACTIVE"),
            ])
            await s.flush()
            s.add(HrDepartments(department_id=dept_id, company_id=cid, branch_id=br_a, department_code="FLD", department_name="Field Ops", valid_from=date(2027, 1, 1)))
            await s.flush()
            s.add(HrTeams(team_id=team_id, department_id=dept_id, team_name="Alpha Field Squad", is_active=True))
            await s.flush()
            s.add(HrPositions(position_id=pos_id, company_id=cid, position_code=f"POS-{uuid4().hex[:8]}", designation_id=desig_id, branch_id=br_a, department_id=dept_id, team_id=team_id, position_status="FILLED", valid_from=date(2027, 1, 1)))
            s.add(HrBranchDistricts(branch_id=br_a, district_code=f"D{uuid4().hex[:5]}".upper(), is_active=True))
            s.add(HrBoardMembers(company_id=cid, user_id=board_uid, board_role="INDEPENDENT_DIRECTOR", committees=["Audit"], term_start=date(2026, 1, 1)))
            s.add(HrBoardMeetings(company_id=cid, meeting_date=date(2027, 2, 15), meeting_type="BOARD", meeting_status="SCHEDULED"))

            await apply_rls_context(s, company_id=cid, branch_ids=["*"])
            s.add_all([
                HrEmployees(employee_id=emp_a, company_id=cid, employee_number="EXP-001", user_id=uuid4(), first_name="=Evil", last_name="Alpha", employment_type="PERMANENT", joining_date=date(2027, 1, 1), employee_status="ACTIVE", sensitivity_class="CONFIDENTIAL"),
                HrEmployees(employee_id=emp_b, company_id=cid, employee_number="EXP-002", user_id=uuid4(), first_name="Safe", last_name="Beta", employment_type="PERMANENT", joining_date=date(2027, 1, 1), employee_status="ACTIVE", sensitivity_class="CONFIDENTIAL"),
            ])
            await s.flush()
            s.add_all([
                HrEmployeeAssignments(employee_id=emp_a, branch_id=br_a, department_id=dept_id, team_id=team_id, designation_id=desig_id, position_id=pos_id, is_primary=True, valid_from=date(2027, 1, 1)),
                HrEmployeeAssignments(employee_id=emp_b, branch_id=br_b, designation_id=desig_id, is_primary=True, valid_from=date(2027, 1, 1)),
                HrReportingLines(employee_id=emp_a, manager_employee_id=emp_b, line_type="SOLID", valid_from=date(2027, 1, 1)),
            ])
            await s.commit()

        hr_hdrs = _dev_headers(user_id=hr_uid, company_id=cid, roles=["HR_ADMIN"])
        oa_hdrs = _dev_headers(user_id=oa_uid, company_id=cid, roles=["OVERALL_ADMIN"])
        board_hdrs = _dev_headers(user_id=board_uid, company_id=cid, roles=["BOARD_MEMBER"])

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            teams = await client.get(f"/api/v1/org/teams?department_id={dept_id}", headers=hr_hdrs)
            assert teams.status_code == 200 and len(teams.json()) == 1

            positions = await client.get(f"/api/v1/org/positions?branch_id={br_a}", headers=hr_hdrs)
            assert positions.status_code == 200 and len(positions.json()) == 1

            csv_resp = await client.get("/api/v1/org/chart/export?format=csv", headers=hr_hdrs)
            assert csv_resp.status_code == 200
            assert csv_resp.headers["x-content-type-options"] == "nosniff"
            assert "'=Evil Alpha" in csv_resp.text

            svg_resp = await client.get("/api/v1/org/chart/export?format=svg", headers=hr_hdrs)
            assert svg_resp.status_code == 200 and "<svg " in svg_resp.text

            assert (await client.get("/api/v1/board/members", headers=oa_hdrs)).status_code == 200
            assert (await client.get("/api/v1/board/meetings", headers=board_hdrs)).status_code == 200
            assert (await client.get("/api/v1/board/meetings", headers=hr_hdrs)).status_code == 403

            loc_resp = await client.put(
                f"/api/v1/districts/field-officers/{emp_a}/base-location",
                json={"latitude": 11.0168, "longitude": 76.9558},
                headers=hr_hdrs,
            )
            assert loc_resp.status_code == 200

            persona_id = UUID("10000000-0000-0000-0000-000000000008")
            grant_resp = await client.post(
                "/api/v1/crms-access/grants",
                json={"employee_id": str(emp_a), "persona_id": str(persona_id), "scope_office_id": str(br_a), "reason": "District rollout"},
                headers=oa_hdrs,
            )
            assert grant_resp.status_code == 201
            grant_id = grant_resp.json()["grant_id"]

            grants_list = await client.get(f"/api/v1/crms-access/grants?employee_id={emp_a}&active_only=true", headers=oa_hdrs)
            assert grants_list.status_code == 200 and len(grants_list.json()) == 1

            rev_resp = await client.post(
                f"/api/v1/crms-access/grants/{grant_id}/revoke",
                json={"reason": "Role ended"},
                headers=oa_hdrs,
            )
            assert rev_resp.status_code == 200 and rev_resp.json()["revoked_at"] is not None

        assert len(state.officer_availability) >= avail_before + 1
        assert len(state.crms_deltas) >= deltas_before + 2
        assert state.crms_deltas[-2].grant_status == "ACTIVE"
        assert state.crms_deltas[-1].grant_status == "REVOKED"
        assert len(state.audit_events) >= audits_before + 3
        assert bm_a_uid != hr_uid
    finally:
        await engine.dispose()


@pytest.mark.pg_integration
async def test_pg19_r1_3_role_mappings_recertification_and_audit_logs() -> None:
    engine, maker = _pg_factory()
    app = create_app("api")

    async def _override_db() -> AsyncGenerator[AsyncSession, None]:
        async with maker() as s:
            yield s

    app.dependency_overrides[get_db] = _override_db
    try:
        cid, br_id = uuid4(), uuid4()
        desig_bm, desig_oa, desig_emp = uuid4(), uuid4(), uuid4()
        admin_a, admin_b, cto_uid, bm_uid, target_uid = (uuid4() for _ in range(5))
        emp_bm, emp_target = uuid4(), uuid4()

        async with maker() as s:
            s.add(HrCompanies(company_id=cid, organisation_id=uuid4(), company_code=f"G{uuid4().hex[:7]}", legal_name="Gov Co", payroll_currency="INR", company_status="ACTIVE"))
            await s.flush()
            s.add_all([
                HrDesignations(designation_id=desig_bm, company_id=cid, designation_code="BRANCH_MANAGER", title="Branch Manager", role_category="BRANCH_LEADERSHIP", is_active=True),
                HrDesignations(designation_id=desig_oa, company_id=cid, designation_code="OVERALL_ADMIN", title="Overall Admin", role_category="CORPORATE_ADMIN", is_active=True),
                HrDesignations(designation_id=desig_emp, company_id=cid, designation_code="DEPARTMENT_EMPLOYEE", title="Employee", role_category="BRANCH_WORKFORCE", is_active=True),
            ])
            s.add(HrBranches(branch_id=br_id, company_id=cid, office_id=uuid4(), branch_code=f"GB{uuid4().hex[:6]}", branch_name="Gov Branch", is_head_office=False, reporting_pattern="SMALL_BRANCH", branch_status="ACTIVE"))
            await s.flush()
            await apply_rls_context(s, company_id=cid, branch_ids=["*"])
            s.add_all([
                HrEmployees(employee_id=emp_bm, company_id=cid, employee_number="GOV-BM", user_id=bm_uid, first_name="Bala", employment_type="PERMANENT", joining_date=date(2027, 1, 1), employee_status="ACTIVE", sensitivity_class="CONFIDENTIAL"),
                HrEmployees(employee_id=emp_target, company_id=cid, employee_number="GOV-EMP", user_id=target_uid, first_name="Target", employment_type="PERMANENT", joining_date=date(2027, 1, 1), employee_status="ACTIVE", sensitivity_class="CONFIDENTIAL"),
            ])
            await s.flush()
            s.add_all([
                HrEmployeeAssignments(employee_id=emp_bm, branch_id=br_id, designation_id=desig_bm, is_primary=True, valid_from=date(2027, 1, 1)),
                HrEmployeeAssignments(employee_id=emp_target, branch_id=br_id, designation_id=desig_emp, is_primary=True, valid_from=date(2027, 1, 1)),
            ])
            await s.commit()

        oa_a_hdrs = _dev_headers(user_id=admin_a, company_id=cid, roles=["OVERALL_ADMIN"])
        oa_b_hdrs = _dev_headers(user_id=admin_b, company_id=cid, roles=["OVERALL_ADMIN"])
        bm_hdrs = _dev_headers(user_id=bm_uid, company_id=cid, roles=["BRANCH_MANAGER"])
        cto_hdrs = _dev_headers(user_id=cto_uid, company_id=cid, roles=["CTO"])

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            # 1. OVERALL_ADMIN cannot be granted RESTRICTED_*
            oa_bad = await client.post(
                "/api/v1/governance/role-mappings",
                json={"designation_id": str(desig_oa), "unit_type": "ANY", "shared_role_id": str(mock_role_id("OVERALL_ADMIN")), "scope_code": "CONFIG_ONLY", "allowed_classes": ["PUBLIC_DIRECTORY", "RESTRICTED_PAYROLL"]},
                headers=oa_a_hdrs,
            )
            assert oa_bad.status_code == 403 and oa_bad.json()["error"]["code"] == "RESTRICTED_CLASS"

            # 2. Create pending BRANCH_MANAGER mapping denying CONFIDENTIAL, enforce SoD on approval
            rm_create = await client.post(
                "/api/v1/governance/role-mappings",
                json={"designation_id": str(desig_bm), "unit_type": "BRANCH", "shared_role_id": str(mock_role_id("BRANCH_MANAGER")), "scope_code": "BRANCH", "allowed_classes": ["PUBLIC_DIRECTORY", "INTERNAL"], "denied_classes": ["CONFIDENTIAL", "RESTRICTED_PAYROLL", "RESTRICTED_MEDICAL"]},
                headers=oa_a_hdrs,
            )
            assert rm_create.status_code == 201 and rm_create.json()["is_approved"] is False
            rm_id = rm_create.json()["role_mapping_id"]
            assert rm_create.headers["location"] == f"/api/v1/governance/role-mappings/{rm_id}"

            assert (await client.post(f"/api/v1/governance/role-mappings/{rm_id}/approve", headers=oa_a_hdrs)).status_code == 403
            rm_app = await client.post(f"/api/v1/governance/role-mappings/{rm_id}/approve", headers=oa_b_hdrs)
            assert rm_app.status_code == 200 and rm_app.json()["is_approved"] is True

            # 3. Verify immediate PDP effect on BOTH policy-test & hydrated live HTTP call
            sim_deny = await client.post(
                "/api/v1/governance/policy-test",
                json={"subject_user_id": str(bm_uid), "company_id": str(cid), "roles": ["BRANCH_MANAGER"], "assigned_branch_ids": [str(br_id)], "action": "employee.view", "resource_type": "EMPLOYEE", "resource_branch_id": str(br_id), "sensitivity_class": "CONFIDENTIAL"},
                headers=oa_a_hdrs,
            )
            assert sim_deny.status_code == 200 and sim_deny.json()["decision"] == "DENY"
            assert (await client.get(f"/api/v1/employees/{emp_target}", headers=bm_hdrs)).status_code == 403

            # 4. Propose and approve v2 restoring CONFIDENTIAL, verify v1 superseded
            rm_v2 = await client.post(
                "/api/v1/governance/role-mappings",
                json={"designation_id": str(desig_bm), "unit_type": "BRANCH", "shared_role_id": str(mock_role_id("BRANCH_MANAGER")), "scope_code": "BRANCH", "allowed_classes": ["PUBLIC_DIRECTORY", "INTERNAL", "CONFIDENTIAL"], "denied_classes": ["RESTRICTED_PAYROLL", "RESTRICTED_MEDICAL"]},
                headers=oa_a_hdrs,
            )
            assert rm_v2.status_code == 201 and rm_v2.json()["version_no"] == 2
            v2_url = f"/api/v1/governance/role-mappings/{rm_v2.json()['role_mapping_id']}/approve"
            assert (await client.post(v2_url, headers=oa_b_hdrs)).status_code == 200
            active_list = await client.get(f"/api/v1/governance/role-mappings?designation_id={desig_bm}&active_only=true", headers=cto_hdrs)
            assert active_list.status_code == 200 and [r["version_no"] for r in active_list.json()] == [2]
            assert (await client.get(f"/api/v1/employees/{emp_target}", headers=bm_hdrs)).status_code == 200

            # 5. Quarterly recertification create -> list -> SoD revoke
            bad_recert = await client.post(
                "/api/v1/governance/recertifications",
                json={"campaign_code": "2027-Q1", "subject_employee_id": str(emp_target), "shared_role_id": str(uuid4()), "reviewer_user_id": str(target_uid)},
                headers=oa_a_hdrs,
            )
            assert bad_recert.status_code == 403 and bad_recert.json()["error"]["code"] == "SOD_VIOLATION"

            recert = await client.post(
                "/api/v1/governance/recertifications",
                json={"campaign_code": "2027-Q1", "subject_employee_id": str(emp_target), "shared_role_id": str(uuid4()), "reviewer_user_id": str(admin_b)},
                headers=oa_a_hdrs,
            )
            assert recert.status_code == 201
            recert_id = recert.json()["recertification_id"]
            assert len((await client.get("/api/v1/governance/recertifications?campaign_code=2027-Q1&decision=PENDING", headers=cto_hdrs)).json()) == 1

            dec = await client.post(f"/api/v1/governance/recertifications/{recert_id}/decide", json={"decision": "REVOKE", "reason": "Access no longer needed"}, headers=oa_b_hdrs)
            assert dec.status_code == 200 and dec.json()["provisioning_request_id"] is not None

            assert len((await client.get("/api/v1/governance/policy-decisions", headers=cto_hdrs)).json()) >= 1
            assert (await client.get("/api/v1/governance/restricted-access-logs", headers=cto_hdrs)).status_code == 200
    finally:
        await engine.dispose()


@pytest.mark.pg_integration
async def test_pg19_r1_3_fsd_4_4_20_cell_matrix_rest_and_mcp() -> None:
    engine, maker = _pg_factory()
    app = create_app("api")

    async def _override_db() -> AsyncGenerator[AsyncSession, None]:
        async with maker() as s:
            yield s

    app.dependency_overrides[get_db] = _override_db
    try:
        cid, br_a, br_b, tester_uid, owner_emp_id = uuid4(), uuid4(), uuid4(), uuid4(), uuid4()
        async with maker() as s:
            s.add(HrCompanies(company_id=cid, organisation_id=uuid4(), company_code=f"M{uuid4().hex[:7]}", legal_name="Matrix Co", payroll_currency="INR", company_status="ACTIVE"))
            await s.flush()
            s.add_all([
                HrBranches(branch_id=br_a, company_id=cid, office_id=uuid4(), branch_code=f"MA{uuid4().hex[:6]}", branch_name="Matrix A", is_head_office=False, reporting_pattern="SMALL_BRANCH", branch_status="ACTIVE"),
                HrBranches(branch_id=br_b, company_id=cid, office_id=uuid4(), branch_code=f"MB{uuid4().hex[:6]}", branch_name="Matrix B", is_head_office=False, reporting_pattern="SMALL_BRANCH", branch_status="ACTIVE"),
            ])
            await s.flush()
            await apply_rls_context(s, company_id=cid, branch_ids=["*"])
            s.add(HrEmployees(employee_id=owner_emp_id, company_id=cid, employee_number="MTX-1", user_id=uuid4(), first_name="Matrix", last_name="Owner", employment_type="PERMANENT", joining_date=date(2027, 1, 1), employee_status="ACTIVE", sensitivity_class="CONFIDENTIAL"))
            await s.commit()

        cells = [
            ("BRANCH_MANAGER", "attendance.exception.review", "ATTENDANCE_EXCEPTION", "INTERNAL", br_a, None, False, "ALLOW"),
            ("BOARD_MEMBER", "attendance.exception.review", "ATTENDANCE_EXCEPTION", "INTERNAL", br_a, None, False, "DENY"),
            ("CTO", "attendance.exception.review", "ATTENDANCE_EXCEPTION", "INTERNAL", br_a, None, False, "DENY"),
            ("HR_ADMIN", "attendance.exception.review", "ATTENDANCE_EXCEPTION", "INTERNAL", br_a, None, False, "ALLOW"),
            ("ASSOCIATE_FINANCE_OFFICER", "attendance.exception.review", "ATTENDANCE_EXCEPTION", "INTERNAL", br_a, None, False, "DENY"),
            ("BRANCH_MANAGER", "payroll.view", "PAYROLL_RESULT", "RESTRICTED_PAYROLL", br_b, "Audit", False, "DENY"),
            ("BOARD_MEMBER", "payroll.view", "PAYROLL_RESULT", "RESTRICTED_PAYROLL", br_b, "Audit", False, "DENY"),
            ("CTO", "payroll.view", "PAYROLL_RESULT", "RESTRICTED_PAYROLL", br_b, "Audit", False, "DENY"),
            ("HR_ADMIN", "payroll.view", "PAYROLL_RESULT", "RESTRICTED_PAYROLL", br_b, "Audit", False, "DENY"),
            ("ASSOCIATE_FINANCE_OFFICER", "payroll.view", "PAYROLL_RESULT", "RESTRICTED_PAYROLL", br_b, "Audit", False, "DENY"),
            ("BRANCH_MANAGER", "medical_records.view", "LEAVE_DOCUMENT", "RESTRICTED_MEDICAL", br_a, "Review", False, "DENY"),
            ("BOARD_MEMBER", "medical_records.view", "LEAVE_DOCUMENT", "RESTRICTED_MEDICAL", br_a, "Review", False, "DENY"),
            ("CTO", "medical_records.view", "LEAVE_DOCUMENT", "RESTRICTED_MEDICAL", br_a, "Review", False, "DENY"),
            ("HR_ADMIN", "medical_records.view", "LEAVE_DOCUMENT", "RESTRICTED_MEDICAL", br_a, "Verify medical cert", False, "ALLOW"),
            ("ASSOCIATE_FINANCE_OFFICER", "medical_records.view", "LEAVE_DOCUMENT", "RESTRICTED_MEDICAL", br_a, "Review", False, "DENY"),
            ("BRANCH_MANAGER", "payroll.finalize", "PAYROLL_RUN", "RESTRICTED_PAYROLL", br_a, "Close", True, "DENY"),
            ("BOARD_MEMBER", "payroll.finalize", "PAYROLL_RUN", "RESTRICTED_PAYROLL", br_a, "Close", True, "DENY"),
            ("CTO", "payroll.finalize", "PAYROLL_RUN", "RESTRICTED_PAYROLL", br_a, "Close", True, "DENY"),
            ("HR_ADMIN", "payroll.finalize", "PAYROLL_RUN", "RESTRICTED_PAYROLL", br_a, "Close", True, "DENY"),
            ("ASSOCIATE_FINANCE_OFFICER", "payroll.finalize", "PAYROLL_RUN", "RESTRICTED_PAYROLL", br_a, "Close", True, "DENY"),
        ]
        hr_hdrs = _dev_headers(user_id=tester_uid, company_id=cid, roles=["HR_ADMIN"])

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            for role, action, res_type, sens, br_id, purpose, high_impact, expected in cells:
                subj_uid, subj_emp = uuid4(), uuid4()
                rest = await client.post(
                    "/api/v1/governance/policy-test",
                    json={"subject_user_id": str(subj_uid), "subject_employee_id": str(subj_emp), "company_id": str(cid), "roles": [role], "assigned_branch_ids": [str(br_a)], "mfa_verified": True, "action": action, "resource_type": res_type, "resource_branch_id": str(br_id), "sensitivity_class": sens, "purpose": purpose},
                    headers=hr_hdrs,
                )
                assert rest.status_code == 200 and rest.json()["decision"] == expected

                async with maker() as mcp_sess:
                    caller = CallerIdentity(user_id=subj_uid, employee_id=subj_emp, company_id=cid, roles=(role,), assigned_branch_ids=(br_a,), mfa_verified=True)
                    res_ctx = ResourceContext(resource_type=res_type, company_id=cid, sensitivity_class=sens, branch_id=br_id, resource_id=uuid4(), owner_employee_id=owner_emp_id)  # type: ignore[arg-type]
                    async def _ok(_db, _c):
                        return {"ok": True}
                    with bind_mcp_caller(caller):
                        mcp_out = await execute_pdp_guarded_tool(actions=(action,), resource=res_ctx, prompt_summary=action, purpose=purpose, handler=_ok, session=mcp_sess, high_impact=high_impact)
                    assert mcp_out["allowed"] is (expected == "ALLOW")

        async with maker() as verify_s:
            logged = (await verify_s.execute(select(func.count(HrPolicyDecisions.decision_id)).where(HrPolicyDecisions.resource_branch_id.in_([br_a, br_b])))).scalar_one()
            assert logged >= 40
    finally:
        await engine.dispose()
