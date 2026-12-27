"""HR-FR-003 / HR-FSD-003: job titles are kept apart from access roles (ADR-0027)."""

from __future__ import annotations

import json
from collections.abc import AsyncGenerator
from dataclasses import dataclass
from datetime import date
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.core.auth import RoleMappingOverride
from app.core.config import get_settings
from app.core.identity_hydration import load_approved_role_mappings
from app.db.session import get_db
from app.main import create_app
from app.models.h1_org import HrBranches, HrCompanies, HrGrades
from app.pdp.catalogue import ROLE_POLICIES
from app.pdp.engine import resolve_effective_role_policy
from app.services.auth_session import list_dev_personas

pytestmark = pytest.mark.pg_integration

_ORG = "/api/v1/org"
_GOV = "/api/v1/governance"


@dataclass(frozen=True)
class Env:
    client: httpx.AsyncClient
    company: UUID
    branch: UUID
    maker: async_sessionmaker[AsyncSession]


def _headers(company_id: UUID, role: str = "HR_ADMIN", user_id: UUID | None = None) -> dict[str, str]:
    identity = {
        "user_id": str(user_id or uuid4()),
        "company_id": str(company_id),
        "roles": [role],
        "mfa_verified": True,
    }
    return {"X-Dev-Identity": json.dumps(identity)}


async def _seed_company(maker: async_sessionmaker[AsyncSession]) -> tuple[UUID, UUID]:
    async with maker() as s:
        company = HrCompanies(
            organisation_id=uuid4(),
            company_code=f"T{uuid4().hex[:10]}",
            legal_name="Designation Test Ltd",
            payroll_currency="INR",
            company_status="ACTIVE",
        )
        s.add(company)
        await s.flush()
        branch = HrBranches(
            company_id=company.company_id,
            office_id=uuid4(),
            branch_code=f"T{uuid4().hex[:10]}",
            branch_name="Branch",
            is_head_office=False,
            reporting_pattern="SMALL_BRANCH",
            branch_status="ACTIVE",
        )
        s.add(branch)
        await s.commit()
        return company.company_id, branch.branch_id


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
            yield Env(client, *await _seed_company(maker), maker)
    finally:
        await engine.dispose()


def _code(res: httpx.Response) -> str:
    return str(res.json()["error"]["code"])


async def _title(env: Env, code: str, *, role: str = "HR_ADMIN") -> str:
    res = await env.client.post(
        f"{_ORG}/designations",
        json={
            "company_id": str(env.company),
            "designation_code": code,
            "title": code.title(),
            "role_category": "DEPARTMENT_HIERARCHY",
        },
        headers=_headers(env.company, role),
    )
    assert res.status_code == 201, res.text
    return str(res.json()["designation_id"])


async def _hire(env: Env, designation_id: str, *, user_id: UUID | None = None) -> httpx.Response:
    body = {
        "company_id": str(env.company),
        "employee_number": f"T-{uuid4().hex[:8]}",
        "user_id": str(user_id or uuid4()),
        "first_name": "Title",
        "employment_type": "PERMANENT",
        "joining_date": "2026-01-05",
        "branch_id": str(env.branch),
        "designation_id": designation_id,
    }
    return await env.client.post("/api/v1/employees", json=body, headers=_headers(env.company))


async def _role_ids(env: Env) -> dict[str, str]:
    res = await env.client.get(f"{_GOV}/access-roles", headers=_headers(env.company, "OVERALL_ADMIN"))
    assert res.status_code == 200, res.text
    return {r["role_code"]: r["shared_role_id"] for r in res.json()}


async def _propose(env: Env, designation_id: str, role_id: str, proposer: UUID, **extra: Any) -> httpx.Response:
    body = {
        "designation_id": designation_id,
        "unit_type": "ANY",
        "shared_role_id": role_id,
        "scope_code": "BRANCH",
        "allowed_classes": ["PUBLIC_DIRECTORY"],
        "denied_classes": ["RESTRICTED_LEGAL"],
        **extra,
    }
    headers = _headers(env.company, "OVERALL_ADMIN", proposer)
    return await env.client.post(f"{_GOV}/role-mappings", json=body, headers=headers)


async def _decide(env: Env, mapping_id: str, action: str, user_id: UUID) -> httpx.Response:
    headers = _headers(env.company, "OVERALL_ADMIN", user_id)
    return await env.client.post(f"{_GOV}/role-mappings/{mapping_id}/{action}", headers=headers)


async def _approved_mapping(env: Env, designation_id: str, role_code: str) -> dict[str, Any]:
    proposed = await _propose(env, designation_id, (await _role_ids(env))[role_code], uuid4())
    assert proposed.status_code == 201, proposed.text
    approved = await _decide(env, proposed.json()["role_mapping_id"], "approve", uuid4())
    assert approved.status_code == 200, approved.text
    return dict(approved.json())


async def _access(env: Env, user_id: UUID, role: str = "EMPLOYEE") -> dict[str, Any]:
    res = await env.client.get("/api/v1/auth/me", headers=_headers(env.company, role, user_id))
    assert res.status_code == 200, res.text
    me = res.json()
    return {k: me[k] for k in ("roles", "permissions", "allowed_classes", "explicit_denies")}


async def _persona_roles(env: Env, user_id: UUID) -> list[str]:
    async with env.maker() as session:
        personas = await list_dev_personas(session, env.company, limit=200)
    return next(p.roles for p in personas if p.user_id == user_id)


# Criterion 1
async def test_mapping_uses_the_role_chosen_on_it_not_the_title_code(env: Env) -> None:
    title = await _title(env, "SENIOR_BM")
    mapping = await _approved_mapping(env, title, "BRANCH_MANAGER")
    assert mapping["role_code"] == "BRANCH_MANAGER"
    user = uuid4()
    assert (await _hire(env, title, user_id=user)).status_code == 201
    assert "RESTRICTED_LEGAL" in (await _access(env, user, "BRANCH_MANAGER"))["explicit_denies"]


async def test_creating_a_title_writes_no_role_mapping(env: Env) -> None:
    title = await _title(env, "HR_ADMIN")
    res = await env.client.get(
        f"{_GOV}/role-mappings?designation_id={title}", headers=_headers(env.company, "OVERALL_ADMIN")
    )
    assert res.json() == []


async def test_hr_admin_manages_titles_but_not_role_mappings(env: Env) -> None:
    title = await _title(env, "CLERK")
    res = await env.client.post(
        f"{_GOV}/role-mappings",
        json={
            "designation_id": title,
            "shared_role_id": (await _role_ids(env))["EMPLOYEE"],
            "scope_code": "SELF",
            "allowed_classes": ["PUBLIC_DIRECTORY"],
        },
        headers=_headers(env.company, "HR_ADMIN"),
    )
    assert res.status_code == 403


# Criterion 2
@pytest.mark.parametrize("code", ["HR_ADMIN", "OVERALL_ADMIN"])
async def test_a_title_named_like_a_role_gives_no_permission(env: Env, code: str) -> None:
    user = uuid4()
    before = await _access(env, user)
    assert (await _hire(env, await _title(env, code), user_id=user)).status_code == 201
    assert await _access(env, user) == before
    refused = await env.client.post(
        f"{_ORG}/designations",
        json={"company_id": str(env.company), "designation_code": "X1", "title": "X1", "role_category": "EXECUTIVE"},
        headers=_headers(env.company, "EMPLOYEE", user),
    )
    assert refused.status_code == 403


async def test_an_approved_mapping_never_adds_a_role(env: Env) -> None:
    title = await _title(env, "CLERK")
    user = uuid4()
    before = await _access(env, user)
    await _approved_mapping(env, title, "HR_ADMIN")
    assert (await _hire(env, title, user_id=user)).status_code == 201
    after = await _access(env, user)
    assert (after["roles"], after["permissions"]) == (before["roles"], before["permissions"])


async def test_local_sign_in_takes_the_role_from_an_approved_mapping_only(env: Env) -> None:
    unmapped, mapped = uuid4(), uuid4()
    assert (await _hire(env, await _title(env, "HR_ADMIN"), user_id=unmapped)).status_code == 201
    title = await _title(env, "SENIOR_BM")
    assert (await _hire(env, title, user_id=mapped)).status_code == 201
    await _approved_mapping(env, title, "BRANCH_MANAGER")
    assert await _persona_roles(env, unmapped) == ["EMPLOYEE"]
    assert await _persona_roles(env, mapped) == ["BRANCH_MANAGER"]


# Criterion 3
@pytest.mark.parametrize("mapped", [False, True])
async def test_renaming_a_title_changes_nobodys_access(env: Env, mapped: bool) -> None:
    title = await _title(env, "OFFICER")
    user = uuid4()
    assert (await _hire(env, title, user_id=user)).status_code == 201
    if mapped:
        await _approved_mapping(env, title, "BRANCH_MANAGER")
    before = await _access(env, user, "BRANCH_MANAGER")
    renamed = await env.client.patch(
        f"{_ORG}/designations/{title}",
        json={"title": "Overall Admin", "title_ta": "புதிய", "role_category": "GOVERNANCE"},
        headers=_headers(env.company),
    )
    assert renamed.status_code == 200, renamed.text
    assert (renamed.json()["title"], renamed.json()["designation_code"]) == ("Overall Admin", "OFFICER")
    assert await _access(env, user, "BRANCH_MANAGER") == before


async def test_a_title_code_cannot_be_changed(env: Env) -> None:
    title = await _title(env, "OFFICER")
    res = await env.client.patch(
        f"{_ORG}/designations/{title}", json={"designation_code": "HR_ADMIN"}, headers=_headers(env.company)
    )
    assert res.status_code == 422


# Retiring a title
async def test_a_retired_title_stays_with_holders_and_is_refused_to_others(env: Env) -> None:
    title = await _title(env, "OLD")
    held = await _hire(env, title)
    assert held.status_code == 201
    closed = await env.client.post(f"{_ORG}/designations/{title}/close", headers=_headers(env.company))
    assert closed.status_code == 200 and closed.json()["is_active"] is False
    refused = await _hire(env, title)
    assert refused.status_code == 409 and _code(refused) == "DESIGNATION_RETIRED"
    position = await env.client.post(
        f"{_ORG}/positions",
        json={
            "company_id": str(env.company),
            "position_code": f"P{uuid4().hex[:8]}",
            "designation_id": title,
            "branch_id": str(env.branch),
            "valid_from": date(2026, 1, 1).isoformat(),
        },
        headers=_headers(env.company),
    )
    assert position.status_code == 409 and _code(position) == "DESIGNATION_RETIRED"
    kept = await env.client.post(
        f"/api/v1/employees/{held.json()['employee_id']}/assignments",
        json={"branch_id": str(env.branch), "designation_id": title, "valid_from": "2026-06-01"},
        headers=_headers(env.company),
    )
    assert kept.status_code == 201, kept.text


async def test_hr_admin_cannot_change_another_companys_title(env: Env) -> None:
    title = await _title(env, "OFFICER")
    res = await env.client.patch(
        f"{_ORG}/designations/{title}", json={"title": "Taken"}, headers=_headers(uuid4())
    )
    assert res.status_code == 404


# Approval (Database Specification 1.4, hr_role_mappings)
async def test_a_mapping_waits_for_a_second_person(env: Env) -> None:
    title = await _title(env, "OFFICER")
    proposer = uuid4()
    role_id = (await _role_ids(env))["BRANCH_MANAGER"]
    proposed = await _propose(env, title, role_id, proposer, approved_by_user_id=str(uuid4()))
    assert proposed.status_code == 201, proposed.text
    body = proposed.json()
    assert (body["mapping_status"], body["approved_by_user_id"], body["valid_from"]) == ("PENDING", None, None)
    assert body["proposed_by_user_id"] == str(proposer)
    user = uuid4()
    assert (await _hire(env, title, user_id=user)).status_code == 201
    assert (await _access(env, user, "BRANCH_MANAGER"))["explicit_denies"] == []
    own = await _decide(env, body["role_mapping_id"], "approve", proposer)
    assert own.status_code == 403 and _code(own) == "SOD_VIOLATION"
    approved = await _decide(env, body["role_mapping_id"], "approve", uuid4())
    assert approved.json()["mapping_status"] == "APPROVED" and approved.json()["valid_from"] is not None


async def test_a_rejected_mapping_gives_nothing_and_a_replaced_one_is_closed(env: Env) -> None:
    title = await _title(env, "OFFICER")
    role_id = (await _role_ids(env))["BRANCH_MANAGER"]
    refused = (await _propose(env, title, role_id, uuid4())).json()["role_mapping_id"]
    assert (await _decide(env, refused, "reject", uuid4())).json()["mapping_status"] == "REJECTED"
    assert (await _decide(env, refused, "approve", uuid4())).status_code == 409
    first = await _approved_mapping(env, title, "BRANCH_MANAGER")
    await _approved_mapping(env, title, "BRANCH_MANAGER")
    res = await env.client.get(
        f"{_GOV}/role-mappings?designation_id={title}", headers=_headers(env.company, "OVERALL_ADMIN")
    )
    statuses = {m["role_mapping_id"]: m["mapping_status"] for m in res.json()}
    assert statuses[first["role_mapping_id"]] == "CLOSED" and statuses[refused] == "REJECTED"
    assert sorted(statuses.values()) == ["APPROVED", "CLOSED", "REJECTED"]


async def test_an_unknown_access_role_is_refused(env: Env) -> None:
    title = await _title(env, "OFFICER")
    res = await _propose(env, title, str(uuid4()), uuid4())
    assert res.status_code == 422 and _code(res) == "UNKNOWN_ACCESS_ROLE"


async def test_a_mapping_for_another_role_replaces_nothing(env: Env) -> None:
    title = await _title(env, "OFFICER")
    first = await _approved_mapping(env, title, "BRANCH_MANAGER")
    second = await _approved_mapping(env, title, "HR_ADMIN")
    res = await env.client.get(
        f"{_GOV}/role-mappings?designation_id={title}", headers=_headers(env.company, "OVERALL_ADMIN")
    )
    statuses = {m["role_mapping_id"]: m["mapping_status"] for m in res.json()}
    assert statuses == {first["role_mapping_id"]: "APPROVED", second["role_mapping_id"]: "APPROVED"}


# Found by the security review
def test_a_mapping_cannot_add_a_data_class_the_role_lacks() -> None:
    base = ROLE_POLICIES["TEAM_LEAD"]
    assert "CONFIDENTIAL" not in base.allowed_classes
    wider = RoleMappingOverride("TEAM_LEAD", "TEAM", ("INTERNAL", "CONFIDENTIAL"), (), 1)
    assert resolve_effective_role_policy(base, {"TEAM_LEAD": wider}).allowed_classes <= base.allowed_classes
    only_new = RoleMappingOverride("TEAM_LEAD", "TEAM", ("CONFIDENTIAL",), (), 1)
    assert resolve_effective_role_policy(base, {"TEAM_LEAD": only_new}).allowed_classes == frozenset()


async def test_a_mapping_for_a_role_not_held_denies_nothing(env: Env) -> None:
    title = await _title(env, "OFFICER")
    user = uuid4()
    assert (await _hire(env, title, user_id=user)).status_code == 201
    before = await _access(env, user, "HR_ADMIN")
    await _approved_mapping(env, title, "BRANCH_MANAGER")
    assert await _access(env, user, "HR_ADMIN") == before


async def _overrides(env: Env, **kwargs: Any) -> list[tuple[str, str]]:
    async with env.maker() as session:
        found, _ = await load_approved_role_mappings(session, company_id=env.company, **kwargs)
    return [(o.role_code, o.scope_code) for o in found]


async def test_a_branch_mapping_beats_an_older_general_one(env: Env) -> None:
    title = await _title(env, "OFFICER")
    await _approved_mapping(env, title, "BRANCH_MANAGER")
    await _approved_mapping(env, title, "BRANCH_MANAGER")
    role_id = (await _role_ids(env))["BRANCH_MANAGER"]
    proposed = await _propose(env, title, role_id, uuid4(), unit_type="BRANCH", scope_code="TEAM")
    assert (await _decide(env, proposed.json()["role_mapping_id"], "approve", uuid4())).status_code == 200
    found = await _overrides(env, designation_id=UUID(title), unit_types=("BRANCH", "ANY"))
    assert found == [("BRANCH_MANAGER", "TEAM")]


async def test_the_policy_tester_never_mixes_two_titles(env: Env) -> None:
    await _approved_mapping(env, await _title(env, "OFFICER"), "BRANCH_MANAGER")
    assert await _overrides(env, held_roles=("BRANCH_MANAGER",)) == [("BRANCH_MANAGER", "BRANCH")]
    await _approved_mapping(env, await _title(env, "CLERK"), "BRANCH_MANAGER")
    assert await _overrides(env, held_roles=("BRANCH_MANAGER",)) == []


async def test_a_mapping_cannot_be_dated_ahead(env: Env) -> None:
    title = await _title(env, "OFFICER")
    role_id = (await _role_ids(env))["BRANCH_MANAGER"]
    res = await _propose(env, title, role_id, uuid4(), valid_from="2099-01-01T00:00:00Z")
    assert res.status_code == 422 and _code(res) == "MAPPING_START_NOT_SUPPORTED"


async def test_a_title_cannot_use_another_companys_grade(env: Env) -> None:
    other_company, _ = await _seed_company(env.maker)
    async with env.maker() as session:
        grade = HrGrades(company_id=other_company, grade_code="G1", currency_code="INR")
        session.add(grade)
        await session.commit()
    title = await _title(env, "OFFICER")
    res = await env.client.patch(
        f"{_ORG}/designations/{title}",
        json={"default_grade_id": str(grade.grade_id)},
        headers=_headers(env.company),
    )
    assert res.status_code == 404, res.text
