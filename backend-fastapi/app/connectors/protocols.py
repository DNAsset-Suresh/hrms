"""Typed Ports (Protocol interfaces) & immutable DTOs for HRMS external integrations."""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any, Literal, Protocol
from uuid import UUID


@dataclass(frozen=True)
class ConnectorReceipt:
    """Standard acknowledgement returned by mock or live peer adapters."""

    accepted: bool
    mode: Literal["mock", "live"]
    target_system: str
    reference_id: str
    detail: str = ""


@dataclass(frozen=True)
class AccessRequestSubmission:
    """Flow #24 payload sent from HRMS Lifecycle to Shared Core admin_access_requests."""

    provisioning_request_id: UUID
    user_id: UUID
    request_type: Literal["JOINER", "MOVER", "LEAVER"]
    requested_roles: tuple[str, ...]
    sla_deadline_iso: str
    correlation_id: str


@dataclass(frozen=True)
class PersonaDeltaPayload:
    """Flow #5 CRMS persona grant/revoke delta emitted via Shared Catalogue."""

    user_id: UUID
    persona_code: str
    grant_status: Literal["ACTIVE", "REVOKED"]
    district_codes: tuple[str, ...]
    correlation_id: str


@dataclass(frozen=True)
class ExpenseEmbedSession:
    """H8 -> FMS F5 embedded expense portal (FMS-SCR-09) session reference."""

    embed_url: str
    target_screen: str
    mode: Literal["mock", "live"]
    company_id: UUID


@dataclass(frozen=True)
class NotificationMessage:
    """Flow #23 reference-only notification payload to Sales Notification Service."""

    recipient_user_id: UUID
    template_code: str
    reference_type: str
    reference_id: str
    metadata: dict[str, Any]
    correlation_id: str


@dataclass(frozen=True)
class SharedOfficeRecord:
    """Authoritative shared office metadata owned by Shared Platform Core (Sales Module 1)."""

    office_id: UUID
    organisation_id: UUID
    office_code: str
    office_name: str
    office_status: Literal["ACTIVE", "INACTIVE"]
    parent_office_id: UUID | None = None


@dataclass(frozen=True)
class SharedOfficeRequest:
    """Request payload sent to Shared Core to provision a new authoritative office."""

    organisation_id: UUID
    office_code: str
    office_name: str
    parent_office_id: UUID | None
    correlation_id: str
    idempotency_key: str


@dataclass(frozen=True)
class SharedRoleRecord:
    """An access role in the shared platform's role catalogue."""

    role_id: UUID
    role_code: str


class SharedOfficeStore(Protocol):
    """Where the mock Shared Core adapter keeps its office records."""

    async def get_office(self, office_id: UUID) -> SharedOfficeRecord | None: ...

    async def list_offices(
        self, *, organisation_id: UUID | None = None, active_only: bool = True
    ) -> list[SharedOfficeRecord]: ...

    async def request_office(self, req: SharedOfficeRequest) -> SharedOfficeRecord: ...


class SharedCorePort(Protocol):
    """Port for Shared Platform Core (Flows #24, #26, and shared office master)."""

    async def submit_access_request(self, req: AccessRequestSubmission) -> ConnectorReceipt: ...

    async def create_document_grant(
        self, document_id: UUID, actor_user_id: UUID, *, purpose: str
    ) -> dict[str, str]: ...

    async def write_audit_event(
        self, *, actor_user_id: UUID, action: str, resource_type: str, resource_id: str, correlation_id: str
    ) -> ConnectorReceipt: ...

    async def get_office(self, office_id: UUID) -> SharedOfficeRecord | None: ...

    async def list_offices(
        self, *, organisation_id: UUID | None = None, active_only: bool = True
    ) -> list[SharedOfficeRecord]: ...

    async def request_office(self, req: SharedOfficeRequest) -> SharedOfficeRecord: ...

    async def list_roles(self) -> list[SharedRoleRecord]: ...


class CrmsPort(Protocol):
    """Port for CRMS District & Field-Officer Integration (Flows #5 and #10)."""

    async def publish_persona_delta(self, delta: PersonaDeltaPayload) -> ConnectorReceipt: ...

    async def notify_officer_availability(
        self, *, employee_id: UUID, availability_status: str, district_codes: tuple[str, ...], correlation_id: str
    ) -> ConnectorReceipt: ...


class FmsPort(Protocol):
    """Port for BTP Finance Management System (Flows #19, #20, #21, and FMS-SCR-09)."""

    async def notify_payroll_finalised(
        self, *, payroll_run_id: UUID, company_id: UUID, correlation_id: str
    ) -> ConnectorReceipt: ...

    async def get_expense_embed_session(
        self, *, user_id: UUID, company_id: UUID, branch_id: UUID | None
    ) -> ExpenseEmbedSession: ...


class SalesNotificationPort(Protocol):
    """Port for Sales Platform Notification Service (Flow #23 — references only, zero PII/salary)."""

    async def send_notification(self, message: NotificationMessage) -> ConnectorReceipt: ...


@dataclass(frozen=True)
class BusMessageHandle:
    """One received inbound Event Bus message with ack & DLQ callbacks."""

    topic: str
    subscription: str
    raw_body: str | bytes | dict[str, Any]
    message_id: str | None
    correlation_id: str | None
    complete_fn: Callable[[], Awaitable[None]]
    dead_letter_fn: Callable[[str], Awaitable[None]]


class EventBusPort(Protocol):
    """Port for publishing CloudEvents 1.0 & receiving Flow #25 topics on Service Bus."""

    async def publish_event(
        self, *, topic: str, event_type: str, payload: dict[str, Any], correlation_id: str
    ) -> ConnectorReceipt: ...

    async def receive_inbound_messages(
        self,
        *,
        topics: tuple[tuple[str, str], ...] = (),
        max_messages: int = 25,
    ) -> list[BusMessageHandle]: ...


@dataclass(frozen=True)
class AiSynthesisRequest:
    """Sanitized context passed to AiModelPort after central PDP authorization."""

    intent_key: str
    prompt_redacted: str
    structured_data: dict[str, Any]
    sources: tuple[str, ...]
    correlation_id: str


@dataclass(frozen=True)
class AiSynthesisResult:
    """Redacted natural-language synthesis returned by AiModelPort."""

    summary: str
    mode: Literal["mock", "live"]
    model_name: str
    filtered: bool = False


class AiModelPort(Protocol):
    """Port for Azure OpenAI + Content Safety synthesis (deterministic fallback in mock mode)."""

    async def synthesize_response(self, req: AiSynthesisRequest) -> AiSynthesisResult: ...


@dataclass(frozen=True)
class ConnectorBundle:
    """Active adapter bundle resolved from Settings.integration_mode."""

    mode: Literal["mock", "live"]
    shared_core: SharedCorePort
    crms: CrmsPort
    fms: FmsPort
    sales_notify: SalesNotificationPort
    event_bus: EventBusPort
    ai_model: AiModelPort | None = None
