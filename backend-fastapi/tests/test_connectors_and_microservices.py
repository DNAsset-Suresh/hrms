"""Tests for pluggable mock/live connectors, SERVICE_NAME microservice profiles, and worker."""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import httpx
import pytest
from fastapi.testclient import TestClient

from app.connectors.http_live import UpstreamUnavailableError
from app.connectors.mock import MockConnectorState
from app.connectors.protocols import (
    AccessRequestSubmission,
    NotificationMessage,
    PersonaDeltaPayload,
)
from app.connectors.registry import build_connector_bundle
from app.core.config import Settings
from app.main import create_app
from app.models.outbox import HrOutboxEvent
from app.services.service_registry import TEN_HRMS_SERVICES, resolve_service_names
from app.worker.runner import relay_pending_outbox_events


def test_ten_hrms_spec_services_registered() -> None:
    expected = {
        "organisation",
        "employee",
        "talent",
        "lifecycle",
        "time",
        "payroll",
        "performance",
        "access_governance",
        "reporting",
        "ai_assistant",
    }
    assert set(TEN_HRMS_SERVICES.keys()) == expected
    assert set(resolve_service_names("all")) == expected
    assert set(resolve_service_names("api")) == expected - {"ai_assistant"}
    assert resolve_service_names("ai_assistant") == ("ai_assistant",)
    assert resolve_service_names("worker") == ()


def test_service_name_profiles_isolate_routes_and_ai_assistant_db_less_health() -> None:
    ai_app = create_app("ai_assistant")
    ai_client = TestClient(ai_app)
    ai_health = ai_client.get("/api/v1/health")
    assert ai_health.status_code == 200
    assert ai_health.json()["database"] == "disabled-db-less"
    ai_openapi_paths = set(ai_client.get("/openapi.json").json()["paths"].keys())
    assert "/api/v1/ai/chat" in ai_openapi_paths
    assert "/api/v1/payroll/runs" not in ai_openapi_paths
    assert any(getattr(route, "path", None) == "/mcp" for route in ai_app.routes)

    payroll_app = create_app("payroll")
    payroll_client = TestClient(payroll_app)
    payroll_openapi_paths = set(payroll_client.get("/openapi.json").json()["paths"].keys())
    assert any(p.startswith("/api/v1/payroll") for p in payroll_openapi_paths)
    assert "/api/v1/ai/chat" not in payroll_openapi_paths
    assert not any(getattr(route, "path", None) == "/mcp" for route in payroll_app.routes)


@pytest.mark.asyncio
async def test_mock_connectors_and_flow_23_redaction() -> None:
    state = MockConnectorState()
    bundle = build_connector_bundle(Settings(integration_mode="mock"), mock_state=state)
    assert bundle.mode == "mock"

    access_receipt = await bundle.shared_core.submit_access_request(
        AccessRequestSubmission(
            provisioning_request_id=uuid4(),
            user_id=uuid4(),
            request_type="LEAVER",
            requested_roles=("FIELD_OFFICER",),
            sla_deadline_iso="2027-01-15T11:30:00+05:30",
            correlation_id="corr-1",
        )
    )
    assert access_receipt.accepted and access_receipt.mode == "mock"

    crms_receipt = await bundle.crms.publish_persona_delta(
        PersonaDeltaPayload(
            user_id=uuid4(),
            persona_code="CRMS_FIELD_OFFICER",
            grant_status="ACTIVE",
            district_codes=("CBE",),
            correlation_id="corr-2",
        )
    )
    assert crms_receipt.accepted and len(state.crms_deltas) == 1

    notify_receipt = await bundle.sales_notify.send_notification(
        NotificationMessage(
            recipient_user_id=uuid4(),
            template_code="HR_PAYSLIP_PUBLISHED",
            reference_type="PAYSLIP",
            reference_id=str(uuid4()),
            metadata={"period": "2027-01", "salary": 95000, "pan": "ABCDE1234F"},
            correlation_id="corr-3",
        )
    )
    assert notify_receipt.accepted
    recorded_meta = state.notifications[0]["metadata"]
    assert recorded_meta == {"period": "2027-01"}


@pytest.mark.asyncio
async def test_live_http_connector_forwards_headers_and_fails_closed_when_unconfigured() -> None:
    captured_headers: dict[str, str] = {}

    def _handler(request: httpx.Request) -> httpx.Response:
        captured_headers.update(dict(request.headers))
        return httpx.Response(201, json={"batch_id": "fms-batch-001"})

    live_settings = Settings(
        integration_mode="live",
        fms_base_url="https://apim.btp.local/fms",
        shared_core_base_url="",
    )
    bundle = build_connector_bundle(live_settings, transport=httpx.MockTransport(_handler))
    assert bundle.mode == "live"

    run_id = uuid4()
    fms_receipt = await bundle.fms.notify_payroll_finalised(
        payroll_run_id=run_id, company_id=uuid4(), correlation_id="corr-fms-1"
    )
    assert fms_receipt.accepted
    assert fms_receipt.reference_id == "fms-batch-001"
    assert captured_headers.get("x-correlation-id") == "corr-fms-1"
    assert captured_headers.get("idempotency-key") == str(run_id)

    with pytest.raises(UpstreamUnavailableError):
        await bundle.shared_core.write_audit_event(
            actor_user_id=uuid4(),
            action="payroll.finalize",
            resource_type="PAYROLL_RUN",
            resource_id=str(run_id),
            correlation_id="corr-fms-1",
        )


@pytest.mark.asyncio
async def test_outbox_worker_relays_pending_events_and_sanitizes_payload() -> None:
    state = MockConnectorState()
    bundle = build_connector_bundle(Settings(integration_mode="mock"), mock_state=state)
    row = HrOutboxEvent(
        aggregate_type="PayrollRun",
        aggregate_id=uuid4(),
        event_type="PayrollFinalised",
        event_version=1,
        correlation_id="corr-worker-1",
        payload={"payroll_run_id": str(uuid4()), "net_pay": 99999, "status": "FINALISED"},
        publish_status="PENDING",
        retry_count=0,
    )

    fake_scalars = SimpleNamespace(all=lambda: [row])
    fake_result = SimpleNamespace(scalars=lambda: fake_scalars)
    session = AsyncMock()
    session.execute = AsyncMock(return_value=fake_result)

    summary = await relay_pending_outbox_events(session, bundle.event_bus)
    assert summary.processed == 1
    assert summary.published == 1
    assert summary.failed == 0
    assert row.publish_status == "PUBLISHED"
    assert state.published_events[0]["topic"] == "hrms.payrollrun"
    assert "net_pay" not in state.published_events[0]["payload"]


@pytest.mark.asyncio
async def test_outbox_worker_redacts_error_and_marks_failed_after_max_retries() -> None:
    failing_bus = AsyncMock()
    failing_bus.publish_event = AsyncMock(
        side_effect=UpstreamUnavailableError("service_bus", "timeout with PAN ABCDE1234F")
    )
    row = HrOutboxEvent(
        aggregate_type="PayrollRun",
        aggregate_id=uuid4(),
        event_type="PayrollFinalised",
        event_version=1,
        correlation_id="corr-worker-fail",
        payload={"payroll_run_id": str(uuid4())},
        publish_status="PENDING",
        retry_count=4,
    )
    fake_scalars = SimpleNamespace(all=lambda: [row])
    fake_result = SimpleNamespace(scalars=lambda: fake_scalars)
    session = AsyncMock()
    session.execute = AsyncMock(return_value=fake_result)

    summary = await relay_pending_outbox_events(session, failing_bus)
    assert summary.processed == 1
    assert summary.published == 0
    assert summary.failed == 1
    assert row.retry_count == 5
    assert row.publish_status == "FAILED"
    assert row.last_error is not None
    assert "ABCDE1234F" not in row.last_error
