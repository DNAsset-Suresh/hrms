"""HR-FR-001 criterion 3: a branch needs one shared office that exists in the mock office records."""

from __future__ import annotations

import json
from collections.abc import AsyncGenerator
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, create_async_engine

from app.connectors.registry import get_connectors
from app.core.config import Settings, get_settings
from app.main import create_app
from app.worker.r1_inbound import process_inbound_event

pytestmark = pytest.mark.pg_integration

_SEED = Path(__file__).resolve().parents[1] / "sql" / "004_dev_seed_mock_offices.sql"
_INVALID = "INVALID_SHARED_OFFICE"


def _admin(company_id: UUID) -> dict[str, str]:
    identity = {
        "user_id": str(uuid4()),
        "company_id": str(company_id),
        "roles": ["OVERALL_ADMIN"],
        "mfa_verified": True,
    }
    return {"X-Dev-Identity": json.dumps(identity)}


@pytest.fixture
async def engine() -> AsyncGenerator[AsyncEngine, None]:
    built = create_async_engine(get_settings().database_url, pool_pre_ping=True)
    try:
        yield built
    finally:
        await built.dispose()


@pytest.fixture
async def client() -> AsyncGenerator[httpx.AsyncClient, None]:
    """The app exactly as it runs in mock mode: no connector or session overrides."""
    transport = httpx.ASGITransport(app=create_app("api"))
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as built:
        yield built


async def _add_office(engine: AsyncEngine, organisation_id: UUID, office_status: str = "ACTIVE") -> UUID:
    office_id = uuid4()
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO mock_shared_offices "
                "(office_id, organisation_id, office_code, office_name, office_status) "
                "VALUES (:oid, :org, :code, 'Test Office', :status)"
            ),
            {"oid": office_id, "org": organisation_id, "code": f"T{office_id.hex[:10]}", "status": office_status},
        )
    return office_id


async def _new_company(client: httpx.AsyncClient, organisation_id: UUID) -> UUID:
    res = await client.post(
        "/api/v1/org/companies",
        json=_company_json(organisation_id),
        headers=_admin(uuid4()),
    )
    assert res.status_code == 201, res.text
    return UUID(res.json()["company_id"])


def _company_json(organisation_id: UUID, office_id: UUID | None = None) -> dict[str, Any]:
    body: dict[str, Any] = {
        "organisation_id": str(organisation_id),
        "company_code": f"M{organisation_id.hex[:10]}",
        "legal_name": "Mock Office Test Ltd",
    }
    if office_id is not None:
        body["head_office"] = {
            "office_id": str(office_id),
            "branch_code": f"H{uuid4().hex[:10]}",
            "branch_name": "Head Office",
        }
    return body


async def _add_branch(
    client: httpx.AsyncClient, company_id: UUID, office_id: UUID | None, *, head_office: bool = False
) -> httpx.Response:
    body: dict[str, Any] = {
        "company_id": str(company_id),
        "branch_code": f"M{uuid4().hex[:10]}",
        "branch_name": "Mock Office Branch",
        "is_head_office": head_office,
    }
    if office_id is not None:
        body["office_id"] = str(office_id)
    return await client.post("/api/v1/org/branches", json=body, headers=_admin(company_id))


async def _count(engine: AsyncEngine, table: str, column: str, value: UUID) -> int:
    async with engine.connect() as conn:
        res = await conn.execute(text(f"SELECT count(*) FROM {table} WHERE {column} = :v"), {"v": value})
        return int(res.scalar_one())


async def test_branch_with_an_office_not_on_record_is_refused_and_not_saved(
    client: httpx.AsyncClient, engine: AsyncEngine
) -> None:
    company_id, unknown = await _new_company(client, uuid4()), uuid4()
    refused = await _add_branch(client, company_id, unknown)
    assert refused.status_code == 422, refused.text
    assert refused.json()["error"]["code"] == _INVALID
    assert await _count(engine, "hr_branches", "office_id", unknown) == 0


async def test_branch_without_an_office_is_refused(client: httpx.AsyncClient, engine: AsyncEngine) -> None:
    company_id = await _new_company(client, uuid4())
    assert (await _add_branch(client, company_id, None)).status_code == 422
    assert await _count(engine, "hr_branches", "company_id", company_id) == 0


async def test_inactive_and_other_organisation_offices_are_refused(
    client: httpx.AsyncClient, engine: AsyncEngine
) -> None:
    org = uuid4()
    company_id = await _new_company(client, org)
    for office_id in (await _add_office(engine, org, "INACTIVE"), await _add_office(engine, uuid4())):
        refused = await _add_branch(client, company_id, office_id)
        assert refused.status_code == 422, refused.text
        assert refused.json()["error"]["code"] == _INVALID
    assert await _count(engine, "hr_branches", "company_id", company_id) == 0


async def test_office_on_record_is_accepted_for_one_branch_only(
    client: httpx.AsyncClient, engine: AsyncEngine
) -> None:
    org = uuid4()
    company_id, office_id = await _new_company(client, org), await _add_office(engine, org)
    saved = await _add_branch(client, company_id, office_id)
    assert saved.status_code == 201, saved.text
    assert saved.json()["office_id"] == str(office_id)

    again = await _add_branch(client, company_id, office_id)
    assert again.status_code == 409
    assert again.json()["error"]["code"] == "OFFICE_ALREADY_MAPPED"
    assert await _count(engine, "hr_branches", "office_id", office_id) == 1


async def test_new_company_head_office_needs_an_office_on_record(
    client: httpx.AsyncClient, engine: AsyncEngine
) -> None:
    org = uuid4()
    refused = await client.post(
        "/api/v1/org/companies", json=_company_json(org, uuid4()), headers=_admin(uuid4())
    )
    assert refused.status_code == 422, refused.text
    assert refused.json()["error"]["code"] == _INVALID
    assert await _count(engine, "hr_companies", "organisation_id", org) == 0

    office_id = await _add_office(engine, org)
    created = await client.post(
        "/api/v1/org/companies", json=_company_json(org, office_id), headers=_admin(uuid4())
    )
    assert created.status_code == 201, created.text
    assert await _count(engine, "hr_branches", "office_id", office_id) == 1


async def test_requested_office_is_stored_and_can_be_linked(
    client: httpx.AsyncClient, engine: AsyncEngine
) -> None:
    org = uuid4()
    company_id = await _new_company(client, org)
    body = {"organisation_id": str(org), "office_code": "REQ-1", "office_name": "Requested Office"}
    first = await client.post("/api/v1/org/shared-offices", json=body, headers=_admin(company_id))
    repeat = await client.post("/api/v1/org/shared-offices", json=body, headers=_admin(company_id))
    assert (first.status_code, repeat.status_code) == (201, 201), first.text
    assert first.json()["office_id"] == repeat.json()["office_id"]
    assert await _count(engine, "mock_shared_offices", "organisation_id", org) == 1

    office_id = UUID(first.json()["office_id"])
    assert (await _add_branch(client, company_id, office_id)).status_code == 201
    listed = await client.get(f"/api/v1/org/shared-offices?company_id={company_id}", headers=_admin(company_id))
    assert [(o["office_code"], o["is_mapped_in_hrms"]) for o in listed.json()] == [("REQ-1", True)]


async def test_branch_cannot_reopen_while_its_office_is_inactive(
    client: httpx.AsyncClient, engine: AsyncEngine
) -> None:
    org = uuid4()
    company_id, office_id = await _new_company(client, org), await _add_office(engine, org)
    branch = (await _add_branch(client, company_id, office_id)).json()
    async with engine.begin() as conn:
        await conn.execute(
            text("UPDATE mock_shared_offices SET office_status = 'INACTIVE' WHERE office_id = :o"),
            {"o": office_id},
        )
    async with AsyncSession(engine, expire_on_commit=False) as session:
        await process_inbound_event(
            session,
            message_id=f"mock-office-{office_id}",
            event_type="OfficeDeactivated",
            source_system="shared_core",
            correlation_id=str(uuid4()),
            payload={"office_id": str(office_id)},
        )
        await session.commit()

    url = f"/api/v1/org/branches/{branch['branch_id']}"
    assert (await client.get(url, headers=_admin(company_id))).json()["branch_status"] == "PLANNED"
    reopened = await client.patch(url, json={"branch_status": "ACTIVE"}, headers=_admin(company_id))
    assert reopened.status_code == 422, reopened.text
    assert reopened.json()["error"]["code"] == _INVALID


async def test_planned_branch_opens_only_with_an_active_office_of_its_own_organisation(
    client: httpx.AsyncClient, engine: AsyncEngine
) -> None:
    org = uuid4()
    company_id, office_id = await _new_company(client, org), await _add_office(engine, org)
    branch = (await _add_branch(client, company_id, office_id)).json()
    url = f"/api/v1/org/branches/{branch['branch_id']}"
    planned = await client.patch(url, json={"branch_status": "PLANNED"}, headers=_admin(company_id))
    assert planned.json()["branch_status"] == "PLANNED"

    move = text("UPDATE mock_shared_offices SET organisation_id = :org WHERE office_id = :o")
    async with engine.begin() as conn:
        await conn.execute(move, {"org": uuid4(), "o": office_id})
    refused = await client.patch(url, json={"branch_status": "ACTIVE"}, headers=_admin(company_id))
    assert refused.status_code == 422, refused.text
    assert refused.json()["error"]["code"] == _INVALID

    async with engine.begin() as conn:
        await conn.execute(move, {"org": org, "o": office_id})
    opened = await client.patch(url, json={"branch_status": "ACTIVE"}, headers=_admin(company_id))
    assert opened.status_code == 200, opened.text
    assert opened.json()["branch_status"] == "ACTIVE"


async def test_dev_seed_can_run_twice_and_holds_usable_and_unusable_offices(engine: AsyncEngine) -> None:
    async with engine.connect() as conn:
        await conn.execute(text("DELETE FROM mock_shared_offices"))
        for _ in range(2):
            await conn.execute(text(_SEED.read_text(encoding="utf-8")))
        rows = await conn.execute(
            text(
                "SELECT right(office_id::text, 3), office_status FROM mock_shared_offices "
                "WHERE office_id::text LIKE '20000000-%' ORDER BY 1"
            )
        )
        found = [tuple(r) for r in rows]
        await conn.rollback()
    assert found == [
        ("101", "ACTIVE"),
        ("102", "ACTIVE"),
        ("103", "ACTIVE"),
        ("104", "ACTIVE"),
        ("105", "INACTIVE"),
        ("201", "ACTIVE"),
    ]


async def test_mock_mode_without_a_database_knows_no_offices(
    engine: AsyncEngine, monkeypatch: pytest.MonkeyPatch
) -> None:
    on_record = await _add_office(engine, uuid4())
    assert await get_connectors().shared_core.get_office(on_record) is not None
    offline = Settings(integration_mode="mock", database_url="", service_name="ai_assistant")
    monkeypatch.setattr("app.connectors.registry.get_settings", lambda: offline)
    assert await get_connectors().shared_core.get_office(on_record) is None


def test_live_mode_never_uses_the_mock_records(monkeypatch: pytest.MonkeyPatch) -> None:
    live = Settings(integration_mode="live", shared_core_base_url="https://shared-core.test")
    monkeypatch.setattr("app.connectors.registry.get_settings", lambda: live)
    monkeypatch.setattr(
        "app.connectors.registry._mock_office_store", lambda _cfg: pytest.fail("mock store built in live mode")
    )
    assert get_connectors().mode == "live"
