"""Tests for Module R1.5: H5+H6 completion, H11 export bridge, and R1 worker jobs."""

from __future__ import annotations

import json
import sys
from collections.abc import AsyncGenerator
from datetime import UTC, date, datetime, time, timedelta
from decimal import Decimal
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker, create_async_engine

from app.connectors.registry import build_connector_bundle, get_mock_connector_state
from app.core.auth import CallerIdentity, get_caller_identity
from app.core.config import get_settings
from app.core.errors import ForbiddenError, ValidationAppError
from app.db.session import apply_rls_context, get_db
from app.main import create_app
from app.models.h1_org import HrBranches, HrCompanies, HrDepartments, HrDesignations
from app.models.h2_employees import HrEmployeeAssignments, HrEmployees
from app.models.h5_attendance import (
    HrAttendanceExceptions,
    HrAttendancePeriods,
    HrAttendanceRecords,
    HrHolidayCalendars,
    HrHolidays,
    HrShiftAssignments,
    HrShifts,
)
from app.models.h6_leave import HrLeavePolicies, HrLeaveTypes
from app.models.h10_governance import HrAccessRecertifications
from app.models.h12_district import HrAccessGrants, HrPersonaCatalogue
from app.schemas.time import LeaveDecideRequest
from app.services.reporting.refresh_exports import _safe_export_cell
from app.services.time.leave_ledger import decide_leave
from app.services.time.time_queries import _assert_can_view_employee_balances, list_attendance_exceptions
from app.worker.r1_inbound import process_inbound_event
from app.worker.r1_jobs import (
    _detect_record_anomalies,
    detect_attendance_exceptions,
    run_governance_and_export_housekeeping,
    run_leave_accruals,
    run_probation_and_onboarding_alerts,
)
from app.worker.runner import main as worker_main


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
            {"user_id": str(user_id), "company_id": str(company_id), "roles": roles, "mfa_verified": mfa_verified}
        )
    }
    if purpose:
        headers["X-Access-Purpose"] = purpose
    return headers


def _pg_factory() -> tuple[AsyncEngine, async_sessionmaker[AsyncSession]]:
    engine = create_async_engine(get_settings().database_url, echo=False, pool_pre_ping=True)
    return engine, async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)


def _caller(company_id: UUID, roles: list[str]) -> CallerIdentity:
    return CallerIdentity(
        user_id=uuid4(),
        company_id=company_id,
        roles=tuple(roles),
        mfa_verified=True,
    )


def test_r1_5_time_get_route_validation_bounds() -> None:
    app = create_app("api")
    cid = uuid4()
    app.dependency_overrides[get_caller_identity] = lambda: _caller(cid, ["HR_ADMIN"])
    app.dependency_overrides[get_db] = lambda: AsyncMock(spec=AsyncSession)
    client = TestClient(app)

    assert client.get("/api/v1/attendance/records?limit=0").status_code == 422
    assert client.get("/api/v1/leave/requests?request_status=INVALID").status_code == 422
    assert client.get("/api/v1/attendance/shifts?offset=-1").status_code == 422


async def test_r1_5_leave_decision_over_3_days_requires_hr_admin() -> None:
    cid, req_id, emp_id, lt_id = uuid4(), uuid4(), uuid4(), uuid4()
    req = MagicMock(
        leave_request_id=req_id,
        employee_id=emp_id,
        leave_type_id=lt_id,
        days_requested=Decimal("4.00"),
        request_status="RECOMMENDED",
        from_date=date(2027, 3, 1),
    )
    emp = MagicMock(employee_id=emp_id, company_id=cid, user_id=uuid4())
    assign = MagicMock(branch_id=uuid4(), department_id=uuid4())
    r1, r2, r3 = MagicMock(), MagicMock(), MagicMock()
    r1.scalar_one_or_none.return_value = req
    r2.scalar_one_or_none.return_value = emp
    r3.scalar_one_or_none.return_value = assign
    sess = MagicMock()
    sess.execute = AsyncMock(side_effect=[r1, r2, r3])

    bm_caller = _caller(cid, ["BRANCH_MANAGER"])
    with pytest.raises(ForbiddenError) as exc_info:
        await decide_leave(sess, bm_caller, req_id, LeaveDecideRequest(decision="APPROVED"))
    assert exc_info.value.code == "MISSING_PERMISSION"


async def test_r1_5_flow25_inbound_user_disabled_and_dedup(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("app.worker.r1_inbound.apply_rls_context", AsyncMock())
    # Releasing the leaver's positions is covered against PostgreSQL in test_hr_fr_004_positions.py.
    monkeypatch.setattr("app.worker.r1_inbound._release_seats", AsyncMock())
    emp_id, uid = uuid4(), uuid4()
    emp = MagicMock(employee_id=emp_id, user_id=uid, employee_status="ACTIVE", separation_date=None)
    grant = MagicMock(revoked_at=None)

    r_inbox_none, r_emp, r_grants = MagicMock(), MagicMock(), MagicMock()
    r_inbox_none.scalar_one_or_none.return_value = None
    r_emp.scalar_one_or_none.return_value = emp
    r_grants.scalars.return_value.all.return_value = [grant]

    r_inbox_dup = MagicMock()
    r_inbox_dup.scalar_one_or_none.return_value = MagicMock(message_id="msg-1")

    sess = AsyncMock(spec=AsyncSession)
    sess.execute = AsyncMock(side_effect=[r_inbox_none, r_emp, r_grants, r_inbox_dup])

    first = await process_inbound_event(
        sess, message_id="msg-1", event_type="UserDisabled", source_system="SHARED", correlation_id="c1", payload={"user_id": str(uid)}
    )
    second = await process_inbound_event(
        sess, message_id="msg-1", event_type="UserDisabled", source_system="SHARED", correlation_id="c1", payload={"user_id": str(uid)}
    )
    assert first.status == "PROCESSED"
    assert emp.employee_status == "SEPARATED"
    assert grant.revoked_at is not None
    assert second.status == "DUPLICATE"


def test_r1_5_worker_late_half_day_and_missing_punch_unit() -> None:
    ref = date(2027, 4, 5)
    shift = MagicMock(start_time=time(9, 30), grace_minutes=15)
    assignment = MagicMock(branch_id=uuid4(), department_id=uuid4())
    record = MagicMock(
        attendance_record_id=uuid4(),
        employee_id=uuid4(),
        work_date=ref,
        check_in_at=datetime(2027, 4, 5, 11, 45, tzinfo=UTC),
        check_out_at=None,
        day_status="PRESENT",
    )
    keys: set[tuple[UUID, str]] = set()
    sess = MagicMock()

    created = _detect_record_anomalies(
        sess, record=record, assignment=assignment, shift=shift, existing_keys=keys, ref_date=ref
    )
    again = _detect_record_anomalies(
        sess, record=record, assignment=assignment, shift=shift, existing_keys=keys, ref_date=ref
    )
    assert created == 2
    assert again == 0
    assert record.day_status == "HALF_DAY"


def test_r1_5_worker_cli_invalid_date_exits_cleanly(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sys, "argv", ["runner", "--job", "all", "--date", "bad-date"])
    with pytest.raises(SystemExit) as exc_info:
        worker_main()
    assert exc_info.value.code == 2


async def test_r1_5_out_of_scope_exceptions_and_balances_raise_forbidden(monkeypatch: pytest.MonkeyPatch) -> None:
    cid, br1, br2, dept1, dept2 = uuid4(), uuid4(), uuid4(), uuid4(), uuid4()
    monkeypatch.setattr("app.services.time.time_queries.apply_caller_rls_context", AsyncMock())
    monkeypatch.setattr("app.services.time.time_queries.load_branch_in_company", AsyncMock())
    bm = CallerIdentity(user_id=uuid4(), company_id=cid, roles=("BRANCH_MANAGER",), assigned_branch_ids=(br1,))
    with pytest.raises(ForbiddenError) as exc_info:
        await list_attendance_exceptions(AsyncMock(spec=AsyncSession), bm, branch_id=br2)
    assert exc_info.value.code == "OUT_OF_SCOPE"
    dh = CallerIdentity(user_id=uuid4(), company_id=cid, roles=("DEPARTMENT_HEAD",), department_subtree_ids=(dept1,))
    _assert_can_view_employee_balances(dh, MagicMock(department_id=dept1, team_id=None, branch_id=br1))
    with pytest.raises(ForbiddenError):
        _assert_can_view_employee_balances(dh, MagicMock(department_id=dept2, team_id=None, branch_id=br1))


async def test_r1_5_inbound_validation_and_malformed_payload(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("app.worker.r1_inbound.apply_rls_context", AsyncMock())
    sess = AsyncMock(spec=AsyncSession)
    with pytest.raises(ValidationAppError):
        await process_inbound_event(sess, message_id=" ", event_type="UserDisabled", source_system="SHARED", correlation_id="c1", payload={})
    r_none = MagicMock()
    r_none.scalar_one_or_none.return_value = None
    sess.execute = AsyncMock(return_value=r_none)
    res = await process_inbound_event(sess, message_id="msg-bad", event_type="UserDisabled", source_system="SHARED", correlation_id="c1", payload={"user_id": "not-a-uuid"})
    assert res.status == "IGNORED"


def test_r1_5_export_formula_injection_sanitization() -> None:
    assert _safe_export_cell("=SUM(A1:A2)") == "'=SUM(A1:A2)"
    assert _safe_export_cell("+cmd|' /C calc'!A0") == "'+cmd|' /C calc'!A0"
    assert _safe_export_cell("@evil") == "'@evil"
    assert _safe_export_cell("HEADCOUNT") == "HEADCOUNT"


async def _seed_pg19_r1_5_fixture(maker: async_sessionmaker[AsyncSession]) -> dict[str, UUID]:
    ids = {
        "cid_a": uuid4(), "cid_b": uuid4(), "br_a1": uuid4(), "br_a2": uuid4(), "br_b1": uuid4(),
        "dept_a1": uuid4(), "desig_bm": uuid4(), "desig_dh": uuid4(), "desig_emp": uuid4(),
        "cal_id": uuid4(), "shift_id": uuid4(), "period_id": uuid4(), "lt_id": uuid4(),
        "emp_hr": uuid4(), "emp_bm": uuid4(), "emp_dh": uuid4(), "emp_a1": uuid4(), "emp_a2": uuid4(),
        "uid_hr": uuid4(), "uid_hr_b": uuid4(), "uid_bm": uuid4(), "uid_dh": uuid4(), "uid_a1": uuid4(), "uid_a2": uuid4(),
    }
    async with maker() as s:
        ids["persona_id"] = (await s.execute(select(HrPersonaCatalogue.persona_id).limit(1))).scalar_one()
        s.add_all([
            HrCompanies(company_id=ids["cid_a"], organisation_id=uuid4(), company_code=f"R5A{uuid4().hex[:5]}", legal_name="Co A", payroll_currency="INR", company_status="ACTIVE"),
            HrCompanies(company_id=ids["cid_b"], organisation_id=uuid4(), company_code=f"R5B{uuid4().hex[:5]}", legal_name="Co B", payroll_currency="INR", company_status="ACTIVE"),
        ])
        await s.flush()
        s.add_all([
            HrDesignations(designation_id=ids["desig_bm"], company_id=ids["cid_a"], designation_code="BRANCH_MANAGER", title="Branch Manager", role_category="BRANCH_LEADERSHIP", is_active=True),
            HrDesignations(designation_id=ids["desig_dh"], company_id=ids["cid_a"], designation_code="DEPARTMENT_HEAD", title="Department Head", role_category="DEPARTMENT_HIERARCHY", is_active=True),
            HrDesignations(designation_id=ids["desig_emp"], company_id=ids["cid_a"], designation_code="DEPARTMENT_EMPLOYEE", title="Staff", role_category="BRANCH_WORKFORCE", is_active=True),
            HrHolidayCalendars(holiday_calendar_id=ids["cal_id"], company_id=ids["cid_a"], calendar_name="India HQ 2027", calendar_year=2027),
            HrShifts(shift_id=ids["shift_id"], company_id=ids["cid_a"], shift_code="GEN", start_time=time(9, 30), end_time=time(18, 30), grace_minutes=15, break_minutes=60, week_offs=["SUN"]),
            HrAttendancePeriods(attendance_period_id=ids["period_id"], company_id=ids["cid_a"], period_start=date(2027, 1, 1), period_end=date(2027, 1, 31)),
            HrLeaveTypes(leave_type_id=ids["lt_id"], company_id=ids["cid_a"], leave_code="SL", leave_name="Sick Leave", is_paid=True, allows_half_day=True, requires_document_after_days=2),
        ])
        s.add_all([
            HrBranches(branch_id=ids["br_a1"], company_id=ids["cid_a"], office_id=uuid4(), branch_code=f"B1{uuid4().hex[:5]}", branch_name="Branch A1", is_head_office=False, reporting_pattern="SMALL_BRANCH", holiday_calendar_id=ids["cal_id"], branch_status="ACTIVE"),
            HrBranches(branch_id=ids["br_a2"], company_id=ids["cid_a"], office_id=uuid4(), branch_code=f"B2{uuid4().hex[:5]}", branch_name="Branch A2", is_head_office=False, reporting_pattern="SMALL_BRANCH", holiday_calendar_id=ids["cal_id"], branch_status="ACTIVE"),
            HrBranches(branch_id=ids["br_b1"], company_id=ids["cid_b"], office_id=uuid4(), branch_code=f"B3{uuid4().hex[:5]}", branch_name="Branch B1", is_head_office=True, reporting_pattern="HEAD_OFFICE", branch_status="ACTIVE"),
        ])
        await s.flush()
        s.add(HrDepartments(department_id=ids["dept_a1"], company_id=ids["cid_a"], branch_id=ids["br_a1"], department_code="OPS", department_name="Operations", valid_from=date(2026, 1, 1)))
        await apply_rls_context(s, bypass_rls=True)
        s.add_all([
            HrHolidays(holiday_calendar_id=ids["cal_id"], holiday_date=date(2027, 1, 26), holiday_name="Republic Day", is_optional=False),
            HrShiftAssignments(shift_id=ids["shift_id"], branch_id=ids["br_a1"], valid_from=date(2027, 1, 1)),
            HrLeavePolicies(leave_type_id=ids["lt_id"], annual_entitlement=Decimal("12.00"), accrual_frequency="MONTHLY", encashable=False, approval_chain_json=["RECOMMEND", "APPROVE"], valid_from=date(2027, 1, 1)),
            HrEmployees(employee_id=ids["emp_hr"], company_id=ids["cid_a"], employee_number="R5-HR", user_id=ids["uid_hr"], first_name="Harish", employment_type="PERMANENT", joining_date=date(2026, 1, 1), employee_status="ACTIVE", sensitivity_class="CONFIDENTIAL"),
            HrEmployees(employee_id=ids["emp_bm"], company_id=ids["cid_a"], employee_number="R5-BM", user_id=ids["uid_bm"], first_name="Bala", employment_type="PERMANENT", joining_date=date(2026, 1, 1), employee_status="ACTIVE", sensitivity_class="CONFIDENTIAL"),
            HrEmployees(employee_id=ids["emp_dh"], company_id=ids["cid_a"], employee_number="R5-DH", user_id=ids["uid_dh"], first_name="Dev", employment_type="PERMANENT", joining_date=date(2026, 1, 1), employee_status="ACTIVE", sensitivity_class="CONFIDENTIAL"),
            HrEmployees(employee_id=ids["emp_a1"], company_id=ids["cid_a"], employee_number="R5-A1", user_id=ids["uid_a1"], first_name="Asha", employment_type="PERMANENT", joining_date=date(2026, 1, 1), probation_end_date=date(2027, 1, 15), employee_status="ACTIVE", sensitivity_class="CONFIDENTIAL"),
            HrEmployees(employee_id=ids["emp_a2"], company_id=ids["cid_a"], employee_number="R5-A2", user_id=ids["uid_a2"], first_name="Anil", employment_type="PERMANENT", joining_date=date(2026, 1, 1), employee_status="ACTIVE", sensitivity_class="CONFIDENTIAL"),
        ])
        await s.flush()
        s.add_all([
            HrEmployeeAssignments(employee_id=ids["emp_hr"], branch_id=ids["br_a1"], department_id=ids["dept_a1"], designation_id=ids["desig_bm"], is_primary=True, valid_from=date(2026, 1, 1)),
            HrEmployeeAssignments(employee_id=ids["emp_bm"], branch_id=ids["br_a1"], department_id=ids["dept_a1"], designation_id=ids["desig_bm"], is_primary=True, valid_from=date(2026, 1, 1)),
            HrEmployeeAssignments(employee_id=ids["emp_dh"], branch_id=ids["br_a1"], department_id=ids["dept_a1"], designation_id=ids["desig_dh"], is_primary=True, valid_from=date(2026, 1, 1)),
            HrEmployeeAssignments(employee_id=ids["emp_a1"], branch_id=ids["br_a1"], department_id=ids["dept_a1"], designation_id=ids["desig_emp"], is_primary=True, valid_from=date(2026, 1, 1)),
            HrEmployeeAssignments(employee_id=ids["emp_a2"], branch_id=ids["br_a2"], designation_id=ids["desig_emp"], is_primary=True, valid_from=date(2026, 1, 1)),
        ])
        await s.commit()
    return ids


async def _verify_h5_gets(
    client: httpx.AsyncClient, ids: dict[str, UUID], hr_hdrs: dict[str, str], bm_hdrs: dict[str, str], a1_hdrs: dict[str, str]
) -> None:
    a2_hdrs = _dev_headers(user_id=ids["uid_a2"], company_id=ids["cid_a"], roles=["EMPLOYEE"])
    p_a1 = await client.post("/api/v1/attendance/punch", json={"work_date": "2027-01-05", "punch_kind": "IN", "source": "WEB"}, headers=a1_hdrs)
    assert p_a1.status_code == 200
    assert (await client.post("/api/v1/attendance/punch", json={"work_date": "2027-01-05", "punch_kind": "OUT", "source": "WEB"}, headers=a1_hdrs)).status_code == 200
    assert (await client.post("/api/v1/attendance/punch", json={"work_date": "2027-01-05", "punch_kind": "IN", "source": "WEB"}, headers=a2_hdrs)).status_code == 200
    reg = await client.post("/api/v1/attendance/regularisations", json={"attendance_record_id": p_a1.json()["attendance_record_id"], "requested_in_at": "2027-01-05T03:55:00Z", "requested_out_at": "2027-01-05T13:00:00Z", "reason": "Biometric delay"}, headers=a1_hdrs)
    assert reg.status_code == 201
    assert len((await client.get("/api/v1/attendance/shifts", headers=hr_hdrs)).json()) >= 1
    assert len((await client.get("/api/v1/attendance/shift-assignments", headers=hr_hdrs)).json()) >= 1
    assert len((await client.get("/api/v1/attendance/holiday-calendars", headers=hr_hdrs)).json()) >= 1
    assert len((await client.get(f"/api/v1/attendance/holiday-calendars/{ids['cal_id']}/holidays", headers=hr_hdrs)).json()) == 1
    assert len((await client.get("/api/v1/attendance/periods", headers=hr_hdrs)).json()) >= 1
    rec_resp = await client.get("/api/v1/attendance/records", headers=bm_hdrs)
    assert rec_resp.status_code == 200
    assert {r["employee_id"] for r in rec_resp.json()} <= {
        str(ids["emp_hr"]), str(ids["emp_bm"]), str(ids["emp_dh"]), str(ids["emp_a1"])
    }
    assert (await client.get("/api/v1/attendance/exceptions", headers=bm_hdrs)).status_code == 200
    assert len((await client.get("/api/v1/attendance/regularisations", headers=bm_hdrs)).json()) == 1


async def _verify_h6_leave_and_escalation(
    client: httpx.AsyncClient,
    ids: dict[str, UUID],
    hr_hdrs: dict[str, str],
    bm_hdrs: dict[str, str],
    dh_hdrs: dict[str, str],
    a1_hdrs: dict[str, str],
) -> None:
    up = await client.post("/api/v1/files/upload-url", json={"purpose": "medical", "filename": "med.pdf", "contentType": "application/pdf", "size": 10}, headers=a1_hdrs)
    assert up.status_code == 201
    fid = up.json()["fileId"]
    await client.put(up.json()["uploadUrl"], content=b"%PDF-1.4\n", headers=up.json()["headers"])
    await client.post(f"/api/v1/files/{fid}/complete", headers=a1_hdrs)

    short_lr = await client.post("/api/v1/leave/requests", json={"leave_type_id": str(ids["lt_id"]), "from_date": "2027-01-06", "to_date": "2027-01-07", "reason": "Personal", "confirm_loss_of_pay": True}, headers=a1_hdrs)
    assert short_lr.status_code == 201
    assert (await client.post(f"/api/v1/leave/requests/{short_lr.json()['leave_request_id']}/decide", json={"decision": "APPROVED"}, headers=dh_hdrs)).status_code == 200

    lr = await client.post("/api/v1/leave/requests", json={"leave_type_id": str(ids["lt_id"]), "from_date": "2027-01-11", "to_date": "2027-01-14", "reason": "Fever", "confirm_loss_of_pay": True}, headers=a1_hdrs)
    assert lr.status_code == 201 and lr.json()["days_requested"] == "4.00"
    lr_id = lr.json()["leave_request_id"]
    assert (await client.post(f"/api/v1/leave/requests/{lr_id}/documents", json={"document_id": fid, "is_medical": True, "content_type": "application/pdf", "size_bytes": 10}, headers=a1_hdrs)).status_code == 201
    assert len((await client.get(f"/api/v1/leave/requests?employee_id={ids['emp_a1']}", headers=bm_hdrs)).json()) == 2
    assert (await client.post(f"/api/v1/leave/requests/{lr_id}/recommend", json={"decision": "RECOMMENDED"}, headers=bm_hdrs)).status_code == 200
    assert (await client.post(f"/api/v1/leave/requests/{lr_id}/decide", json={"decision": "APPROVED"}, headers=dh_hdrs)).status_code == 403
    assert (await client.post(f"/api/v1/leave/requests/{lr_id}/decide", json={"decision": "APPROVED"}, headers=hr_hdrs)).json()["request_status"] == "APPROVED"
    assert (await client.get(f"/api/v1/files/{fid}/download", headers=hr_hdrs)).status_code == 200


@pytest.mark.pg_integration
async def test_pg19_r1_5_h5_h6_apis_and_leave_escalation(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setenv("LOCAL_UPLOAD_DIR", str(tmp_path))
    get_settings.cache_clear()
    engine, maker = _pg_factory()
    app = create_app("api")

    async def _override_db() -> AsyncGenerator[AsyncSession, None]:
        async with maker() as s:
            yield s

    app.dependency_overrides[get_db] = _override_db
    try:
        ids = await _seed_pg19_r1_5_fixture(maker)
        hr_hdrs = _dev_headers(user_id=ids["uid_hr"], company_id=ids["cid_a"], roles=["HR_ADMIN"], purpose="R1.5 leave & medical check")
        bm_hdrs = _dev_headers(user_id=ids["uid_bm"], company_id=ids["cid_a"], roles=["BRANCH_MANAGER"])
        dh_hdrs = _dev_headers(user_id=ids["uid_dh"], company_id=ids["cid_a"], roles=["DEPARTMENT_HEAD"])
        a1_hdrs = _dev_headers(user_id=ids["uid_a1"], company_id=ids["cid_a"], roles=["EMPLOYEE"])

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            await _verify_h5_gets(client, ids, hr_hdrs, bm_hdrs, a1_hdrs)
            assert len((await client.get("/api/v1/leave/types", headers=a1_hdrs)).json()) >= 1
            assert len((await client.get("/api/v1/leave/policies", headers=a1_hdrs)).json()) >= 1
            assert len((await client.get(f"/api/v1/leave/balances?employee_id={ids['emp_a1']}", headers=a1_hdrs)).json()) >= 1
            await _verify_h6_leave_and_escalation(client, ids, hr_hdrs, bm_hdrs, dh_hdrs, a1_hdrs)
    finally:
        get_settings.cache_clear()
        await engine.dispose()


@pytest.mark.pg_integration
async def test_pg19_r1_5_h11_export_artifact_suppression_and_isolation(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setenv("LOCAL_UPLOAD_DIR", str(tmp_path))
    get_settings.cache_clear()
    engine, maker = _pg_factory()
    app = create_app("api")

    async def _override_db() -> AsyncGenerator[AsyncSession, None]:
        async with maker() as s:
            yield s

    app.dependency_overrides[get_db] = _override_db
    try:
        ids = await _seed_pg19_r1_5_fixture(maker)
        hr_a_mfa = _dev_headers(user_id=ids["uid_hr"], company_id=ids["cid_a"], roles=["HR_ADMIN"], mfa_verified=True, purpose="Board workforce audit")
        hr_a_nomfa = _dev_headers(user_id=ids["uid_hr"], company_id=ids["cid_a"], roles=["HR_ADMIN"], mfa_verified=False, purpose="Board workforce audit")
        hr_b_mfa = _dev_headers(user_id=ids["uid_hr_b"], company_id=ids["cid_b"], roles=["HR_ADMIN"], mfa_verified=True, purpose="Co B check")

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            assert (await client.post("/api/v1/reports/projections/refresh", json={"from_date": "2027-01-01", "to_date": "2027-01-31"}, headers=hr_a_mfa)).status_code == 200
            masked_job = await client.post("/api/v1/reports/exports", json={"report_code": "HEADCOUNT", "export_format": "CSV", "from_date": "2027-01-01", "to_date": "2027-01-31", "purpose": "Masked summary"}, headers=hr_a_mfa)
            assert masked_job.status_code == 201 and masked_job.json()["job_status"] == "DONE"
            doc_id = masked_job.json()["result_document_id"]
            dl = await client.get(f"/api/v1/files/{doc_id}/download", headers=hr_a_mfa)
            csv_bytes = (await client.get(dl.json()["url"])).text
            assert "SUPPRESSED" in csv_bytes

            assert (await client.post("/api/v1/reports/exports", json={"report_code": "HEADCOUNT", "export_format": "CSV", "from_date": "2027-01-01", "to_date": "2027-01-31", "purpose": "Unmasked check", "is_unmasked": True}, headers=hr_a_nomfa)).status_code == 403
            unmasked = await client.post("/api/v1/reports/exports", json={"report_code": "HEADCOUNT", "export_format": "CSV", "from_date": "2027-01-01", "to_date": "2027-01-31", "purpose": "Unmasked check", "is_unmasked": True}, headers=hr_a_mfa)
            assert unmasked.status_code == 201 and unmasked.json()["result_document_id"] is not None
            assert (await client.get("/api/v1/reports/exports", headers=hr_b_mfa)).json() == []
    finally:
        get_settings.cache_clear()
        await engine.dispose()


@pytest.mark.pg_integration
async def test_pg19_r1_5_worker_jobs_idempotency_and_flow25_user_disabled() -> None:
    engine, maker = _pg_factory()
    mock_bundle = build_connector_bundle(get_settings())
    state = get_mock_connector_state()
    notif_before = len(state.notifications)
    try:
        ids = await _seed_pg19_r1_5_fixture(maker)
        async with maker() as s:
            await apply_rls_context(s, bypass_rls=True)
            s.add(HrAttendanceRecords(employee_id=ids["emp_bm"], work_date=date(2027, 1, 5), check_in_at=datetime(2027, 1, 5, 11, 50, tzinfo=UTC), source="WEB", day_status="PRESENT", attendance_period_id=ids["period_id"]))
            rec = HrAccessRecertifications(campaign_code="Q1-2027", subject_employee_id=ids["emp_a1"], shared_role_id=uuid4(), reviewer_user_id=ids["uid_bm"], decision="PENDING", created_at=datetime.now(UTC) - timedelta(days=45))
            s.add(rec)
            s.add(HrAccessGrants(employee_id=ids["emp_a2"], persona_id=ids["persona_id"], scope_office_id=ids["br_a2"], granted_by_user_id=ids["uid_hr"], reason="Field officer", valid_from=datetime.now(UTC) - timedelta(days=5)))
            await s.commit()

            att1 = await detect_attendance_exceptions(s, target_date=date(2027, 1, 5))
            att2 = await detect_attendance_exceptions(s, target_date=date(2027, 1, 5))
            await detect_attendance_exceptions(s, target_date=date(2027, 1, 26))
            hol_excs = (
                await s.execute(
                    select(HrAttendanceExceptions)
                    .join(HrAttendanceRecords, HrAttendanceRecords.attendance_record_id == HrAttendanceExceptions.attendance_record_id)
                    .where(HrAttendanceRecords.employee_id == ids["emp_a1"], HrAttendanceRecords.work_date == date(2027, 1, 26))
                )
            ).scalars().all()
            assert att1.exceptions_created >= 3 and att2.exceptions_created == 0 and len(hol_excs) == 0

            acc1 = await run_leave_accruals(s, effective_date=date(2027, 1, 1))
            acc2 = await run_leave_accruals(s, effective_date=date(2027, 1, 1))
            assert acc1.entries_created >= 4 and acc2.entries_created == 0

            alerts = await run_probation_and_onboarding_alerts(s, as_of_date=date(2027, 1, 1), connectors=mock_bundle)
            assert alerts.probation_alerts_sent >= 1 and len(state.notifications) > notif_before

            hk = await run_governance_and_export_housekeeping(s)
            assert hk.overdue_recertifications_revoked >= 1

            msg_id = f"f25-{uuid4().hex[:8]}"
            in1 = await process_inbound_event(s, message_id=msg_id, event_type="UserDisabled", source_system="SHARED", correlation_id="f25-c1", payload={"employee_id": str(ids["emp_a2"])})
            in2 = await process_inbound_event(s, message_id=msg_id, event_type="UserDisabled", source_system="SHARED", correlation_id="f25-c1", payload={"employee_id": str(ids["emp_a2"])})
            assert in1.status == "PROCESSED" and in2.status == "DUPLICATE"
            emp_a2_row = (await s.execute(select(HrEmployees).where(HrEmployees.employee_id == ids["emp_a2"]))).scalar_one()
            grant_a2 = (await s.execute(select(HrAccessGrants).where(HrAccessGrants.employee_id == ids["emp_a2"]))).scalar_one()
            assert emp_a2_row.employee_status == "SEPARATED" and grant_a2.revoked_at is not None
    finally:
        await engine.dispose()
