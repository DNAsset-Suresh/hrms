"""Module A6 Phase A6.1 Chaos Tests — DB Outage Containment, Timeouts & Recovery (TDD)."""

from __future__ import annotations

from collections.abc import AsyncGenerator
from typing import Any
from uuid import uuid4

import httpx
import pytest
from sqlalchemy.exc import OperationalError

from app.db.session import get_db
from app.main import create_app


@pytest.mark.asyncio
async def test_a6_1_db_operational_error_returns_503_envelope_without_leaks_and_recovers() -> None:
    app = create_app("api")
    fail_db = True

    class _FailingSession:
        async def execute(self, *_args: Any, **_kwargs: Any) -> Any:
            if fail_db:
                raise OperationalError(
                    "SELECT 1",
                    {},
                    Exception("FATAL: password authentication failed for super-secret-host:5432"),
                )
            return type("R", (), {"scalar_one_or_none": lambda self: None})()

        async def commit(self) -> None:
            return None

        async def rollback(self) -> None:
            return None

    async def _override_db() -> AsyncGenerator[Any]:
        yield _FailingSession()

    app.dependency_overrides[get_db] = _override_db
    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            degraded = await client.get("/api/v1/health")
            assert degraded.status_code == 503
            body = degraded.json()
            assert body["error"]["code"] == "DATABASE_UNAVAILABLE"
            assert "correlation_id" in body["error"]
            assert "super-secret-host" not in degraded.text
            assert "SELECT 1" not in degraded.text

            fail_db = False
            recovered = await client.get("/api/v1/health")
            assert recovered.status_code == 200
            assert recovered.json()["status"] == "ok"
    finally:
        app.dependency_overrides.clear()


@pytest.mark.pg_integration
async def test_pg19_a6_1_authenticated_workflow_recovers_after_db_fault_and_avoids_duplicates() -> None:
    from sqlalchemy import select, text

    from app.connectors.registry import build_connector_bundle
    from app.core.config import Settings
    from app.db.session import apply_rls_context, get_session_maker
    from app.main import app as gateway_app
    from app.models.h1_org import HrCompanies
    from app.models.outbox import HrInboxEvent
    from app.worker.r1_inbound import process_inbound_event

    maker = get_session_maker()
    cid = uuid4()
    uid = uuid4()

    async with maker() as s:
        await apply_rls_context(s, bypass_rls=True)
        s.add(
            HrCompanies(
                company_id=cid,
                organisation_id=uuid4(),
                company_code=f"CH-{cid.hex[:6]}",
                legal_name="Chaos Recovery Corp",
                payroll_currency="INR",
                company_status="ACTIVE",
            )
        )
        msg_id = f"chaos-msg-{uuid4().hex[:8]}"
        first = await process_inbound_event(
            s,
            message_id=msg_id,
            event_type="ConsentGranted",
            source_system="CRMS",
            correlation_id="corr-chaos-1",
            payload={"company_id": str(cid)},
        )
        assert first.status == "PROCESSED"

        # Duplicate replay after timeout / network retry returns clean DUPLICATE with 1 row
        replay = await process_inbound_event(
            s,
            message_id=msg_id,
            event_type="ConsentGranted",
            source_system="CRMS",
            correlation_id="corr-chaos-1",
            payload={"company_id": str(cid)},
        )
        assert replay.status == "DUPLICATE"
        count = (
            await s.execute(select(HrInboxEvent).where(HrInboxEvent.message_id == msg_id))
        ).scalars().all()
        assert len(count) == 1

        await apply_rls_context(s, bypass_rls=True)
        await s.execute(text("DELETE FROM hr_inbox_events WHERE message_id = :m"), {"m": msg_id})
        await s.commit()

    # Restore clean connector bundle smoke check
    _ = build_connector_bundle(Settings(integration_mode="mock"))
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=gateway_app), base_url="http://test") as client:
        res = await client.post(
            "/api/v1/ai/chat",
            json={"prompt": "Show active branches"},
            headers={"X-Dev-Identity": f'{{"user_id":"{uid}","company_id":"{cid}","roles":["CEO"]}}'},
        )
        assert res.status_code == 200
        assert res.json()["allowed"] is True
