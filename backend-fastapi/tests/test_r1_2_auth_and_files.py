"""Tests for Module R1.2: DB identity hydration, /auth/* routes, and /files/* bridge."""

from __future__ import annotations

import json
import time
from collections.abc import AsyncGenerator
from datetime import date
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError as PydanticValidationError
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker, create_async_engine
from starlette.requests import Request

from app.core.auth import (
    DEV_SESSION_COOKIE_NAME,
    CallerIdentity,
    _hydrate_from_request_db,
)
from app.core.config import get_settings
from app.core.crypto import TokenVerificationError, sign_scoped_token, verify_scoped_token
from app.core.errors import AppError
from app.db.session import apply_rls_context, get_db
from app.main import create_app
from app.models.h1_org import HrBranches, HrCompanies, HrDepartments, HrDesignations
from app.models.h2_employees import HrEmployeeAssignments, HrEmployees
from app.models.h10_governance import HrRestrictedAccessLog, HrRoleMappings
from app.schemas.files import FileUploadUrlRequest


def _dev_headers(
    *,
    user_id: UUID,
    company_id: UUID,
    roles: list[str],
    mfa_verified: bool = False,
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


def test_scoped_hmac_token_roundtrip_expiry_and_tamper_checks(monkeypatch: pytest.MonkeyPatch) -> None:
    token = sign_scoped_token({"file_id": "abc"}, scope="file-upload", ttl_seconds=60)
    claims = verify_scoped_token(token, scope="file-upload")
    assert claims["file_id"] == "abc"

    with pytest.raises(TokenVerificationError, match="signature"):
        verify_scoped_token(token, scope="file-download")

    tampered = token[:-4] + ("aaaa" if not token.endswith("aaaa") else "bbbb")
    with pytest.raises(TokenVerificationError, match="signature"):
        verify_scoped_token(tampered, scope="file-upload")

    expired = sign_scoped_token({"file_id": "abc"}, scope="file-upload", ttl_seconds=-1)
    with pytest.raises(TokenVerificationError, match="expired"):
        verify_scoped_token(expired, scope="file-upload")
    assert time.time() > 0


def test_file_upload_schema_rejects_traversal_bad_mime_and_oversize() -> None:
    with pytest.raises(PydanticValidationError, match="Invalid filename"):
        FileUploadUrlRequest(purpose="document", filename="../etc/passwd", contentType="application/pdf", size=100)
    with pytest.raises(PydanticValidationError, match="Unsupported file content type"):
        FileUploadUrlRequest(purpose="document", filename="payload.exe", contentType="application/x-msdownload", size=100)
    with pytest.raises(PydanticValidationError):
        FileUploadUrlRequest(purpose="document", filename="big.pdf", contentType="application/pdf", size=20 * 1024 * 1024)


def test_auth_fails_closed_unauthenticated_and_blocks_dev_endpoints_in_production(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = TestClient(create_app("api"))
    assert client.get("/api/v1/auth/me").status_code == 401
    bad_cookie_client = TestClient(create_app("api"), cookies={DEV_SESSION_COOKIE_NAME: "bad.cookie"})
    assert bad_cookie_client.get("/api/v1/auth/me").status_code == 401

    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("HRMS_FIELD_ENCRYPTION_KEY", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=")
    get_settings.cache_clear()
    try:
        prod_client = TestClient(create_app("api"))
        assert prod_client.get("/api/v1/auth/dev-personas").status_code == 403
        assert prod_client.post(
            "/api/v1/auth/dev-session",
            json={"user_id": str(uuid4()), "roles": ["HR_ADMIN"]},
        ).status_code == 403
    finally:
        monkeypatch.delenv("APP_ENV", raising=False)
        monkeypatch.delenv("HRMS_FIELD_ENCRYPTION_KEY", raising=False)
        get_settings.cache_clear()


async def test_dev_personas_pagination_and_empty_db_dependency_error() -> None:
    app = create_app("api")
    client = TestClient(app, raise_server_exceptions=False)

    bad_limit = client.get("/api/v1/auth/dev-personas?limit=201")
    assert bad_limit.status_code == 422
    assert bad_limit.json()["error"]["code"] == "REQUEST_VALIDATION_ERROR"

    bad_offset = client.get("/api/v1/auth/dev-personas?offset=-1")
    assert bad_offset.status_code == 422
    assert bad_offset.json()["error"]["code"] == "REQUEST_VALIDATION_ERROR"

    async def _empty_db() -> AsyncGenerator[AsyncSession, None]:
        if False:
            yield  # pragma: no cover

    app.dependency_overrides[get_db] = _empty_db
    req = Request({"type": "http", "app": app, "headers": []})
    base = CallerIdentity(user_id=uuid4(), company_id=uuid4(), roles=("EMPLOYEE",))
    with pytest.raises(AppError, match="Database dependency yielded no session.") as exc_info:
        await _hydrate_from_request_db(req, base)
    assert exc_info.value.code == "DB_DEPENDENCY_EMPTY"
    assert exc_info.value.status_code == 500


def test_files_location_header_size_spoof_and_corrupt_metadata(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("LOCAL_UPLOAD_DIR", str(tmp_path))
    get_settings.cache_clear()
    app = create_app("api")
    uid, cid = uuid4(), uuid4()
    fake_session = MagicMock()
    fake_session.execute = AsyncMock(return_value=SimpleNamespace(scalar_one_or_none=lambda: None))
    fake_session.add = MagicMock()
    fake_session.flush = AsyncMock()
    fake_session.commit = AsyncMock()

    async def _fake_db() -> AsyncGenerator[AsyncSession, None]:
        yield fake_session

    app.dependency_overrides[get_db] = _fake_db
    try:
        client = TestClient(app, raise_server_exceptions=False)
        hdrs = _dev_headers(user_id=uid, company_id=cid, roles=["HR_ADMIN"])
        init_resp = client.post(
            "/api/v1/files/upload-url",
            json={"purpose": "document", "filename": "doc.pdf", "contentType": "application/pdf", "size": 5},
            headers=hdrs,
        )
        assert init_resp.status_code == 201
        file_id = init_resp.json()["fileId"]
        assert init_resp.headers["location"] == f"/api/v1/files/{file_id}"

        oversized = client.put(
            init_resp.json()["uploadUrl"], content=b"1234567890", headers=init_resp.json()["headers"]
        )
        assert oversized.status_code == 422

        (tmp_path / f"{file_id}.json").write_text("{corrupt-json", encoding="utf-8")
        corrupt = client.post(f"/api/v1/files/{file_id}/complete", headers=hdrs)
        assert corrupt.status_code == 500
        assert corrupt.json()["error"]["code"] == "CORRUPT_FILE_METADATA"
    finally:
        monkeypatch.delenv("LOCAL_UPLOAD_DIR", raising=False)
        get_settings.cache_clear()


@pytest.mark.pg_integration
async def test_pg19_auth_me_hydrates_scopes_role_mappings_and_separated_lockout() -> None:
    engine, maker = _pg_factory()
    app = create_app("api")

    async def _override_db() -> AsyncGenerator[AsyncSession, None]:
        async with maker() as s:
            yield s

    app.dependency_overrides[get_db] = _override_db
    try:
        cid, branch_id, desig_id = uuid4(), uuid4(), uuid4()
        dept_parent, dept_child = uuid4(), uuid4()
        active_user, sep_user = uuid4(), uuid4()
        active_emp_id, sep_emp_id = uuid4(), uuid4()

        async with maker() as s:
            s.add(HrCompanies(company_id=cid, organisation_id=uuid4(), company_code=f"A{uuid4().hex[:7]}", legal_name="Hydration Co", payroll_currency="INR", company_status="ACTIVE"))
            await s.flush()
            s.add(HrDesignations(designation_id=desig_id, company_id=cid, designation_code="BRANCH_MANAGER", title="Branch Manager", role_category="BRANCH_LEADERSHIP", is_active=True))
            s.add(HrBranches(branch_id=branch_id, company_id=cid, office_id=uuid4(), branch_code=f"BR{uuid4().hex[:6]}", branch_name="Hydration Branch", is_head_office=True, reporting_pattern="HEAD_OFFICE", branch_status="ACTIVE"))
            await s.flush()
            s.add(HrDepartments(department_id=dept_parent, company_id=cid, branch_id=branch_id, department_code="OPS", department_name="Operations", valid_from=date(2027, 1, 1)))
            await s.flush()
            s.add(HrDepartments(department_id=dept_child, company_id=cid, branch_id=branch_id, parent_department_id=dept_parent, department_code="OPS-FLD", department_name="Field Ops", valid_from=date(2027, 1, 1)))
            s.add(HrRoleMappings(designation_id=desig_id, unit_type="ANY", shared_role_id=uuid4(), role_code="BRANCH_MANAGER", mapping_status="APPROVED", proposed_by_user_id=uuid4(), scope_code="BRANCH", allowed_classes=["PUBLIC_DIRECTORY", "INTERNAL"], denied_classes=["RESTRICTED_LEGAL"], version_no=1, approved_by_user_id=uuid4(), valid_from=date(2026, 1, 1)))

            await apply_rls_context(s, company_id=cid, branch_ids=["*"])
            s.add_all([
                HrEmployees(employee_id=active_emp_id, company_id=cid, employee_number="HYD-1", user_id=active_user, first_name="Kavitha", last_name="Rao", employment_type="PERMANENT", joining_date=date(2027, 1, 1), employee_status="ACTIVE", sensitivity_class="CONFIDENTIAL"),
                HrEmployees(employee_id=sep_emp_id, company_id=cid, employee_number="HYD-2", user_id=sep_user, first_name="Former", last_name="Staff", employment_type="PERMANENT", joining_date=date(2027, 1, 1), employee_status="SEPARATED", sensitivity_class="CONFIDENTIAL"),
            ])
            await s.flush()
            s.add(HrEmployeeAssignments(employee_id=active_emp_id, branch_id=branch_id, department_id=dept_parent, designation_id=desig_id, is_primary=True, valid_from=date(2027, 1, 1)))
            await s.commit()

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            me_resp = await client.get("/api/v1/auth/me", headers=_dev_headers(user_id=active_user, company_id=cid, roles=["BRANCH_MANAGER"]))
            assert me_resp.status_code == 200
            me = me_resp.json()
            assert me["employee_id"] == str(active_emp_id)
            assert me["assigned_branch_ids"] == [str(branch_id)]
            assert set(me["department_subtree_ids"]) == {str(dept_parent), str(dept_child)}
            assert "RESTRICTED_LEGAL" in me["explicit_denies"]
            assert me["is_active"] is True
            assert me["employee"]["employee_number"] == "HYD-1"

            sep_me = await client.get("/api/v1/auth/me", headers=_dev_headers(user_id=sep_user, company_id=cid, roles=["HR_ADMIN"]))
            assert sep_me.status_code == 200
            assert sep_me.json()["is_active"] is False

            sep_blocked = await client.post("/api/v1/files/upload-url", json={"purpose": "document", "filename": "note.pdf", "contentType": "application/pdf", "size": 10}, headers=_dev_headers(user_id=sep_user, company_id=cid, roles=["HR_ADMIN"]))
            assert sep_blocked.status_code == 403

            sep_login = await client.post("/api/v1/auth/dev-session", json={"user_id": str(sep_user), "company_id": str(cid), "roles": ["HR_ADMIN"]})
            assert sep_login.status_code == 403
            assert sep_login.json()["error"]["code"] == "EXPLICIT_DENY"

            personas = await client.get("/api/v1/auth/dev-personas")
            assert personas.status_code == 200
            assert any(p["roles"] == ["BOARD_MEMBER"] for p in personas.json())

            login_resp = await client.post("/api/v1/auth/dev-session", json={"user_id": str(active_user), "company_id": str(cid), "roles": ["BRANCH_MANAGER"]})
            assert login_resp.status_code == 200
            assert DEV_SESSION_COOKIE_NAME in login_resp.cookies
            cookie_me = await client.get("/api/v1/auth/me")
            assert cookie_me.status_code == 200
            assert cookie_me.json()["employee_id"] == str(active_emp_id)
            assert (await client.post("/api/v1/auth/logout")).status_code == 200
    finally:
        await engine.dispose()


@pytest.mark.pg_integration
async def test_pg19_files_upload_complete_and_medical_sensitivity_download(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("LOCAL_UPLOAD_DIR", str(tmp_path))
    get_settings.cache_clear()
    engine, maker = _pg_factory()
    app = create_app("api")

    async def _override_db() -> AsyncGenerator[AsyncSession, None]:
        async with maker() as s:
            yield s

    app.dependency_overrides[get_db] = _override_db
    try:
        cid, branch_id, desig_id, emp_id = uuid4(), uuid4(), uuid4(), uuid4()
        emp_user, hr_user, bm_user = uuid4(), uuid4(), uuid4()

        async with maker() as s:
            s.add(HrCompanies(company_id=cid, organisation_id=uuid4(), company_code=f"F{uuid4().hex[:7]}", legal_name="Files Co", payroll_currency="INR", company_status="ACTIVE"))
            await s.flush()
            s.add(HrDesignations(designation_id=desig_id, company_id=cid, designation_code="DEPARTMENT_EMPLOYEE", title="Employee", role_category="BRANCH_WORKFORCE", is_active=True))
            s.add(HrBranches(branch_id=branch_id, company_id=cid, office_id=uuid4(), branch_code=f"FB{uuid4().hex[:6]}", branch_name="Files Branch", is_head_office=True, reporting_pattern="SMALL_BRANCH", branch_status="ACTIVE"))
            await s.flush()
            await apply_rls_context(s, company_id=cid, branch_ids=["*"])
            s.add(HrEmployees(employee_id=emp_id, company_id=cid, employee_number="FIL-1", user_id=emp_user, first_name="Priya", employment_type="PERMANENT", joining_date=date(2027, 1, 1), employee_status="ACTIVE", sensitivity_class="CONFIDENTIAL"))
            await s.flush()
            s.add(HrEmployeeAssignments(employee_id=emp_id, branch_id=branch_id, designation_id=desig_id, is_primary=True, valid_from=date(2027, 1, 1)))
            await s.commit()

        emp_hdrs = _dev_headers(user_id=emp_user, company_id=cid, roles=["EMPLOYEE"])
        hr_no_mfa = _dev_headers(user_id=hr_user, company_id=cid, roles=["HR_ADMIN"], purpose="Medical check")
        hr_mfa = _dev_headers(user_id=hr_user, company_id=cid, roles=["HR_ADMIN"], mfa_verified=True, purpose="Medical verification")
        bm_hdrs = _dev_headers(user_id=bm_user, company_id=cid, roles=["BRANCH_MANAGER"])

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            pdf_bytes = b"%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF"
            init_resp = await client.post("/api/v1/files/upload-url", json={"purpose": "medical", "filename": "cert.pdf", "contentType": "application/pdf", "size": len(pdf_bytes)}, headers=emp_hdrs)
            assert init_resp.status_code == 201
            file_id = init_resp.json()["fileId"]
            assert init_resp.headers["location"] == f"/api/v1/files/{file_id}"
            upload_hdrs = init_resp.json()["headers"]

            assert (await client.put(init_resp.json()["uploadUrl"], content=pdf_bytes, headers={"Content-Type": "application/pdf"})).status_code == 401
            assert (await client.put(init_resp.json()["uploadUrl"], content=pdf_bytes, headers=upload_hdrs)).status_code == 204
            comp = await client.post(f"/api/v1/files/{file_id}/complete", headers=emp_hdrs)
            assert comp.status_code == 200
            assert comp.json()["status"] == "VERIFIED"

            lt_id = (await client.post("/api/v1/leave/types", json={"company_id": str(cid), "leave_code": f"ML{uuid4().hex[:4]}", "leave_name": "Medical", "is_paid": True, "allows_half_day": False, "requires_document_after_days": 1}, headers=hr_mfa)).json()["leave_type_id"]
            await client.post("/api/v1/leave/policies", json={"leave_type_id": lt_id, "annual_entitlement": "12.00", "accrual_frequency": "MONTHLY", "valid_from": "2027-01-01"}, headers=hr_mfa)
            await client.post("/api/v1/leave/accruals", json={"employee_id": str(emp_id), "leave_type_id": lt_id, "days": "5.00", "effective_date": "2027-01-01"}, headers=hr_mfa)
            lr = await client.post("/api/v1/leave/requests", json={"leave_type_id": lt_id, "from_date": "2027-01-10", "to_date": "2027-01-11", "reason": "Sick"}, headers=emp_hdrs)
            assert lr.status_code == 201
            assert (await client.post(f"/api/v1/leave/requests/{lr.json()['leave_request_id']}/documents", json={"document_id": file_id, "is_medical": True, "content_type": "application/pdf", "size_bytes": len(pdf_bytes)}, headers=emp_hdrs)).status_code == 201

            assert (await client.get(f"/api/v1/files/{file_id}/download", headers=bm_hdrs)).status_code == 403
            assert (await client.get(f"/api/v1/files/{file_id}/download", headers=hr_no_mfa)).status_code == 403

            dl_meta = await client.get(f"/api/v1/files/{file_id}/download", headers=hr_mfa)
            assert dl_meta.status_code == 200
            blob_resp = await client.get(dl_meta.json()["url"])
            assert blob_resp.status_code == 200
            assert blob_resp.content == pdf_bytes
            assert blob_resp.headers["x-content-type-options"] == "nosniff"

        async with maker() as verify_s:
            await apply_rls_context(verify_s, company_id=cid, branch_ids=["*"])
            audit_cnt = (await verify_s.execute(select(func.count(HrRestrictedAccessLog.access_log_id)).where(HrRestrictedAccessLog.employee_id == emp_id))).scalar_one()
            assert audit_cnt >= 1
    finally:
        await engine.dispose()
        monkeypatch.delenv("LOCAL_UPLOAD_DIR", raising=False)
        get_settings.cache_clear()
