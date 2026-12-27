"""HR-FR-001 tests: multi-company HO, concurrency, shared office_id, closure, and RBAC/ABAC."""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncGenerator
from datetime import date
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker, create_async_engine

from app.connectors.mock import MockConnectorState
from app.connectors.protocols import ConnectorBundle, SharedOfficeRecord
from app.connectors.registry import build_connector_bundle, get_connectors
from app.core.config import Settings, get_settings
from app.db.session import get_db
from app.main import create_app
from app.models.h1_org import HrBranches, HrCompanies, HrDesignations
from app.models.h5_attendance import HrHolidayCalendars
from app.schemas.org import BranchCreate

pytestmark = pytest.mark.pg_integration


def _dev_headers(
    *,
    user_id: UUID,
    company_id: UUID,
    roles: list[str],
    branch_ids: list[UUID] | None = None,
) -> dict[str, str]:
    payload = {
        "user_id": str(user_id),
        "company_id": str(company_id),
        "roles": roles,
        "assigned_branch_ids": [str(b) for b in (branch_ids or [])],
        "mfa_verified": True,
    }
    return {"X-Dev-Identity": json.dumps(payload)}


def _pg_factory() -> tuple[AsyncEngine, async_sessionmaker[AsyncSession]]:
    engine = create_async_engine(get_settings().database_url, pool_pre_ping=True)
    return engine, async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False, autoflush=False)


def _mock_bundle(state: MockConnectorState) -> ConnectorBundle:
    return build_connector_bundle(Settings(integration_mode="mock"), mock_state=state)


async def test_hr_fr_001_multi_company_atomic_ho_branches_and_structure() -> None:
    engine, maker = _pg_factory()
    mock_state = MockConnectorState()
    org_a, org_b = uuid4(), uuid4()
    off_a_ho, off_a_1, off_a_2 = uuid4(), uuid4(), uuid4()
    off_b_ho, off_b_1 = uuid4(), uuid4()
    for oid, code in (
        (off_a_ho, "OFF-A-HO"),
        (off_a_1, "OFF-A-1"),
        (off_a_2, "OFF-A-2"),
    ):
        mock_state.shared_offices[oid] = SharedOfficeRecord(
            office_id=oid,
            organisation_id=org_a,
            office_code=code,
            office_name=f"Office {code}",
            office_status="ACTIVE",
        )
    for oid, code in ((off_b_ho, "OFF-B-HO"), (off_b_1, "OFF-B-1")):
        mock_state.shared_offices[oid] = SharedOfficeRecord(
            office_id=oid,
            organisation_id=org_b,
            office_code=code,
            office_name=f"Office {code}",
            office_status="ACTIVE",
        )

    app = create_app("api")

    async def _override_db() -> AsyncGenerator[AsyncSession, None]:
        async with maker() as s:
            yield s

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_connectors] = lambda: _mock_bundle(mock_state)
    try:
        seed_hdrs = _dev_headers(user_id=uuid4(), company_id=uuid4(), roles=["OVERALL_ADMIN"])
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            # 1) Create Company A atomically with its Head Office
            r_ca = await client.post(
                "/api/v1/org/companies",
                json={
                    "organisation_id": str(org_a),
                    "company_code": f"CA{org_a.hex[:6]}",
                    "legal_name": "BTP Estates Alpha Ltd",
                    "payroll_currency": "INR",
                    "head_office": {
                        "office_id": str(off_a_ho),
                        "branch_code": f"HOA{org_a.hex[:5]}",
                        "branch_name": "Alpha Head Office",
                        "opened_on": "2026-01-01",
                    },
                },
                headers=seed_hdrs,
            )
            assert r_ca.status_code == 201
            comp_a = UUID(r_ca.json()["company_id"])
            assert r_ca.json()["company_status"] == "ACTIVE"
            assert r_ca.headers["location"] == f"/api/v1/org/companies/{comp_a}"

            # 2) Create Company B without HO -> starts PLANNED -> cannot activate until HO exists
            r_cb = await client.post(
                "/api/v1/org/companies",
                json={
                    "organisation_id": str(org_b),
                    "company_code": f"CB{org_b.hex[:6]}",
                    "legal_name": "BTP Estates Beta Ltd",
                    "payroll_currency": "INR",
                },
                headers=seed_hdrs,
            )
            assert r_cb.status_code == 201
            comp_b = UUID(r_cb.json()["company_id"])
            assert r_cb.json()["company_status"] == "PLANNED"

            admin_a = _dev_headers(user_id=uuid4(), company_id=comp_a, roles=["OVERALL_ADMIN"])
            admin_b = _dev_headers(user_id=uuid4(), company_id=comp_b, roles=["OVERALL_ADMIN"])

            act_fail = await client.patch(
                f"/api/v1/org/companies/{comp_b}",
                json={"company_status": "ACTIVE"},
                headers=admin_b,
            )
            assert act_fail.status_code == 409
            assert act_fail.json()["error"]["code"] == "HEAD_OFFICE_REQUIRED"

            # Add Company B Head Office -> promotes Company B to ACTIVE
            r_b_ho = await client.post(
                "/api/v1/org/branches",
                json={
                    "company_id": str(comp_b),
                    "office_id": str(off_b_ho),
                    "branch_code": f"HOB{org_b.hex[:5]}",
                    "branch_name": "Beta Head Office",
                    "is_head_office": True,
                },
                headers=admin_b,
            )
            assert r_b_ho.status_code == 201
            assert r_b_ho.json()["reporting_pattern"] == "HEAD_OFFICE"
            assert (await client.get(f"/api/v1/org/companies/{comp_b}", headers=admin_b)).json()["company_status"] == "ACTIVE"

            # Add multiple branches to Company A (with same-company holiday calendar) + Company B
            async with maker() as s:
                cal_a = HrHolidayCalendars(company_id=comp_a, calendar_name="TN 2027", calendar_year=2027)
                cal_b = HrHolidayCalendars(company_id=comp_b, calendar_name="Other 2027", calendar_year=2027)
                s.add_all([cal_a, cal_b])
                await s.commit()
                cal_a_id, cal_b_id = cal_a.holiday_calendar_id, cal_b.holiday_calendar_id

            bad_cal = await client.post(
                "/api/v1/org/branches",
                json={
                    "company_id": str(comp_a),
                    "office_id": str(off_a_1),
                    "branch_code": f"BA1{org_a.hex[:5]}",
                    "branch_name": "Bad Cal Branch",
                    "reporting_pattern": "SMALL_BRANCH",
                    "holiday_calendar_id": str(cal_b_id),
                },
                headers=admin_a,
            )
            assert bad_cal.status_code == 422
            assert bad_cal.json()["error"]["code"] == "INVALID_HOLIDAY_CALENDAR"

            for off_id, suffix in ((off_a_1, "A1"), (off_a_2, "A2")):
                rb = await client.post(
                    "/api/v1/org/branches",
                    json={
                        "company_id": str(comp_a),
                        "office_id": str(off_id),
                        "branch_code": f"{suffix}{org_a.hex[:5]}",
                        "branch_name": f"Branch {suffix}",
                        "reporting_pattern": "LARGE_BRANCH",
                        "holiday_calendar_id": str(cal_a_id),
                    },
                    headers=admin_a,
                )
                assert rb.status_code == 201
                assert rb.json()["holiday_calendar_id"] == str(cal_a_id)

            rb_other = await client.post(
                "/api/v1/org/branches",
                json={
                    "company_id": str(comp_b),
                    "office_id": str(off_b_1),
                    "branch_code": f"BB1{org_b.hex[:5]}",
                    "branch_name": "Beta Branch 1",
                },
                headers=admin_b,
            )
            assert rb_other.status_code == 201

            # Retrieve Company A hierarchy structure
            struct = await client.get(f"/api/v1/org/companies/{comp_a}/structure", headers=admin_a)
            assert struct.status_code == 200
            body = struct.json()
            assert body["has_head_office"] is True
            assert body["total_branches"] == 3
            assert body["head_office"]["office_id"] == str(off_a_ho)
            assert len(body["branches"]) == 2

            # Close one non-HO branch (0 active staff) -> 200 CLOSED
            branch_a2_id = body["branches"][1]["branch_id"]
            closed_res = await client.post(
                f"/api/v1/org/branches/{branch_a2_id}/close",
                json={"closed_on": "2027-06-30"},
                headers=admin_a,
            )
            assert closed_res.status_code == 200
            assert closed_res.json()["branch_status"] == "CLOSED"

            # Verify closed branch refuses subsequent PATCH edits & employee assignments
            patch_closed = await client.patch(
                f"/api/v1/org/branches/{branch_a2_id}",
                json={"branch_name": "Reopen Try"},
                headers=admin_a,
            )
            assert patch_closed.status_code == 409
            assert patch_closed.json()["error"]["code"] == "BRANCH_CLOSED"
    finally:
        await engine.dispose()


async def test_hr_fr_001_second_and_concurrent_head_office_and_office_validation() -> None:
    engine, maker = _pg_factory()
    mock_state = MockConnectorState()
    org_id = uuid4()
    off_ho1, off_ho2, off_inact = uuid4(), uuid4(), uuid4()
    off_other_org = uuid4()
    for oid, org_ref, st in (
        (off_ho1, org_id, "ACTIVE"),
        (off_ho2, org_id, "ACTIVE"),
        (off_inact, org_id, "INACTIVE"),
        (off_other_org, uuid4(), "ACTIVE"),
    ):
        mock_state.shared_offices[oid] = SharedOfficeRecord(
            office_id=oid,
            organisation_id=org_ref,
            office_code=f"OF-{oid.hex[:5].upper()}",
            office_name=f"Office {oid.hex[:4]}",
            office_status=st,  # type: ignore[arg-type]
        )

    app = create_app("api")

    async def _override_db() -> AsyncGenerator[AsyncSession, None]:
        async with maker() as s:
            yield s

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_connectors] = lambda: _mock_bundle(mock_state)
    try:
        async with maker() as s:
            comp = HrCompanies(
                organisation_id=org_id,
                company_code=f"CC{org_id.hex[:6]}",
                legal_name="Concurrency Corp",
                payroll_currency="INR",
                company_status="PLANNED",
            )
            s.add(comp)
            await s.commit()
            comp_id = comp.company_id

        admin = _dev_headers(user_id=uuid4(), company_id=comp_id, roles=["OVERALL_ADMIN"])
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            # Missing / unknown / inactive / cross-org office_id
            missing = await client.post(
                "/api/v1/org/branches",
                json={"company_id": str(comp_id), "branch_code": "NOOFF", "branch_name": "Missing"},
                headers=admin,
            )
            assert missing.status_code == 422

            for bad_oid in (uuid4(), off_inact, off_other_org):
                r_bad = await client.post(
                    "/api/v1/org/branches",
                    json={
                        "company_id": str(comp_id),
                        "office_id": str(bad_oid),
                        "branch_code": f"B{bad_oid.hex[:5]}",
                        "branch_name": "Invalid Office",
                    },
                    headers=admin,
                )
                assert r_bad.status_code == 422
                assert r_bad.json()["error"]["code"] == "INVALID_SHARED_OFFICE"

            # Concurrent two Head Office creates -> exactly one 201, one 409
            p1 = {
                "company_id": str(comp_id),
                "office_id": str(off_ho1),
                "branch_code": f"C1{org_id.hex[:5]}",
                "branch_name": "Concurrent HO 1",
                "is_head_office": True,
                "reporting_pattern": "HEAD_OFFICE",
            }
            p2 = {
                "company_id": str(comp_id),
                "office_id": str(off_ho2),
                "branch_code": f"C2{org_id.hex[:5]}",
                "branch_name": "Concurrent HO 2",
                "is_head_office": True,
                "reporting_pattern": "HEAD_OFFICE",
            }
            r1, r2 = await asyncio.gather(
                client.post("/api/v1/org/branches", json=p1, headers=admin),
                client.post("/api/v1/org/branches", json=p2, headers=admin),
            )
            codes = sorted((r1.status_code, r2.status_code))
            assert codes == [201, 409]

            # Sequential second HO also rejected + HO closure forbidden
            r_seq = await client.post("/api/v1/org/branches", json=p2, headers=admin)
            assert r_seq.status_code == 409
            assert r_seq.json()["error"]["code"] == "HEAD_OFFICE_ALREADY_EXISTS"

            winner = r1.json() if r1.status_code == 201 else r2.json()
            r_close_ho = await client.post(
                f"/api/v1/org/branches/{winner['branch_id']}/close",
                json={"closed_on": "2027-06-30"},
                headers=admin,
            )
            assert r_close_ho.status_code == 409
            assert r_close_ho.json()["error"]["code"] == "HEAD_OFFICE_CLOSURE_FORBIDDEN"

            # Reusing mapped office_id rejected with 409
            r_dup_off = await client.post(
                "/api/v1/org/branches",
                json={
                    "company_id": str(comp_id),
                    "office_id": winner["office_id"],
                    "branch_code": f"DUPO{org_id.hex[:4]}",
                    "branch_name": "Duplicate Shared Office",
                },
                headers=admin,
            )
            assert r_dup_off.status_code == 409
            assert r_dup_off.json()["error"]["code"] == "OFFICE_ALREADY_MAPPED"

        async with maker() as s:
            ho_count = (
                await s.execute(
                    select(func.count(HrBranches.branch_id)).where(
                        HrBranches.company_id == comp_id, HrBranches.is_head_office.is_(True)
                    )
                )
            ).scalar_one()
            assert ho_count == 1
    finally:
        await engine.dispose()


async def test_hr_fr_001_authorization_abac_and_branch_assignment_block() -> None:
    engine, maker = _pg_factory()
    app = create_app("api")

    async def _override_db() -> AsyncGenerator[AsyncSession, None]:
        async with maker() as s:
            yield s

    app.dependency_overrides[get_db] = _override_db
    try:
        async with maker() as s:
            comp_a = HrCompanies(
                organisation_id=uuid4(),
                company_code=f"AB{uuid4().hex[:6]}",
                legal_name="ABAC Corp A",
                payroll_currency="INR",
                company_status="ACTIVE",
            )
            comp_b = HrCompanies(
                organisation_id=uuid4(),
                company_code=f"BB{uuid4().hex[:6]}",
                legal_name="ABAC Corp B",
                payroll_currency="INR",
                company_status="ACTIVE",
            )
            s.add_all([comp_a, comp_b])
            await s.flush()
            ho_a = HrBranches(
                company_id=comp_a.company_id,
                office_id=uuid4(),
                branch_code=f"HO{uuid4().hex[:5]}",
                branch_name="Head Office A",
                is_head_office=True,
                reporting_pattern="HEAD_OFFICE",
                branch_status="ACTIVE",
            )
            br_planned = HrBranches(
                company_id=comp_a.company_id,
                office_id=uuid4(),
                branch_code=f"PL{uuid4().hex[:5]}",
                branch_name="Planned Branch",
                is_head_office=False,
                reporting_pattern="SMALL_BRANCH",
                branch_status="PLANNED",
            )
            desig = HrDesignations(
                company_id=comp_a.company_id,
                designation_code="EMP",
                title="Employee",
                role_category="DEPARTMENT_HIERARCHY",
                is_active=True,
            )
            s.add_all([ho_a, br_planned, desig])
            await s.commit()
            cid_a, cid_b = comp_a.company_id, comp_b.company_id
            ho_id, planned_id, desig_id = ho_a.branch_id, br_planned.branch_id, desig.designation_id

        bm_hdrs = _dev_headers(user_id=uuid4(), company_id=cid_a, roles=["BRANCH_MANAGER"], branch_ids=[ho_id])
        hr_hdrs = _dev_headers(user_id=uuid4(), company_id=cid_a, roles=["HR_ADMIN"])
        emp_hdrs = _dev_headers(user_id=uuid4(), company_id=cid_a, roles=["EMPLOYEE"])

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            assert (await client.post("/api/v1/org/branches", json={"company_id": str(cid_a), "office_id": str(uuid4()), "branch_code": "NO1", "branch_name": "No"}, headers=hr_hdrs)).status_code == 403
            assert (await client.post("/api/v1/org/companies", json={"organisation_id": str(uuid4()), "company_code": "NO2", "legal_name": "No"}, headers=emp_hdrs)).status_code == 403
            assert (await client.get(f"/api/v1/org/companies/{cid_b}/structure", headers=hr_hdrs)).status_code == 403
            assert (await client.get(f"/api/v1/org/branches/{planned_id}", headers=bm_hdrs)).status_code == 403

            bm_list = await client.get("/api/v1/org/branches", headers=bm_hdrs)
            assert bm_list.status_code == 200
            assert [UUID(b["branch_id"]) for b in bm_list.json()] == [ho_id]

            emp_on_planned = await client.post(
                "/api/v1/employees",
                json={
                    "company_id": str(cid_a),
                    "employee_number": f"PL-{uuid4().hex[:6]}",
                    "first_name": "Blocked",
                    "employment_type": "PERMANENT",
                    "joining_date": date(2027, 1, 10).isoformat(),
                    "branch_id": str(planned_id),
                    "designation_id": str(desig_id),
                },
                headers=hr_hdrs,
            )
            assert emp_on_planned.status_code == 409
            assert emp_on_planned.json()["error"]["code"] == "BRANCH_NOT_ACTIVE"

        with pytest.raises(ValueError, match="HEAD_OFFICE"):
            BranchCreate(
                company_id=cid_a,
                office_id=uuid4(),
                branch_code="BADHO",
                branch_name="Bad Pattern",
                is_head_office=True,
                reporting_pattern="LARGE_BRANCH",
            )
    finally:
        await engine.dispose()
