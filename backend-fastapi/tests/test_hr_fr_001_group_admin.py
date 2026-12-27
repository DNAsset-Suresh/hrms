"""HR-FR-001 / HR-FSD-001: Overall Admin sets up every company's Head Office and branches."""

from __future__ import annotations

import json
from collections.abc import AsyncGenerator
from dataclasses import dataclass, replace
from datetime import date, timedelta
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.connectors.mock import MockConnectorState
from app.connectors.protocols import SharedOfficeRecord
from app.connectors.registry import build_connector_bundle, get_connectors
from app.core.auth import CallerIdentity, RoleMappingOverride
from app.core.config import Settings, get_settings
from app.db.session import apply_rls_context, get_db
from app.main import create_app
from app.models.h1_org import HrDesignations
from app.models.h2_employees import HrEmployeeAssignments, HrEmployees
from app.services.organisation import can_set_up_any_company

pytestmark = pytest.mark.pg_integration


@dataclass(frozen=True)
class Env:
    client: httpx.AsyncClient
    maker: async_sessionmaker[AsyncSession]
    own_company: UUID
    other_company: UUID
    other_org: UUID
    offices: dict[UUID, SharedOfficeRecord]


def _headers(company_id: UUID, role: str) -> dict[str, str]:
    identity = {"user_id": str(uuid4()), "company_id": str(company_id), "roles": [role], "mfa_verified": True}
    return {"X-Dev-Identity": json.dumps(identity)}


async def _new_company(client: httpx.AsyncClient, organisation_id: UUID) -> UUID:
    res = await client.post(
        "/api/v1/org/companies",
        json={
            "organisation_id": str(organisation_id),
            "company_code": f"G{organisation_id.hex[:10]}",
            "legal_name": "Group Admin Test Ltd",
        },
        headers=_headers(uuid4(), "OVERALL_ADMIN"),
    )
    assert res.status_code == 201, res.text
    return UUID(res.json()["company_id"])


@pytest.fixture
async def env() -> AsyncGenerator[Env, None]:
    engine = create_async_engine(get_settings().database_url, pool_pre_ping=True)
    maker = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False, autoflush=False)

    async def _override_db() -> AsyncGenerator[AsyncSession, None]:
        async with maker() as session:
            yield session

    app = create_app("api")
    state = MockConnectorState()
    bundle = build_connector_bundle(Settings(integration_mode="mock"), mock_state=state)
    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_connectors] = lambda: bundle
    transport = httpx.ASGITransport(app=app)
    try:
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            other_org = uuid4()
            own = await _new_company(client, uuid4())
            other = await _new_company(client, other_org)
            yield Env(client, maker, own, other, other_org, state.shared_offices)
    finally:
        await engine.dispose()


async def _add_branch(env: Env, *, head_office: bool) -> httpx.Response:
    suffix = uuid4().hex[:10]
    office_id = uuid4()
    env.offices[office_id] = SharedOfficeRecord(
        office_id=office_id,
        organisation_id=env.other_org,
        office_code=f"O{suffix}",
        office_name=f"Office {suffix}",
        office_status="ACTIVE",
    )
    return await env.client.post(
        "/api/v1/org/branches",
        json={
            "company_id": str(env.other_company),
            "office_id": str(office_id),
            "branch_code": f"G{suffix}",
            "branch_name": f"Branch {suffix}",
            "is_head_office": head_office,
        },
        headers=_headers(env.own_company, "OVERALL_ADMIN"),
    )


async def test_overall_admin_sets_up_another_company_with_head_office_and_branches(env: Env) -> None:
    admin = _headers(env.own_company, "OVERALL_ADMIN")
    head_office = await _add_branch(env, head_office=True)
    assert head_office.status_code == 201, head_office.text
    first, second = await _add_branch(env, head_office=False), await _add_branch(env, head_office=False)
    assert (first.status_code, second.status_code) == (201, 201)

    duplicate = await _add_branch(env, head_office=True)
    assert duplicate.json()["error"]["code"] == "HEAD_OFFICE_ALREADY_EXISTS"

    base = f"/api/v1/org/companies/{env.other_company}"
    assert (await env.client.get(base, headers=admin)).json()["company_status"] == "ACTIVE"
    structure = await env.client.get(f"{base}/structure", headers=admin)
    assert structure.json()["total_branches"] == 3
    listed = await env.client.get(f"/api/v1/org/branches?company_id={env.other_company}", headers=admin)
    assert len(listed.json()) == 3

    renamed = await env.client.patch(base, json={"legal_name": "Renamed Ltd"}, headers=admin)
    assert renamed.json()["legal_name"] == "Renamed Ltd"

    branch_url = f"/api/v1/org/branches/{first.json()['branch_id']}"
    assert (await env.client.get(branch_url, headers=admin)).status_code == 200
    patched = await env.client.patch(branch_url, json={"branch_name": "Madurai"}, headers=admin)
    assert patched.json()["branch_name"] == "Madurai"
    closed = await env.client.post(f"{branch_url}/close", json={"closed_on": "2027-06-30"}, headers=admin)
    assert closed.json()["branch_status"] == "CLOSED"


async def test_overall_admin_company_list_is_own_first_and_opt_in(env: Env) -> None:
    admin = _headers(env.own_company, "OVERALL_ADMIN")
    default = await env.client.get("/api/v1/org/companies", headers=admin)
    assert [c["company_id"] for c in default.json()] == [str(env.own_company)]

    everyone = await env.client.get("/api/v1/org/companies?all_companies=true&limit=200", headers=admin)
    ids = [c["company_id"] for c in everyone.json()]
    assert ids[0] == str(env.own_company)
    assert len(ids) > 1


async def test_overall_admin_requests_shared_office_for_another_company(env: Env) -> None:
    admin = _headers(env.own_company, "OVERALL_ADMIN")
    requested = await env.client.post(
        "/api/v1/org/shared-offices",
        json={"organisation_id": str(env.other_org), "office_code": "GRP-1", "office_name": "Group Office"},
        headers=admin,
    )
    assert requested.status_code == 201, requested.text
    offices = await env.client.get(f"/api/v1/org/shared-offices?company_id={env.other_company}", headers=admin)
    assert [o["office_code"] for o in offices.json()] == ["GRP-1"]


async def _assign_employee(env: Env, branch_id: UUID, valid_until: date | None = None) -> None:
    async with env.maker() as session:
        await apply_rls_context(session, company_id=env.other_company, branch_ids=["*"])
        designation = HrDesignations(
            company_id=env.other_company,
            designation_code="BRANCH_MANAGER",
            title="Branch Manager",
            role_category="BRANCH_LEADERSHIP",
            is_active=True,
        )
        employee = HrEmployees(
            company_id=env.other_company,
            user_id=uuid4(),
            employee_number=f"G-{uuid4().hex[:8]}",
            first_name="Active",
            employment_type="PERMANENT",
            joining_date=date(2026, 1, 1),
            employee_status="ACTIVE",
            sensitivity_class="CONFIDENTIAL",
        )
        session.add_all([designation, employee])
        await session.flush()
        session.add(
            HrEmployeeAssignments(
                employee_id=employee.employee_id,
                branch_id=branch_id,
                designation_id=designation.designation_id,
                is_primary=True,
                valid_from=date(2026, 1, 1),
                valid_until=valid_until,
            )
        )
        await session.commit()


async def test_cross_company_close_still_sees_active_employees(env: Env) -> None:
    await _add_branch(env, head_office=True)
    branch = await _add_branch(env, head_office=False)
    await _assign_employee(env, UUID(branch.json()["branch_id"]))

    closed = await env.client.post(
        f"/api/v1/org/branches/{branch.json()['branch_id']}/close",
        json={"closed_on": "2027-06-30"},
        headers=_headers(env.own_company, "OVERALL_ADMIN"),
    )
    assert closed.status_code == 409, closed.text
    assert closed.json()["error"]["code"] == "BRANCH_HAS_ACTIVE_EMPLOYEES"


async def test_close_is_refused_while_an_assignment_ends_in_the_future(env: Env) -> None:
    await _add_branch(env, head_office=True)
    branch = await _add_branch(env, head_office=False)
    await _assign_employee(env, UUID(branch.json()["branch_id"]), date.today() + timedelta(days=30))

    closed = await env.client.post(
        f"/api/v1/org/branches/{branch.json()['branch_id']}/close",
        json={"closed_on": "2027-06-30"},
        headers=_headers(env.own_company, "OVERALL_ADMIN"),
    )
    assert closed.status_code == 409, closed.text


async def test_close_is_refused_on_an_employees_last_day(env: Env) -> None:
    await _add_branch(env, head_office=True)
    branch = await _add_branch(env, head_office=False)
    await _assign_employee(env, UUID(branch.json()["branch_id"]), date.today())

    closed = await env.client.post(
        f"/api/v1/org/branches/{branch.json()['branch_id']}/close",
        json={"closed_on": "2027-06-30"},
        headers=_headers(env.own_company, "OVERALL_ADMIN"),
    )
    assert closed.status_code == 409, closed.text


def test_role_mapping_that_narrows_overall_admin_stops_cross_company_setup() -> None:
    narrowed = RoleMappingOverride(
        role_code="OVERALL_ADMIN", scope_code="SELF", allowed_classes=("INTERNAL",), denied_classes=()
    )
    caller = CallerIdentity(user_id=uuid4(), company_id=uuid4(), roles=("OVERALL_ADMIN", "HR_ADMIN"))
    assert can_set_up_any_company(caller)
    assert not can_set_up_any_company(replace(caller, explicit_denies=("org.configure",)))
    assert not can_set_up_any_company(replace(caller, role_mapping_overrides=(narrowed,)))


async def test_other_roles_stay_inside_their_own_company(env: Env) -> None:
    head_office = await _add_branch(env, head_office=True)
    hr_admin = _headers(env.own_company, "HR_ADMIN")
    client = env.client

    companies = await client.get("/api/v1/org/companies?all_companies=true", headers=hr_admin)
    assert [c["company_id"] for c in companies.json()] in ([], [str(env.own_company)])
    for url in (
        f"/api/v1/org/companies/{env.other_company}",
        f"/api/v1/org/companies/{env.other_company}/structure",
        f"/api/v1/org/branches?company_id={env.other_company}",
        f"/api/v1/org/shared-offices?company_id={env.other_company}",
    ):
        assert (await client.get(url, headers=hr_admin)).status_code == 403, url
    branch_url = f"/api/v1/org/branches/{head_office.json()['branch_id']}"
    assert (await client.get(branch_url, headers=hr_admin)).status_code == 404
