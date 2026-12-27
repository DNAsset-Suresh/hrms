"""TDD tests for Module D2 Phase D2.2 — CloudEvents 1.0, Azure Service Bus & Flow #25 worker."""

from __future__ import annotations

import json
from datetime import UTC, date, datetime
from types import SimpleNamespace
from typing import Self
from uuid import uuid4

import pytest
from sqlalchemy import select

from app.connectors.http_live import UpstreamUnavailableError
from app.connectors.mock import MockConnectorState
from app.connectors.registry import build_connector_bundle
from app.connectors.service_bus import (
    AzureServiceBusEventAdapter,
    build_cloudevent_envelope,
)
from app.core.config import Settings
from app.db.session import apply_rls_context, get_session_maker
from app.models.h1_org import HrCompanies
from app.models.h2_employees import HrEmployees
from app.models.h12_district import HrAccessGrants, HrPersonaCatalogue
from app.models.outbox import HrInboxEvent
from app.worker.runner import pump_inbound_bus_events


def test_cloudevents_v1_envelope_contract_and_sanitization() -> None:
    env = build_cloudevent_envelope(
        topic="hrms.payroll-run",
        event_type="PayrollFinalised",
        payload={"payroll_run_id": str(uuid4()), "net_pay": "88000.00", "pan": "ABCDE1234F"},
        correlation_id="corr-ce-1",
    )
    assert env["specversion"] == "1.0"
    assert env["source"] == "urn:btp:hrms"
    assert env["type"] == "com.btp.hrms.payroll-run.PayrollFinalised"
    assert env["datacontenttype"] == "application/json"
    assert env["time"].endswith("Z")
    assert env["metadata"]["correlationId"] == "corr-ce-1"
    assert "net_pay" not in env["data"]
    assert "pan" not in env["data"]


@pytest.mark.asyncio
async def test_azure_service_bus_adapter_publishes_cloudevent_and_fails_closed() -> None:
    unconfigured = AzureServiceBusEventAdapter("")
    with pytest.raises(UpstreamUnavailableError):
        await unconfigured.publish_event(
            topic="hrms.payroll-run", event_type="PayrollFinalised", payload={}, correlation_id="c1"
        )

    sent_messages: list[object] = []
    completed: list[object] = []
    dead_lettered: list[tuple[object, str]] = []

    class _FakeSender:
        async def __aenter__(self) -> Self:
            return self

        async def __aexit__(self, *args: object) -> None:
            return None

        async def send_messages(self, msg: object) -> None:
            sent_messages.append(msg)

    class _FakeReceiver:
        async def __aenter__(self) -> Self:
            return self

        async def __aexit__(self, *args: object) -> None:
            return None

        async def receive_messages(self, *, max_message_count: int, max_wait_time: int) -> list[object]:
            _ = (max_message_count, max_wait_time)
            return [
                SimpleNamespace(
                    message_id="sb-msg-1",
                    correlation_id="corr-sb-1",
                    body=[json.dumps({"event_type": "ConsentGranted", "payload": {}}).encode("utf-8")],
                )
            ]

        async def complete_message(self, msg: object) -> None:
            completed.append(msg)

        async def dead_letter_message(self, msg: object, *, reason: str, error_description: str = "") -> None:
            dead_lettered.append((msg, reason or error_description))

    class _FakeClient:
        async def __aenter__(self) -> Self:
            return self

        async def __aexit__(self, *args: object) -> None:
            return None

        def get_topic_sender(self, *, topic_name: str) -> _FakeSender:
            assert topic_name == "hrms.payroll-run"
            return _FakeSender()

        def get_subscription_receiver(self, *, topic_name: str, subscription_name: str) -> _FakeReceiver:
            _ = (topic_name, subscription_name)
            return _FakeReceiver()

    adapter = AzureServiceBusEventAdapter(
        "Endpoint=sb://hrms.servicebus.windows.net/;SharedAccessKeyName=Root;SharedAccessKey=test",
        client_factory=lambda _conn: _FakeClient(),
        message_factory=lambda body, **kwargs: {"body": body, **kwargs},
    )
    receipt = await adapter.publish_event(
        topic="hrms.payroll-run",
        event_type="PayrollFinalised",
        payload={"payroll_run_id": "run-1", "salary": 99999},
        correlation_id="corr-live-1",
    )
    assert receipt.accepted and receipt.mode == "live"
    assert len(sent_messages) == 1
    sent_payload = json.loads(str(sent_messages[0]["body"]))  # type: ignore[index]
    assert sent_payload["specversion"] == "1.0"
    assert "salary" not in sent_payload["data"]

    handles = await adapter.receive_inbound_messages(topics=(("shared.identity", "hrms-worker"),), max_messages=5)
    assert len(handles) == 1
    await handles[0].complete_fn()
    await handles[0].dead_letter_fn("test-dlq")
    assert len(completed) == 1
    assert len(dead_lettered) == 1


@pytest.mark.pg_integration
async def test_pg19_worker_inbound_pump_processes_cloudevent_dedups_and_dead_letters() -> None:
    maker = get_session_maker()
    state = MockConnectorState()
    bundle = build_connector_bundle(Settings(integration_mode="mock"), mock_state=state)
    emp_id, user_id, cid = uuid4(), uuid4(), uuid4()

    async with maker() as s:
        s.add(
            HrCompanies(
                company_id=cid,
                organisation_id=uuid4(),
                company_code=f"SB{uuid4().hex[:5]}",
                legal_name="Service Bus Corp",
                payroll_currency="INR",
                company_status="ACTIVE",
            )
        )
        await s.flush()
        await apply_rls_context(s, bypass_rls=True)
        persona_id = (
            await s.execute(select(HrPersonaCatalogue.persona_id).limit(1))
        ).scalar_one()
        s.add(
            HrEmployees(
                employee_id=emp_id,
                company_id=cid,
                user_id=user_id,
                employee_number=f"SB-{uuid4().hex[:5]}",
                first_name="Meena",
                last_name="Devi",
                employment_type="PERMANENT",
                joining_date=date(2026, 1, 1),
                employee_status="ACTIVE",
                sensitivity_class="INTERNAL",
            )
        )
        await s.flush()
        s.add(
            HrAccessGrants(
                employee_id=emp_id,
                persona_id=persona_id,
                granted_by_user_id=uuid4(),
                reason="Initial role",
                valid_from=datetime.now(UTC),
            )
        )
        await s.commit()

        msg_id = f"ce-disable-{uuid4().hex[:8]}"
        ce_payload = build_cloudevent_envelope(
            event_id=msg_id,
            topic="shared.identity",
            event_type="UserDisabled",
            payload={"user_id": str(user_id), "reason": "Shared identity offboard"},
            correlation_id="corr-in-1",
        )
        state.inbound_queue.extend(
            [
                {"topic": "shared.identity", "raw_body": ce_payload},
                {"topic": "shared.identity", "raw_body": ce_payload},
                {"topic": "shared.identity", "raw_body": "{not-valid-json"},
            ]
        )

        summary = await pump_inbound_bus_events(s, bundle.event_bus, max_messages=10)
        assert summary.received == 3
        assert summary.processed == 1
        assert summary.duplicate == 1
        assert summary.dead_lettered == 1
        assert len(state.dead_lettered_events) == 1

        refreshed_emp = (
            await s.execute(select(HrEmployees).where(HrEmployees.employee_id == emp_id))
        ).scalar_one()
        assert refreshed_emp.employee_status == "SEPARATED"

        inbox = (
            await s.execute(select(HrInboxEvent).where(HrInboxEvent.message_id == msg_id))
        ).scalar_one_or_none()
        assert inbox is not None
