"""Live PostgreSQL 19 integration tests for RLS, triggers, spatial POINT, APIs & worker."""

from __future__ import annotations

import json
from collections.abc import AsyncGenerator
from datetime import UTC, date, datetime
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import delete, func, select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker, create_async_engine

from app.connectors.mock import MockConnectorState, MockEventBusAdapter
from app.core.auth import CallerIdentity
from app.core.config import get_settings
from app.db.session import apply_rls_context, get_db
from app.main import create_app
from app.models.h1_org import HrBranches, HrCompanies, HrDesignations
from app.models.h2_employees import HrEmployeeAssignments, HrEmployees
from app.models.h10_governance import HrPolicyDecisions, HrRestrictedAccessLog
from app.pdp.rls import apply_caller_rls_context, resolve_rls_branch_tokens
from app.worker.runner import relay_pending_outbox_events

pytestmark = pytest.mark.pg_integration


def _dev_headers(
    *,
    user_id: UUID,
    company_id: UUID,
    roles: list[str],
    employee_id: UUID | None = None,
    branch_ids: list[UUID] | None = None,
    mfa_verified: bool = False,
    purpose: str | None = None,
) -> dict[str, str]:
    payload = {
        "user_id": str(user_id),
        "company_id": str(company_id),
        "roles": roles,
        "employee_id": str(employee_id) if employee_id else None,
        "assigned_branch_ids": [str(b) for b in (branch_ids or [])],
        "mfa_verified": mfa_verified,
    }
    headers = {"X-Dev-Identity": json.dumps(payload)}
    if purpose:
        headers["X-Access-Purpose"] = purpose
    return headers


def _pg_session_factory() -> tuple[AsyncEngine, async_sessionmaker[AsyncSession]]:
    settings = get_settings()
    engine = create_async_engine(settings.database_url, pool_pre_ping=True)
    return engine, async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False, autoflush=False)


async def _seed_company_with_designations(
    session: AsyncSession, suffix: str
) -> tuple[UUID, UUID]:
    company_id = uuid4()
    desig_id = uuid4()
    session.add(
        HrCompanies(
            company_id=company_id,
            organisation_id=uuid4(),
            company_code=f"T{suffix[:8]}",
            legal_name=f"Test Company {suffix}",
            payroll_currency="INR",
            company_status="ACTIVE",
        )
    )
    session.add(
        HrDesignations(
            designation_id=desig_id,
            company_id=company_id,
            designation_code="FIELD_OFFICER",
            title="Field Officer",
            role_category="BRANCH_FUNCTIONAL",
            is_active=True,
        )
    )
    await session.commit()
    return company_id, desig_id


def test_resolve_rls_branch_tokens_covers_company_and_branch_roles() -> None:
    cid = uuid4()
    branch_a = uuid4()
    assert resolve_rls_branch_tokens(CallerIdentity(user_id=uuid4(), company_id=cid, roles=("HR_ADMIN",))) == ["*"]
    assert resolve_rls_branch_tokens(CallerIdentity(user_id=uuid4(), company_id=cid, roles=("CFO",))) == ["*"]
    assert resolve_rls_branch_tokens(
        CallerIdentity(user_id=uuid4(), company_id=cid, roles=("BRANCH_MANAGER",), assigned_branch_ids=(branch_a,))
    ) == [str(branch_a)]
    assert resolve_rls_branch_tokens(CallerIdentity(user_id=uuid4(), company_id=cid, roles=("EMPLOYEE",))) == []


async def test_pg19_reference_seeds_role_privileges_and_immutability_trigger() -> None:
    engine, maker = _pg_session_factory()
    try:
        async with maker() as session:
            role_row = (
                await session.execute(
                    text("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user")
                )
            ).one()
            assert role_row.rolsuper is False
            assert role_row.rolbypassrls is False

            counts = (
                await session.execute(
                    text(
                        "SELECT "
                        "(SELECT count(*) FROM hr_sensitivity_classes) AS sc, "
                        "(SELECT count(*) FROM hr_access_scopes) AS scopes, "
                        "(SELECT count(*) FROM hr_persona_catalogue) AS personas"
                    )
                )
            ).one()
            assert counts.sc == 7
            assert counts.scopes == 8
            assert counts.personas == 9

            dec_id = uuid4()
            session.add(
                HrPolicyDecisions(
                    decision_id=dec_id,
                    subject_user_id=uuid4(),
                    action="employee.view",
                    resource_type="EMPLOYEE",
                    sensitivity_class="CONFIDENTIAL",
                    channel="API",
                    decision="ALLOW",
                    reason_code="ALLOWED",
                    decided_at=datetime(2027, 1, 10, tzinfo=UTC),
                    correlation_id="pg-trig-test",
                )
            )
            await session.commit()

            with pytest.raises(DBAPIError, match="append-only"):
                await session.execute(
                    delete(HrPolicyDecisions).where(HrPolicyDecisions.decision_id == dec_id)
                )
            await session.rollback()
    finally:
        await engine.dispose()


async def test_pg19_rls_isolates_company_and_branch_rows() -> None:
    engine, maker = _pg_session_factory()
    try:
        async with maker() as session:
            comp_a, desig_a = await _seed_company_with_designations(session, uuid4().hex)
            comp_b, desig_b = await _seed_company_with_designations(session, uuid4().hex)
            branch_a, branch_b, branch_other = uuid4(), uuid4(), uuid4()
            session.add_all([
                HrBranches(branch_id=branch_a, company_id=comp_a, office_id=uuid4(), branch_code=f"A{uuid4().hex[:6]}", branch_name="Branch A", is_head_office=True, reporting_pattern="HEAD_OFFICE", branch_status="ACTIVE"),
                HrBranches(branch_id=branch_b, company_id=comp_a, office_id=uuid4(), branch_code=f"B{uuid4().hex[:6]}", branch_name="Branch B", is_head_office=False, reporting_pattern="SMALL_BRANCH", branch_status="ACTIVE"),
                HrBranches(branch_id=branch_other, company_id=comp_b, office_id=uuid4(), branch_code=f"O{uuid4().hex[:6]}", branch_name="Branch O", is_head_office=True, reporting_pattern="HEAD_OFFICE", branch_status="ACTIVE"),
            ])
            await session.flush()

            await apply_rls_context(session, company_id=comp_a, branch_ids=["*"])
            emp_a = HrEmployees(company_id=comp_a, employee_number="E-A1", first_name="Asha", employment_type="PERMANENT", joining_date=date(2027, 1, 1), employee_status="ACTIVE", sensitivity_class="CONFIDENTIAL")
            emp_b = HrEmployees(company_id=comp_a, employee_number="E-B1", first_name="Bala", employment_type="PERMANENT", joining_date=date(2027, 1, 1), employee_status="ACTIVE", sensitivity_class="CONFIDENTIAL")
            session.add_all([emp_a, emp_b])
            await session.flush()
            session.add_all([
                HrEmployeeAssignments(employee_id=emp_a.employee_id, branch_id=branch_a, designation_id=desig_a, is_primary=True, valid_from=date(2027, 1, 1)),
                HrEmployeeAssignments(employee_id=emp_b.employee_id, branch_id=branch_b, designation_id=desig_a, is_primary=True, valid_from=date(2027, 1, 1)),
            ])
            await session.commit()

            await apply_rls_context(session, company_id=comp_b, branch_ids=["*"])
            emp_o = HrEmployees(company_id=comp_b, employee_number="E-O1", first_name="Other", employment_type="PERMANENT", joining_date=date(2027, 1, 1), employee_status="ACTIVE", sensitivity_class="CONFIDENTIAL")
            session.add(emp_o)
            await session.flush()
            session.add(HrEmployeeAssignments(employee_id=emp_o.employee_id, branch_id=branch_other, designation_id=desig_b, is_primary=True, valid_from=date(2027, 1, 1)))
            await session.commit()

            # Unscoped session sees 0 RLS rows
            await apply_rls_context(session, company_id=None, branch_ids=None)
            assert (await session.execute(select(func.count(HrEmployees.employee_id)))).scalar_one() == 0

            # HR Admin of comp_a sees both A and B, never comp_b
            hr_a = CallerIdentity(user_id=uuid4(), company_id=comp_a, roles=("HR_ADMIN",))
            await apply_caller_rls_context(session, hr_a)
            assert (await session.execute(select(func.count(HrEmployeeAssignments.assignment_id)))).scalar_one() == 2

            # Branch Manager of branch_a sees only branch_a assignment
            bm_a = CallerIdentity(user_id=uuid4(), company_id=comp_a, roles=("BRANCH_MANAGER",), assigned_branch_ids=(branch_a,))
            await apply_caller_rls_context(session, bm_a)
            visible = (await session.execute(select(HrEmployeeAssignments.branch_id))).scalars().all()
            assert visible == [branch_a]
    finally:
        await engine.dispose()


async def _create_org_and_employee_via_api(
    client: httpx.AsyncClient, company_id: UUID, desig_id: UUID, hr_user: UUID
) -> tuple[UUID, UUID, UUID]:
    admin_hdrs = _dev_headers(user_id=uuid4(), company_id=company_id, roles=["OVERALL_ADMIN"])
    hr_hdrs = _dev_headers(user_id=hr_user, company_id=company_id, roles=["HR_ADMIN"], mfa_verified=True)
    company = (await client.get(f"/api/v1/org/companies/{company_id}", headers=admin_hdrs)).json()
    offices = []
    for code in ("OFF-1", "OFF-2"):
        office = await client.post("/api/v1/org/shared-offices", json={"organisation_id": company["organisation_id"], "office_code": code, "office_name": code}, headers=admin_hdrs)
        assert office.status_code == 201, office.text
        offices.append(office.json()["office_id"])
    b1_res = await client.post("/api/v1/org/branches", json={"company_id": str(company_id), "office_id": offices[0], "branch_code": f"B1{uuid4().hex[:5]}", "branch_name": "Branch 1", "is_head_office": True, "reporting_pattern": "HEAD_OFFICE"}, headers=admin_hdrs)
    assert b1_res.status_code == 201
    b1 = b1_res.json()["branch_id"]
    b2_res = await client.post("/api/v1/org/branches", json={"company_id": str(company_id), "office_id": offices[1], "branch_code": f"B2{uuid4().hex[:5]}", "branch_name": "Branch 2", "is_head_office": False, "reporting_pattern": "SMALL_BRANCH"}, headers=admin_hdrs)
    assert b2_res.status_code == 201
    b2 = b2_res.json()["branch_id"]
    d1_res = await client.post("/api/v1/org/departments", json={"company_id": str(company_id), "branch_id": b1, "department_code": f"D1{uuid4().hex[:4]}", "department_name": "Ops", "valid_from": "2027-01-01"}, headers=admin_hdrs)
    assert d1_res.status_code == 201
    d1 = d1_res.json()["department_id"]
    emp_resp = await client.post("/api/v1/employees", json={"company_id": str(company_id), "employee_number": f"BTP-{uuid4().hex[:6]}", "first_name": "Meera", "last_name": "Devi", "employment_type": "PERMANENT", "joining_date": "2027-01-05", "branch_id": b1, "department_id": d1, "designation_id": str(desig_id)}, headers=hr_hdrs)
    assert emp_resp.status_code == 201
    return UUID(b1), UUID(b2), UUID(emp_resp.json()["employee_id"])


async def test_pg19_r1_employee_statutory_location_and_worker_roundtrip() -> None:
    engine, maker = _pg_session_factory()
    app = create_app("api")

    async def _override_db() -> AsyncGenerator[AsyncSession, None]:
        async with maker() as s:
            yield s

    app.dependency_overrides[get_db] = _override_db
    try:
        async with maker() as seed_s:
            cid, desig_id = await _seed_company_with_designations(seed_s, uuid4().hex)
        hr_user = uuid4()

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            branch_1, branch_2, emp_id = await _create_org_and_employee_via_api(client, cid, desig_id, hr_user)
            hr_hdrs = _dev_headers(user_id=hr_user, company_id=cid, roles=["HR_ADMIN"])
            bm1_hdrs = _dev_headers(user_id=uuid4(), company_id=cid, roles=["BRANCH_MANAGER"], branch_ids=[branch_1])
            bm2_hdrs = _dev_headers(user_id=uuid4(), company_id=cid, roles=["BRANCH_MANAGER"], branch_ids=[branch_2])

            assert (await client.get(f"/api/v1/employees/{emp_id}", headers=hr_hdrs)).status_code == 200
            assert (await client.get(f"/api/v1/employees/{emp_id}", headers=bm1_hdrs)).status_code == 200
            assert (await client.get(f"/api/v1/employees/{emp_id}", headers=bm2_hdrs)).status_code == 403

            raw_pan = uuid4().bytes
            pan = (
                f"{''.join(chr(65 + (b % 26)) for b in raw_pan[:5])}"
                f"{int.from_bytes(raw_pan[5:7], 'big') % 9000 + 1000}"
                f"{chr(65 + (raw_pan[7] % 26))}"
            )
            put_stat = await client.put(f"/api/v1/employees/{emp_id}/statutory-ids", json={"id_type": "PAN", "value": pan}, headers=hr_hdrs)
            assert put_stat.status_code == 200

            assert (await client.post(f"/api/v1/employees/{emp_id}/statutory-ids/PAN/unmask", json={"purpose": "Form 16"}, headers=hr_hdrs)).status_code == 403
            hr_mfa = _dev_headers(user_id=hr_user, company_id=cid, roles=["HR_ADMIN"], mfa_verified=True)
            unmask = await client.post(f"/api/v1/employees/{emp_id}/statutory-ids/PAN/unmask", json={"purpose": "Form 16"}, headers=hr_mfa)
            assert unmask.status_code == 200
            assert unmask.json()["value"] == pan

            loc_resp = await client.put(f"/api/v1/districts/field-officers/{emp_id}/base-location", json={"latitude": 11.0168, "longitude": 76.9558}, headers=hr_hdrs)
            assert loc_resp.status_code == 200

        async with maker() as verify_s:
            await apply_rls_context(verify_s, company_id=cid, branch_ids=["*"])
            logs = (await verify_s.execute(select(func.count(HrRestrictedAccessLog.access_log_id)).where(HrRestrictedAccessLog.employee_id == emp_id))).scalar_one()
            assert logs >= 1
            bus = MockEventBusAdapter(MockConnectorState())
            summary = await relay_pending_outbox_events(verify_s, bus, batch_size=50)
            assert summary.published >= 1
    finally:
        await engine.dispose()


async def test_pg19_attendance_exception_review_and_leave_medical_rls() -> None:
    engine, maker = _pg_session_factory()
    app = create_app("api")

    async def _override_db() -> AsyncGenerator[AsyncSession, None]:
        async with maker() as s:
            yield s

    app.dependency_overrides[get_db] = _override_db
    try:
        async with maker() as seed_s:
            cid, desig_id = await _seed_company_with_designations(seed_s, uuid4().hex)
        hr_user = uuid4()

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            b1, b2, emp_id = await _create_org_and_employee_via_api(client, cid, desig_id, hr_user)
            hr_hdrs = _dev_headers(user_id=hr_user, company_id=cid, roles=["HR_ADMIN"], mfa_verified=True)
            emp_hdrs = _dev_headers(user_id=uuid4(), company_id=cid, roles=["EMPLOYEE"], employee_id=emp_id, branch_ids=[b1])
            bm1_hdrs = _dev_headers(user_id=uuid4(), company_id=cid, roles=["BRANCH_MANAGER"], branch_ids=[b1])
            bm2_hdrs = _dev_headers(user_id=uuid4(), company_id=cid, roles=["BRANCH_MANAGER"], branch_ids=[b2])

            period = await client.post("/api/v1/attendance/periods", json={"company_id": str(cid), "period_start": "2027-01-01", "period_end": "2027-01-31"}, headers=hr_hdrs)
            assert period.status_code == 201
            punch = await client.post("/api/v1/attendance/punch", json={"work_date": "2027-01-12", "punch_kind": "IN"}, headers=emp_hdrs)
            assert punch.status_code == 200
            exc = await client.post("/api/v1/attendance/exceptions", json={"attendance_record_id": punch.json()["attendance_record_id"], "exception_type": "MISSING_PUNCH"}, headers=hr_hdrs)
            assert exc.status_code == 201
            exc_id = exc.json()["exception_id"]

            assert (await client.post(f"/api/v1/attendance/exceptions/{exc_id}/review", json={"review_status": "ACCEPTED"}, headers=bm2_hdrs)).status_code == 404
            assert (await client.post(f"/api/v1/attendance/exceptions/{exc_id}/review", json={"review_status": "ACCEPTED"}, headers=bm1_hdrs)).status_code == 200

            lt_id = (await client.post("/api/v1/leave/types", json={"company_id": str(cid), "leave_code": f"SL{uuid4().hex[:4]}", "leave_name": "Sick", "is_paid": True, "allows_half_day": False, "requires_document_after_days": 1}, headers=hr_hdrs)).json()["leave_type_id"]
            await client.post("/api/v1/leave/policies", json={"leave_type_id": lt_id, "annual_entitlement": "12.00", "accrual_frequency": "MONTHLY", "valid_from": "2027-01-01"}, headers=hr_hdrs)
            await client.post("/api/v1/leave/accruals", json={"employee_id": str(emp_id), "leave_type_id": lt_id, "days": "5.00", "effective_date": "2027-01-01"}, headers=hr_hdrs)
            lr = await client.post("/api/v1/leave/requests", json={"leave_type_id": lt_id, "from_date": "2027-01-15", "to_date": "2027-01-16", "reason": "Fever"}, headers=emp_hdrs)
            assert lr.status_code == 201
            doc = await client.post(f"/api/v1/leave/requests/{lr.json()['leave_request_id']}/documents", json={"document_id": str(uuid4()), "is_medical": True, "content_type": "application/pdf", "size_bytes": 1024}, headers=emp_hdrs)
            assert doc.status_code == 201
            doc_id = doc.json()["leave_document_id"]

            assert (await client.get(f"/api/v1/leave/documents/{doc_id}", headers=bm1_hdrs)).status_code == 403
            hr_doc_hdrs = _dev_headers(user_id=hr_user, company_id=cid, roles=["HR_ADMIN"], mfa_verified=True, purpose="Medical verification")
            assert (await client.get(f"/api/v1/leave/documents/{doc_id}", headers=hr_doc_hdrs)).status_code == 200
    finally:
        await engine.dispose()
