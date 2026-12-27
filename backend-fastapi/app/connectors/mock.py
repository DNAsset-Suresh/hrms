"""Deterministic offline mock adapters implementing all HRMS peer integration ports."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any
from uuid import UUID, uuid4

from app.connectors.protocols import (
    AccessRequestSubmission,
    BusMessageHandle,
    ConnectorReceipt,
    ExpenseEmbedSession,
    NotificationMessage,
    PersonaDeltaPayload,
)
from app.connectors.service_bus import build_cloudevent_envelope
from app.services.outbox import sanitize_event_payload


@dataclass
class MockConnectorState:
    """In-memory inspection log of all outbound calls made during offline/mock runs."""

    access_requests: list[AccessRequestSubmission] = field(default_factory=list)
    audit_events: list[dict[str, str]] = field(default_factory=list)
    crms_deltas: list[PersonaDeltaPayload] = field(default_factory=list)
    officer_availability: list[dict[str, Any]] = field(default_factory=list)
    payroll_notices: list[dict[str, str]] = field(default_factory=list)
    notifications: list[dict[str, Any]] = field(default_factory=list)
    published_events: list[dict[str, Any]] = field(default_factory=list)
    inbound_queue: list[dict[str, Any]] = field(default_factory=list)
    dead_lettered_events: list[dict[str, Any]] = field(default_factory=list)


class MockSharedCoreAdapter:
    """Offline stub for Shared Platform Core (Flows #24 and #26)."""

    def __init__(self, state: MockConnectorState) -> None:
        self._state = state

    async def submit_access_request(self, req: AccessRequestSubmission) -> ConnectorReceipt:
        self._state.access_requests.append(req)
        return ConnectorReceipt(
            accepted=True,
            mode="mock",
            target_system="shared_core",
            reference_id=str(req.provisioning_request_id),
            detail=f"Mock {req.request_type} request queued for {len(req.requested_roles)} role(s).",
        )

    async def create_document_grant(
        self, document_id: UUID, actor_user_id: UUID, *, purpose: str
    ) -> dict[str, str]:
        grant_token = uuid4().hex
        return {
            "mode": "mock",
            "document_id": str(document_id),
            "actor_user_id": str(actor_user_id),
            "grant_url": f"https://mock-docs.btp.local/grants/{document_id}?token={grant_token}",
            "purpose": purpose,
        }

    async def write_audit_event(
        self, *, actor_user_id: UUID, action: str, resource_type: str, resource_id: str, correlation_id: str
    ) -> ConnectorReceipt:
        audit_id = str(uuid4())
        self._state.audit_events.append({
            "audit_id": audit_id,
            "actor_user_id": str(actor_user_id),
            "action": action,
            "resource_type": resource_type,
            "resource_id": resource_id,
            "correlation_id": correlation_id,
        })
        return ConnectorReceipt(
            accepted=True,
            mode="mock",
            target_system="shared_core",
            reference_id=audit_id,
            detail="Recorded in mock shared audit log.",
        )


class MockCrmsAdapter:
    """Offline stub for CRMS district & field officer routing (Flows #5 and #10)."""

    def __init__(self, state: MockConnectorState) -> None:
        self._state = state

    async def publish_persona_delta(self, delta: PersonaDeltaPayload) -> ConnectorReceipt:
        self._state.crms_deltas.append(delta)
        return ConnectorReceipt(
            accepted=True,
            mode="mock",
            target_system="crms",
            reference_id=f"{delta.user_id}:{delta.persona_code}",
            detail=f"Mock CRMS persona {delta.grant_status} across {len(delta.district_codes)} district(s).",
        )

    async def notify_officer_availability(
        self, *, employee_id: UUID, availability_status: str, district_codes: tuple[str, ...], correlation_id: str
    ) -> ConnectorReceipt:
        ref = str(uuid4())
        self._state.officer_availability.append({
            "reference_id": ref,
            "employee_id": str(employee_id),
            "availability_status": availability_status,
            "district_codes": list(district_codes),
            "correlation_id": correlation_id,
        })
        return ConnectorReceipt(
            accepted=True,
            mode="mock",
            target_system="crms",
            reference_id=ref,
            detail=f"Mock CRMS officer availability set to {availability_status}.",
        )


class MockFmsAdapter:
    """Offline stub for BTP Finance Management System (Flows #19–#21 and FMS-SCR-09)."""

    def __init__(self, state: MockConnectorState) -> None:
        self._state = state

    async def notify_payroll_finalised(
        self, *, payroll_run_id: UUID, company_id: UUID, correlation_id: str
    ) -> ConnectorReceipt:
        self._state.payroll_notices.append({
            "payroll_run_id": str(payroll_run_id),
            "company_id": str(company_id),
            "correlation_id": correlation_id,
        })
        return ConnectorReceipt(
            accepted=True,
            mode="mock",
            target_system="fms",
            reference_id=str(payroll_run_id),
            detail="Mock FMS salary-batch handoff accepted.",
        )

    async def get_expense_embed_session(
        self, *, user_id: UUID, company_id: UUID, branch_id: UUID | None
    ) -> ExpenseEmbedSession:
        branch_q = f"&branch_id={branch_id}" if branch_id else ""
        return ExpenseEmbedSession(
            embed_url=f"https://mock-fms.btp.local/screens/FMS-SCR-09?user_id={user_id}{branch_q}",
            target_screen="FMS-SCR-09",
            mode="mock",
            company_id=company_id,
        )


class MockSalesNotificationAdapter:
    """Offline stub enforcing Flow #23 zero-secret / zero-salary reference-only payloads."""

    def __init__(self, state: MockConnectorState) -> None:
        self._state = state

    async def send_notification(self, message: NotificationMessage) -> ConnectorReceipt:
        safe_meta = sanitize_event_payload(message.metadata)
        notification_id = str(uuid4())
        self._state.notifications.append({
            "notification_id": notification_id,
            "recipient_user_id": str(message.recipient_user_id),
            "template_code": message.template_code,
            "reference_type": message.reference_type,
            "reference_id": message.reference_id,
            "metadata": safe_meta,
            "correlation_id": message.correlation_id,
        })
        return ConnectorReceipt(
            accepted=True,
            mode="mock",
            target_system="sales_notify",
            reference_id=notification_id,
            detail="Queued in mock Sales notification service (sanitized).",
        )


class MockEventBusAdapter:
    """Offline Service Bus topic emulator capturing hrms.* domain events."""

    def __init__(self, state: MockConnectorState) -> None:
        self._state = state

    async def publish_event(
        self, *, topic: str, event_type: str, payload: dict[str, Any], correlation_id: str
    ) -> ConnectorReceipt:
        event_id = str(uuid4())
        cloudevent = build_cloudevent_envelope(
            event_id=event_id,
            topic=topic,
            event_type=event_type,
            payload=payload,
            correlation_id=correlation_id,
        )
        self._state.published_events.append({
            "event_id": event_id,
            "topic": topic,
            "event_type": event_type,
            "payload": cloudevent["data"],
            "correlation_id": correlation_id,
            "cloudevent": cloudevent,
        })
        return ConnectorReceipt(
            accepted=True,
            mode="mock",
            target_system="service_bus",
            reference_id=event_id,
            detail=f"Published to mock topic {topic}.",
        )

    async def receive_inbound_messages(
        self,
        *,
        topics: tuple[tuple[str, str], ...] = (),
        max_messages: int = 25,
    ) -> list[BusMessageHandle]:
        _ = topics
        batch = self._state.inbound_queue[:max_messages]
        del self._state.inbound_queue[:max_messages]
        handles: list[BusMessageHandle] = []
        for item in batch:
            async def _noop_complete() -> None:
                return None

            async def _record_dlq(reason: str, payload_item: dict[str, Any] = item) -> None:
                self._state.dead_lettered_events.append({"item": payload_item, "reason": reason})

            handles.append(
                BusMessageHandle(
                    topic=str(item.get("topic") or "shared.identity"),
                    subscription=str(item.get("subscription") or "hrms-worker"),
                    raw_body=item.get("raw_body", item),
                    message_id=item.get("message_id"),
                    correlation_id=item.get("correlation_id"),
                    complete_fn=_noop_complete,
                    dead_letter_fn=_record_dlq,
                )
            )
        return handles
