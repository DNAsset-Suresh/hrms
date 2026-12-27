"""Audit Phase A1.2 TDD suite: malformed auth claims, session revocation, payload limits & edge cases."""

from __future__ import annotations

import json
from collections.abc import AsyncGenerator
from datetime import date
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import DEV_SESSION_COOKIE_NAME
from app.core.config import get_settings
from app.core.security_guards import clear_revoked_sessions
from app.db.session import apply_rls_context, get_db, get_session_maker
from app.main import create_app
from app.models.h1_org import HrBranches, HrCompanies, HrDesignations
from app.models.h2_employees import HrEmployeeAssignments, HrEmployees


def test_a1_2_malformed_dev_identity_returns_401_never_500() -> None:
    app = create_app("api")
    client = TestClient(app, raise_server_exceptions=False)

    malformed_headers = [
        "[1, 2, 3]",
        '"a-json-string"',
        json.dumps({"user_id": "not-a-valid-uuid", "roles": ["HR_ADMIN"]}),
        json.dumps({"user_id": str(uuid4()), "roles": 12345}),
        json.dumps({"user_id": str(uuid4()), "roles": ["HR_ADMIN"], "assigned_branch_ids": ["bad-uuid"]}),
    ]
    for raw_hdr in malformed_headers:
        resp = client.get("/api/v1/auth/me", headers={"X-Dev-Identity": raw_hdr})
        assert resp.status_code == 401
        assert resp.json()["error"]["code"] == "UNAUTHORIZED"


def test_a1_2_logout_revokes_replayed_session_cookie() -> None:
    clear_revoked_sessions()
    app = create_app("api")
    uid, cid = uuid4(), uuid4()
    fake_session = MagicMock()
    fake_session.execute = AsyncMock(
        side_effect=[
            MagicMock(scalar_one_or_none=lambda: None),
            MagicMock(scalar_one_or_none=lambda: None),
            MagicMock(scalar_one=lambda: 0),
        ]
    )

    async def _fake_db() -> AsyncGenerator[AsyncSession, None]:
        yield fake_session

    app.dependency_overrides[get_db] = _fake_db
    try:
        client = TestClient(app, raise_server_exceptions=False)
        login = client.post(
            "/api/v1/auth/dev-session",
            json={"user_id": str(uid), "company_id": str(cid), "roles": ["HR_ADMIN"]},
        )
        assert login.status_code == 200
        captured_cookie = login.cookies[DEV_SESSION_COOKIE_NAME]

        # Logout revokes the token digest server-side
        logout = client.post("/api/v1/auth/logout")
        assert logout.status_code == 200
        assert logout.json()["logged_out"] is True

        # Replaying the captured session cookie directly bypassing browser deletion MUST fail 401
        replay_client = TestClient(app, raise_server_exceptions=False)
        replay_client.cookies.set(DEV_SESSION_COOKIE_NAME, captured_cookie)
        replay = replay_client.get("/api/v1/auth/me")
        assert replay.status_code == 401
        assert "revoked" in replay.json()["error"]["message"].lower()
    finally:
        app.dependency_overrides.clear()
        clear_revoked_sessions()


def test_a1_2_payload_size_limit_malformed_json_and_disallowed_method(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("MAX_REQUEST_BODY_BYTES", "512")
    get_settings.cache_clear()
    app = create_app("api")
    try:
        client = TestClient(app, raise_server_exceptions=False)
        hdrs = {"X-Dev-Identity": json.dumps({"user_id": str(uuid4()), "roles": ["HR_ADMIN"]})}

        # 1) Oversized JSON payload rejected 413 PAYLOAD_TOO_LARGE without parsing
        oversized = json.dumps({"user_id": str(uuid4()), "roles": ["HR_ADMIN"], "pad": "x" * 1024})
        res_413 = client.post(
            "/api/v1/auth/dev-session",
            content=oversized,
            headers={"Content-Type": "application/json"},
        )
        assert res_413.status_code == 413
        assert res_413.json()["error"]["code"] == "PAYLOAD_TOO_LARGE"
        assert "correlation_id" in res_413.json()["error"]

        # 2) Malformed JSON body rejected cleanly 422 without stack trace
        res_422 = client.post(
            "/api/v1/auth/dev-session",
            content="{broken-json",
            headers={"Content-Type": "application/json"},
        )
        assert res_422.status_code == 422
        assert res_422.json()["error"]["code"] == "REQUEST_VALIDATION_ERROR"

        # 3) Disallowed HTTP method rejected 405
        res_405 = client.delete("/api/v1/auth/me", headers=hdrs)
        assert res_405.status_code == 405
    finally:
        monkeypatch.delenv("MAX_REQUEST_BODY_BYTES", raising=False)
        get_settings.cache_clear()


@pytest.mark.pg_integration
async def test_pg19_a1_2_mid_session_separation_blocks_privileged_mutation() -> None:
    maker = get_session_maker()
    app = create_app("api")

    async def _override_db() -> AsyncGenerator[AsyncSession, None]:
        async with maker() as s:
            yield s

    app.dependency_overrides[get_db] = _override_db
    try:
        cid, branch_id, desig_id, emp_id, uid = uuid4(), uuid4(), uuid4(), uuid4(), uuid4()
        async with maker() as s:
            s.add(
                HrCompanies(
                    company_id=cid,
                    organisation_id=uuid4(),
                    company_code=f"A{uuid4().hex[:7]}",
                    legal_name="Audit A12 Co",
                    payroll_currency="INR",
                    company_status="ACTIVE",
                )
            )
            await s.flush()
            s.add(
                HrDesignations(
                    designation_id=desig_id,
                    company_id=cid,
                    designation_code="HR_ADMIN",
                    title="HR Admin",
                    role_category="HR",
                    is_active=True,
                )
            )
            s.add(
                HrBranches(
                    branch_id=branch_id,
                    company_id=cid,
                    office_id=uuid4(),
                    branch_code=f"AB{uuid4().hex[:6]}",
                    branch_name="Audit Branch",
                    is_head_office=True,
                    reporting_pattern="HEAD_OFFICE",
                    branch_status="ACTIVE",
                )
            )
            await s.flush()
            await apply_rls_context(s, company_id=cid, branch_ids=["*"])
            s.add(
                HrEmployees(
                    employee_id=emp_id,
                    company_id=cid,
                    employee_number="AUD-12",
                    user_id=uid,
                    first_name="Kiran",
                    last_name="Das",
                    employment_type="PERMANENT",
                    joining_date=date(2026, 1, 1),
                    employee_status="ACTIVE",
                    sensitivity_class="CONFIDENTIAL",
                )
            )
            await s.flush()
            s.add(
                HrEmployeeAssignments(
                    employee_id=emp_id,
                    branch_id=branch_id,
                    designation_id=desig_id,
                    is_primary=True,
                    valid_from=date(2026, 1, 1),
                )
            )
            await s.commit()

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            # 1) Login as active HR_ADMIN
            login = await client.post(
                "/api/v1/auth/dev-session",
                json={"user_id": str(uid), "company_id": str(cid), "roles": ["HR_ADMIN"]},
            )
            assert login.status_code == 200
            csrf_token = login.json()["csrf_token"]

            # 2) Simulate mid-session termination in PostgreSQL
            async with maker() as s2:
                await apply_rls_context(s2, company_id=cid, branch_ids=["*"])
                emp = await s2.get(HrEmployees, emp_id)
                assert emp is not None
                emp.employee_status = "SEPARATED"
                await s2.commit()

            # 3) Existing session cookie MUST immediately fail privileged mutation (is_active=False hydrated)
            blocked = await client.post(
                "/api/v1/files/upload-url",
                json={"purpose": "document", "filename": "x.pdf", "contentType": "application/pdf", "size": 5},
                headers={"X-CSRF-Token": csrf_token},
            )
            assert blocked.status_code == 403
            assert blocked.json()["error"]["code"] == "MISSING_PERMISSION"
    finally:
        app.dependency_overrides.clear()
