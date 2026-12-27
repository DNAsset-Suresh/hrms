"""HR-FR-002 / HR-FSD-002: department tree and teams under a Head Office or a branch."""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncGenerator
from dataclasses import dataclass
from datetime import date, timedelta
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.core.config import get_settings
from app.db.session import apply_rls_context, get_db
from app.main import create_app
from app.models.h1_org import HrBranches, HrCompanies, HrDesignations
from app.models.h3_talent import HrRequisitions
from app.models.outbox import HrOutboxEvent
from app.services.lifecycle.events import build_mover_access_delta

pytestmark = pytest.mark.pg_integration

_ORG = "/api/v1/org"


@dataclass(frozen=True)
class Env:
    client: httpx.AsyncClient
    maker: async_sessionmaker[AsyncSession]
    company: UUID
    head_office: UUID
    branch: UUID
    designation: UUID


def _headers(company_id: UUID, role: str = "HR_ADMIN") -> dict[str, str]:
    identity = {"user_id": str(uuid4()), "company_id": str(company_id), "roles": [role], "mfa_verified": True}
    return {"X-Dev-Identity": json.dumps(identity)}


async def _seed_company(maker: async_sessionmaker[AsyncSession]) -> tuple[UUID, UUID, UUID, UUID]:
    async with maker() as s:
        company = HrCompanies(
            organisation_id=uuid4(),
            company_code=f"D{uuid4().hex[:10]}",
            legal_name="Department Test Ltd",
            payroll_currency="INR",
            company_status="ACTIVE",
        )
        s.add(company)
        await s.flush()
        branches = [
            HrBranches(
                company_id=company.company_id,
                office_id=uuid4(),
                branch_code=f"D{uuid4().hex[:10]}",
                branch_name=name,
                is_head_office=is_ho,
                reporting_pattern="HEAD_OFFICE" if is_ho else "SMALL_BRANCH",
                branch_status="ACTIVE",
            )
            for name, is_ho in (("Head Office", True), ("Small Branch", False))
        ]
        designation = HrDesignations(
            company_id=company.company_id,
            designation_code="EMPLOYEE",
            title="Employee",
            role_category="DEPARTMENT_HIERARCHY",
            is_active=True,
        )
        s.add_all([*branches, designation])
        await s.commit()
        return company.company_id, branches[0].branch_id, branches[1].branch_id, designation.designation_id


@pytest.fixture
async def env() -> AsyncGenerator[Env, None]:
    engine = create_async_engine(get_settings().database_url, pool_pre_ping=True)
    maker = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False, autoflush=False)

    async def _override_db() -> AsyncGenerator[AsyncSession, None]:
        async with maker() as session:
            yield session

    app = create_app("api")
    app.dependency_overrides[get_db] = _override_db
    transport = httpx.ASGITransport(app=app)
    try:
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            yield Env(client, maker, *await _seed_company(maker))
    finally:
        await engine.dispose()


async def _dept(env: Env, *, branch: UUID | None = None, parent: str | None = None) -> httpx.Response:
    body = {
        "company_id": str(env.company),
        "branch_id": str(branch or env.head_office),
        "parent_department_id": parent,
        "department_code": f"D{uuid4().hex[:10]}",
        "department_name": "Department",
        "valid_from": "2026-01-01",
    }
    return await env.client.post(f"{_ORG}/departments", json=body, headers=_headers(env.company))


async def _new_dept(env: Env, *, branch: UUID | None = None, parent: str | None = None) -> str:
    res = await _dept(env, branch=branch, parent=parent)
    assert res.status_code == 201, res.text
    return str(res.json()["department_id"])


async def _new_team(env: Env, department_id: str) -> str:
    res = await env.client.post(
        f"{_ORG}/teams",
        json={"department_id": department_id, "team_name": f"Team {uuid4().hex[:6]}"},
        headers=_headers(env.company),
    )
    assert res.status_code == 201, res.text
    return str(res.json()["team_id"])


async def _hire(
    env: Env, branch: UUID, *, department: str | None = None, team: str | None = None, joining: date | None = None
) -> httpx.Response:
    body = {
        "company_id": str(env.company),
        "employee_number": f"D-{uuid4().hex[:8]}",
        "first_name": "Dept",
        "employment_type": "PERMANENT",
        "joining_date": (joining or date(2026, 1, 5)).isoformat(),
        "branch_id": str(branch),
        "department_id": department,
        "team_id": team,
        "designation_id": str(env.designation),
    }
    return await env.client.post("/api/v1/employees", json=body, headers=_headers(env.company))


async def _move(env: Env, department_id: str, parent: str | None) -> httpx.Response:
    return await env.client.patch(
        f"{_ORG}/departments/{department_id}",
        json={"parent_department_id": parent},
        headers=_headers(env.company),
    )


async def _close(env: Env, kind: str, record_id: str) -> httpx.Response:
    return await env.client.post(f"{_ORG}/{kind}/{record_id}/close", headers=_headers(env.company))


async def _open_ids(env: Env, branch: UUID) -> dict[str, str | None]:
    res = await env.client.get(f"{_ORG}/departments?branch_id={branch}&limit=200", headers=_headers(env.company))
    return {d["department_id"]: d["parent_department_id"] for d in res.json()}


def _code(res: httpx.Response) -> str:
    return str(res.json()["error"]["code"])


# Criterion 1
async def test_departments_sub_departments_and_teams_under_head_office_and_branch(env: Env) -> None:
    for branch in (env.head_office, env.branch):
        parent = await _new_dept(env, branch=branch)
        child = await _new_dept(env, branch=branch, parent=parent)
        team = await _new_team(env, child)
        assert await _open_ids(env, branch) == {parent: None, child: parent}
        teams = await env.client.get(f"{_ORG}/teams?department_id={child}", headers=_headers(env.company))
        assert [t["team_id"] for t in teams.json()] == [team]


# Criterion 2
async def test_small_branch_has_only_the_departments_it_needs(env: Env) -> None:
    hired = await _hire(env, env.branch)
    assert hired.status_code == 201, hired.text
    assert await _open_ids(env, env.branch) == {}
    only = await _new_dept(env, branch=env.branch)
    assert await _open_ids(env, env.branch) == {only: None}


# Criterion 3
async def test_department_cannot_be_placed_under_itself_or_below_itself(env: Env) -> None:
    top = await _new_dept(env)
    child = await _new_dept(env, parent=top)
    grandchild = await _new_dept(env, parent=child)
    for parent in (top, child, grandchild):
        refused = await _move(env, top, parent)
        assert refused.status_code == 422, refused.text
        assert _code(refused) == "DEPARTMENT_CYCLE"
    assert await _open_ids(env, env.head_office) == {top: None, child: top, grandchild: child}


async def test_two_opposite_moves_cannot_make_a_loop(env: Env) -> None:
    first, second = await _new_dept(env), await _new_dept(env)
    results = await asyncio.gather(_move(env, first, second), _move(env, second, first))
    assert sorted(r.status_code for r in results) == [200, 422]
    assert list((await _open_ids(env, env.head_office)).values()).count(None) == 1


async def test_move_rules_for_other_branch_depth_and_top_level(env: Env) -> None:
    other = await _new_dept(env, branch=env.branch)
    chain = [await _new_dept(env)]
    for _ in range(3):
        chain.append(await _new_dept(env, parent=chain[-1]))
    tail = await _new_dept(env)
    await _new_dept(env, parent=await _new_dept(env, parent=tail))

    assert (await _move(env, tail, other)).status_code == 422
    too_deep = await _move(env, tail, chain[-1])
    assert too_deep.status_code == 422, too_deep.text
    assert _code(too_deep) == "DEPARTMENT_DEPTH_EXCEEDED"
    assert (await _move(env, tail, chain[2])).status_code == 200
    top_level = await _move(env, tail, None)
    assert top_level.json()["parent_department_id"] is None


# Criterion 4
async def test_department_with_active_employees_cannot_be_removed(env: Env) -> None:
    direct, with_team, future = await _new_dept(env), await _new_dept(env), await _new_dept(env)
    team = await _new_team(env, with_team)
    assert (await _hire(env, env.head_office, department=direct)).status_code == 201
    assert (await _hire(env, env.head_office, department=with_team, team=team)).status_code == 201
    later = date.today() + timedelta(days=60)
    assert (await _hire(env, env.head_office, department=future, joining=later)).status_code == 201

    for department in (direct, with_team, future):
        refused = await _close(env, "departments", department)
        assert refused.status_code == 409, refused.text
        assert _code(refused) == "DEPARTMENT_HAS_ACTIVE_EMPLOYEES"
    assert _code(await _close(env, "teams", team)) == "TEAM_HAS_ACTIVE_EMPLOYEES"
    assert set(await _open_ids(env, env.head_office)) == {direct, with_team, future}


async def test_department_closes_once_it_is_empty_and_then_takes_nothing(env: Env) -> None:
    top = await _new_dept(env)
    child = await _new_dept(env, parent=top)
    team = await _new_team(env, child)
    assert _code(await _close(env, "departments", top)) == "DEPARTMENT_HAS_SUB_DEPARTMENTS"

    closed = await _close(env, "departments", child)
    assert closed.status_code == 200, closed.text
    assert closed.json()["valid_until"] == date.today().isoformat()
    teams = await env.client.get(f"{_ORG}/teams?department_id={child}", headers=_headers(env.company))
    assert teams.json() == []
    assert (await _close(env, "departments", top)).status_code == 200
    assert await _open_ids(env, env.head_office) == {}

    assert _code(await _dept(env, parent=top)) == "DEPARTMENT_CLOSED"
    assert _code(await _hire(env, env.head_office, department=child)) == "DEPARTMENT_CLOSED"
    assert _code(await _hire(env, env.head_office, department=child, team=team)) == "DEPARTMENT_CLOSED"
    renamed = await env.client.patch(
        f"{_ORG}/departments/{top}", json={"department_name": "New"}, headers=_headers(env.company)
    )
    assert _code(renamed) == "DEPARTMENT_CLOSED"


async def test_open_positions_block_closing(env: Env) -> None:
    department = await _new_dept(env)
    position = {
        "company_id": str(env.company),
        "position_code": f"P{uuid4().hex[:10]}",
        "designation_id": str(env.designation),
        "branch_id": str(env.head_office),
        "department_id": department,
        "valid_from": "2026-01-01",
    }
    admin = _headers(env.company, "OVERALL_ADMIN")
    created = await env.client.post(f"{_ORG}/positions", json=position, headers=admin)
    assert created.status_code == 201, created.text
    assert _code(await _close(env, "departments", department)) == "DEPARTMENT_HAS_OPEN_POSITIONS"


async def test_employees_and_positions_use_only_their_own_branch_departments(env: Env) -> None:
    elsewhere = await _new_dept(env, branch=env.branch)
    mine = await _new_dept(env)
    foreign_team = await _new_team(env, elsewhere)
    for refused in (
        await _hire(env, env.head_office, department=elsewhere),
        await _hire(env, env.head_office, department=str(uuid4())),
        await _hire(env, env.head_office, department=mine, team=foreign_team),
        await _hire(env, env.head_office, team=foreign_team),
    ):
        assert refused.status_code == 422, refused.text
        assert _code(refused) == "INVALID_DEPARTMENT"


async def test_changes_send_department_events_with_ids_and_status_only(env: Env) -> None:
    department = await _new_dept(env)
    await _close(env, "departments", department)
    async with env.maker() as s:
        await apply_rls_context(s, bypass_rls=True)
        rows = await s.execute(
            select(HrOutboxEvent.payload).where(
                HrOutboxEvent.aggregate_id == UUID(department), HrOutboxEvent.event_type == "DepartmentChanged"
            )
        )
        payloads: list[dict[str, Any]] = list(rows.scalars())
    assert sorted(p["status"] for p in payloads) == ["CLOSED", "OPEN"]
    assert all(set(p) == {"department_id", "branch_id", "parent_department_id", "status"} for p in payloads)


async def test_who_may_manage_departments(env: Env) -> None:
    department = await _new_dept(env)
    url = f"{_ORG}/departments/{department}"
    other_company = (await _seed_company(env.maker))[0]
    change = {"department_name": "Renamed"}

    admin = await env.client.patch(url, json=change, headers=_headers(other_company, "OVERALL_ADMIN"))
    assert admin.status_code == 200, admin.text
    listed = await env.client.get(
        f"{_ORG}/departments?company_id={env.company}", headers=_headers(other_company, "OVERALL_ADMIN")
    )
    assert [d["department_id"] for d in listed.json()] == [department]

    foreign_hr = _headers(other_company)
    assert (await env.client.patch(url, json=change, headers=foreign_hr)).status_code == 404
    assert (await env.client.get(f"{_ORG}/departments?company_id={env.company}", headers=foreign_hr)).status_code == 403
    for role in ("BRANCH_MANAGER", "EMPLOYEE", "DEPARTMENT_HEAD"):
        assert (await env.client.patch(url, json=change, headers=_headers(env.company, role))).status_code == 403
    branch_change = await env.client.patch(
        f"{_ORG}/branches/{env.branch}", json={"branch_name": "No"}, headers=_headers(env.company)
    )
    assert branch_change.status_code == 403


async def test_hr_admin_can_read_what_the_department_screen_needs(env: Env) -> None:
    headers = _headers(env.company)
    for path in ("companies?all_companies=true", "branches", "departments", "teams"):
        res = await env.client.get(f"{_ORG}/{path}", headers=headers)
        assert res.status_code == 200, (path, res.text)
    me = await env.client.get("/api/v1/auth/me", headers=headers)
    assert "org.department.manage" in me.json()["permissions"], me.text


async def _new_position(env: Env, department: str) -> str:
    body = {
        "company_id": str(env.company),
        "position_code": f"P{uuid4().hex[:10]}",
        "designation_id": str(env.designation),
        "branch_id": str(env.head_office),
        "department_id": department,
        "valid_from": "2026-01-01",
    }
    res = await env.client.post(f"{_ORG}/positions", json=body, headers=_headers(env.company, "OVERALL_ADMIN"))
    assert res.status_code == 201, res.text
    return str(res.json()["position_id"])


async def test_closing_a_vacant_position_frees_the_department(env: Env) -> None:
    department = await _new_dept(env)
    position = await _new_position(env, department)
    url = f"{_ORG}/positions/{position}/close"
    assert (await env.client.post(url, headers=_headers(env.company, "EMPLOYEE"))).status_code == 403
    closed = await env.client.post(url, headers=_headers(env.company, "OVERALL_ADMIN"))
    assert closed.status_code == 200, closed.text
    assert closed.json()["position_status"] == "CLOSED"
    assert (await _close(env, "departments", department)).status_code == 200


async def test_an_occupied_position_cannot_be_closed(env: Env) -> None:
    position = await _new_position(env, await _new_dept(env))
    hired = await _hire(env, env.head_office)
    assignment = {
        "branch_id": str(env.head_office),
        "designation_id": str(env.designation),
        "position_id": position,
        "is_primary": False,
        "valid_from": "2026-02-01",
    }
    admin = _headers(env.company, "OVERALL_ADMIN")
    added = await env.client.post(
        f"/api/v1/employees/{hired.json()['employee_id']}/assignments", json=assignment, headers=_headers(env.company)
    )
    assert added.status_code == 201, added.text
    refused = await env.client.post(f"{_ORG}/positions/{position}/close", headers=admin)
    assert _code(refused) == "POSITION_HAS_ACTIVE_EMPLOYEES"


async def test_no_team_in_a_closed_branch_and_no_inverted_dates(env: Env) -> None:
    department = await _new_dept(env, branch=env.branch)
    async with env.maker() as s:
        branch = await s.get(HrBranches, env.branch)
        assert branch is not None
        branch.branch_status = "CLOSED"
        await s.commit()
    team = await env.client.post(
        f"{_ORG}/teams", json={"department_id": department, "team_name": "Late"}, headers=_headers(env.company)
    )
    assert _code(team) == "BRANCH_CLOSED"

    starts = date.today() + timedelta(days=90)
    body = {
        "company_id": str(env.company),
        "branch_id": str(env.head_office),
        "department_code": "LATER",
        "department_name": "Starts later",
        "valid_from": starts.isoformat(),
    }
    later = await env.client.post(f"{_ORG}/departments", json=body, headers=_headers(env.company))
    closed = await _close(env, "departments", later.json()["department_id"])
    assert closed.json()["valid_until"] == starts.isoformat()


def test_branch_move_reports_the_department_access_that_ends() -> None:
    old_branch, new_branch, department = str(uuid4()), str(uuid4()), str(uuid4())
    _, removed = build_mover_access_delta(
        {"branch_id": old_branch, "department_id": department}, {"branch_id": new_branch}
    )
    assert removed is not None and removed["department_id"] == department


async def test_hiring_uses_only_open_departments(env: Env) -> None:
    department = await _new_dept(env)
    manager = (await _hire(env, env.head_office)).json()["employee_id"]
    headers = _headers(env.company)

    async def _post(path: str, body: dict[str, Any]) -> httpx.Response:
        return await env.client.post(f"/api/v1/talent/{path}", json=body, headers=headers)

    requisition = {
        "requisition_reference": f"R{uuid4().hex[:10]}",
        "proposed_designation_id": str(env.designation),
        "branch_id": str(env.head_office),
        "department_id": department,
        "reason": "REPLACEMENT",
        "hiring_manager_employee_id": manager,
    }
    raised = await _post("requisitions", requisition)
    assert raised.status_code == 201, raised.text
    async with env.maker() as s:
        row = await s.get(HrRequisitions, UUID(raised.json()["requisition_id"]))
        assert row is not None
        row.requisition_status = "OPEN"
        await s.commit()
    candidate = await _post("candidates", {"full_name": "A Candidate"})
    application = await _post(
        "applications",
        {"requisition_id": raised.json()["requisition_id"], "candidate_id": candidate.json()["candidate_id"]},
    )
    assert (await _close(env, "departments", department)).status_code == 200

    offer = {
        "application_id": application.json()["application_id"],
        "designation_id": str(env.designation),
        "annual_ctc": "500000",
        "proposed_joining_date": "2027-02-01",
    }
    refused_offer = await _post("offers", offer)
    assert _code(refused_offer) == "DEPARTMENT_CLOSED", refused_offer.text
    late = await _post("requisitions", requisition | {"requisition_reference": f"R{uuid4().hex[:10]}"})
    assert _code(late) == "DEPARTMENT_CLOSED"
