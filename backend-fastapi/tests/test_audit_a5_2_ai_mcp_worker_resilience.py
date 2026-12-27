"""Module A5 Phase A5.2 Audit Tests — AI/MCP Proxy Guardrails & Worker Resilience (TDD)."""

from __future__ import annotations

import json
from dataclasses import replace
from datetime import UTC, date, datetime
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import select, text

from app.connectors.ai_model import AzureOpenAiModelAdapter
from app.connectors.mock import MockConnectorState
from app.connectors.registry import build_connector_bundle
from app.connectors.service_bus import build_cloudevent_envelope
from app.core.auth import CallerIdentity
from app.core.config import Settings
from app.db.session import apply_rls_context, get_session_maker
from app.mcp.guardrails import redact_ai_text
from app.models.h1_org import HrCompanies
from app.models.h10_governance import HrAiInteractions
from app.models.outbox import HrInboxEvent, HrOutboxEvent
from app.schemas.ai_assistant import AiChatRequest
from app.services.ai_assistant import handle_ai_chat, handle_ai_chat_proxy, resolve_ai_intent
from app.services.ai_proxy_client import HttpHrmsApiProxy
from app.services.outbox import enqueue_outbox_event, sanitize_event_payload
from app.worker.runner import pump_inbound_bus_events, relay_pending_outbox_events


def test_a5_2_high_impact_synonyms_redaction_and_outbox_secret_stripping() -> None:
    cfo = CallerIdentity(user_id=uuid4(), company_id=uuid4(), employee_id=uuid4(), roles=("CFO",), mfa_verified=True)
    for phrase in (
        "Please approve payroll for Q1",
        "Trigger run payroll now",
        "Offboard employee EMP-09 today",
        "Edit CTC for staff member",
    ):
        assert resolve_ai_intent(phrase, cfo).high_impact is True

    redacted = redact_ai_text(
        "Email ceo@example.com PAN ABCDE1234F ₹95,000 Bearer secret_tok_123456 acct 123456789012"
    )
    assert "ceo@example.com" not in redacted
    assert "ABCDE1234F" not in redacted
    assert "95,000" not in redacted
    assert "secret_tok_123456" not in redacted
    assert "123456789012" not in redacted

    safe_event = sanitize_event_payload(
        {
            "employee_id": uuid4(),
            "password": "secret",
            "token": "abc",
            "ifsc_code": "HDFC0001",
            "annual_ctc": "1200000.00",
        }
    )
    assert set(safe_event.keys()) == {"employee_id"}


@pytest.mark.asyncio
async def test_a5_2_proxy_handles_model_outage_and_audits_downstream_403() -> None:
    cid, uid, emp_id, br_id = uuid4(), uuid4(), uuid4(), uuid4()
    recorded: list[dict[str, object]] = []
    deny_branch_fetch = False

    def _api_handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path == "/api/v1/auth/me":
            return httpx.Response(
                200,
                json={
                    "user_id": str(uid),
                    "company_id": str(cid),
                    "employee_id": str(emp_id),
                    "roles": ["EMPLOYEE"],
                    "assigned_branch_ids": [str(br_id)],
                    "is_active": True,
                },
            )
        if path == "/api/v1/governance/ai-pdp":
            return httpx.Response(
                200,
                json={
                    "decision_id": str(uuid4()),
                    "decision": "ALLOW",
                    "reason_code": "ALLOWED",
                    "allowed": True,
                    "message": "Allowed",
                },
            )
        if path == "/api/v1/org/branches":
            if deny_branch_fetch:
                return httpx.Response(403, json={"error": {"code": "OUT_OF_SCOPE", "message": "Denied"}})
            return httpx.Response(200, json=[{"branch_id": str(br_id)}])
        if path == "/api/v1/governance/ai-interactions":
            recorded.append(json.loads(request.content))
            return httpx.Response(201, json={"interaction_id": str(uuid4())})
        return httpx.Response(404)

    failing_openai = AzureOpenAiModelAdapter(
        endpoint="https://hrms-openai.openai.azure.com",
        deployment="gpt-4o-mini",
        api_key="test",
        transport=httpx.MockTransport(lambda _r: httpx.Response(503, text="Upstream overloaded")),
    )
    proxy = HttpHrmsApiProxy(base_url="http://hrms-api:8000", transport=httpx.MockTransport(_api_handler))
    base_bundle = build_connector_bundle(Settings(integration_mode="mock"))
    outage_bundle = replace(base_bundle, ai_model=failing_openai)
    caller = CallerIdentity(user_id=uid, company_id=cid, employee_id=emp_id, roles=("EMPLOYEE",))

    # 1. Live AI model 503 degrades gracefully to deterministic summary & persists redacted prompt
    ok_res = await handle_ai_chat_proxy(
        proxy,
        caller,
        AiChatRequest(prompt="List branches for ceo@example.com PAN ABCDE1234F"),
        forward_headers={"x-correlation-id": "c-1"},
        connectors=outage_bundle,
    )
    assert ok_res.allowed is True
    assert ok_res.data["active_branch_count"] == 1
    assert "fallback" in ok_res.summary.lower()
    assert len(recorded) == 1
    assert "ceo@example.com" not in str(recorded[0]["prompt_summary"])
    assert "ABCDE1234F" not in str(recorded[0]["prompt_summary"])

    # 2. Downstream 403 during fetch_intent_data converts to structured DENY & STILL logs interaction
    deny_branch_fetch = True
    deny_res = await handle_ai_chat_proxy(
        proxy,
        caller,
        AiChatRequest(prompt="List branches"),
        forward_headers={"x-correlation-id": "c-2"},
        connectors=outage_bundle,
    )
    assert deny_res.allowed is False
    assert len(recorded) == 2
    assert recorded[1]["decision"] == "DENY"


@pytest.mark.pg_integration
async def test_pg19_a5_2_ai_chat_outage_resilience_and_worker_batch_recovery() -> None:
    maker = get_session_maker()
    cid, uid = uuid4(), uuid4()
    failing_openai = AzureOpenAiModelAdapter(
        endpoint="https://hrms-openai.openai.azure.com",
        deployment="gpt-4o-mini",
        api_key="test",
        transport=httpx.MockTransport(lambda _r: httpx.Response(503, text="timeout")),
    )
    state = MockConnectorState()
    base_bundle = build_connector_bundle(Settings(integration_mode="mock"), mock_state=state)
    outage_bundle = replace(base_bundle, ai_model=failing_openai)

    msg_good_after = f"ce-good-{uuid4().hex[:8]}"
    async with maker() as s:
        await apply_rls_context(s, bypass_rls=True)
        s.add(
            HrCompanies(
                company_id=cid,
                organisation_id=uuid4(),
                company_code=f"W{cid.hex[:6]}",
                legal_name="Worker Audit Co",
                payroll_currency="INR",
                company_status="ACTIVE",
            )
        )
        await s.commit()

        # AI model 503 outage in direct DB mode still commits interaction + outbox safely
        caller = CallerIdentity(user_id=uid, company_id=cid, roles=("CEO",))
        chat_res = await handle_ai_chat(
            s,
            caller,
            AiChatRequest(prompt="Show active branches", session_ref="sess-a5-2"),
            connectors=outage_bundle,
        )
        assert chat_res.allowed is True
        saved_inter = (
            await s.execute(select(HrAiInteractions).where(HrAiInteractions.user_id == uid))
        ).scalars().all()
        assert len(saved_inter) == 1

        # Inbound batch: poisoned JSON + bad non-dict JSON + valid ConsentGranted message afterwards
        good_ce = build_cloudevent_envelope(
            event_id=msg_good_after,
            topic="crms.consent",
            event_type="ConsentGranted",
            payload={"company_id": str(cid), "effective": str(date(2027, 1, 1))},
            correlation_id="corr-good-after",
        )
        state.inbound_queue.extend(
            [
                {"topic": "crms.consent", "raw_body": "{malformed"},
                {"topic": "crms.consent", "raw_body": "[]"},
                {"topic": "crms.consent", "raw_body": good_ce},
            ]
        )
        pump_sum = await pump_inbound_bus_events(s, base_bundle.event_bus, max_messages=10)
        assert pump_sum.dead_lettered == 2
        assert pump_sum.processed == 1
        assert (
            await s.execute(select(HrInboxEvent).where(HrInboxEvent.message_id == msg_good_after))
        ).scalar_one_or_none() is not None

        # Outbox relay: failing EventBus increments retry_count, redacts secrets in last_error, then hits FAILED
        class _FailingBus:
            async def publish_event(self, **_kwargs: object) -> None:
                raise RuntimeError("Relay failed with Bearer secret_relay_token_999")

            async def receive_inbound_messages(self, **_kwargs: object) -> list[object]:
                return []

        ev = enqueue_outbox_event(
            s,
            aggregate_type="WORKER_AUDIT",
            aggregate_id=uuid4(),
            event_type="AuditPing",
            payload={"company_id": cid, "password": "hidden"},
        )
        ev.retry_count = 4
        ev.created_at = datetime(2000, 1, 1, tzinfo=UTC)
        await s.commit()

        relay_sum = await relay_pending_outbox_events(s, _FailingBus(), batch_size=1)  # type: ignore[arg-type]
        assert relay_sum.failed == 1
        refreshed_ev = (
            await s.execute(select(HrOutboxEvent).where(HrOutboxEvent.outbox_id == ev.outbox_id))
        ).scalar_one()
        assert refreshed_ev.publish_status == "FAILED"
        assert "secret_relay_token_999" not in (refreshed_ev.last_error or "")

        await apply_rls_context(s, bypass_rls=True)
        await s.execute(text("DELETE FROM hr_inbox_events WHERE message_id = :mid"), {"mid": msg_good_after})
        await s.execute(text("DELETE FROM hr_outbox_events WHERE outbox_id = :oid"), {"oid": ev.outbox_id})
        await s.commit()
