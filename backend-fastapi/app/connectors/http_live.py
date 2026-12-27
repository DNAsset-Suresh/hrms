"""Live HTTP/APIM adapters used when INTEGRATION_MODE=live."""

from __future__ import annotations

from typing import Any, Literal
from uuid import UUID, uuid4

import httpx
from fastapi import status

from app.connectors.protocols import (
    AccessRequestSubmission,
    ConnectorReceipt,
    ExpenseEmbedSession,
    NotificationMessage,
    PersonaDeltaPayload,
    SharedOfficeRecord,
    SharedOfficeRequest,
    SharedRoleRecord,
)
from app.core.errors import AppError
from app.core.logging import get_correlation_id
from app.services.outbox import sanitize_event_payload


class UpstreamUnavailableError(AppError):
    """Raised when a peer BTP system is unconfigured or fails during live integration."""

    def __init__(self, system_name: str, message: str) -> None:
        super().__init__(
            f"{system_name} integration unavailable: {message}",
            code=f"UPSTREAM_{system_name.upper()}_UNAVAILABLE",
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        )


async def _request_json(
    *,
    method: Literal["GET", "POST"],
    system_name: str,
    base_url: str,
    path: str,
    correlation_id: str,
    timeout_seconds: float,
    body: dict[str, Any] | None = None,
    params: dict[str, str] | None = None,
    idempotency_key: str | None = None,
    allow_404: bool = False,
    transport: httpx.AsyncBaseTransport | None = None,
) -> dict[str, Any] | list[Any] | None:
    """Send a standardized HTTP JSON request to a peer APIM endpoint with safe error mapping."""
    cleaned_base = base_url.strip().rstrip("/")
    if not cleaned_base:
        raise UpstreamUnavailableError(system_name, "Base URL is not configured for INTEGRATION_MODE=live.")

    headers = {
        "X-Correlation-ID": correlation_id,
        "Content-Type": "application/json",
    }
    if idempotency_key:
        headers["Idempotency-Key"] = idempotency_key

    try:
        async with httpx.AsyncClient(
            base_url=cleaned_base, timeout=timeout_seconds, transport=transport
        ) as client:
            resp = await client.request(method, path, json=body, params=params, headers=headers)
        if allow_404 and resp.status_code == status.HTTP_404_NOT_FOUND:
            return None
        if resp.status_code >= 400:
            raise UpstreamUnavailableError(system_name, f"HTTP {resp.status_code} from {path}.")
        if not resp.content:
            return {}
        data = resp.json()
        return data if isinstance(data, (dict, list)) else {"raw": data}
    except httpx.HTTPError as exc:
        raise UpstreamUnavailableError(system_name, type(exc).__name__) from exc


async def _post_json(
    *,
    system_name: str,
    base_url: str,
    path: str,
    body: dict[str, Any],
    correlation_id: str,
    timeout_seconds: float,
    idempotency_key: str | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
) -> dict[str, Any]:
    """Send a standardized JSON POST to a peer APIM endpoint."""
    res = await _request_json(
        method="POST",
        system_name=system_name,
        base_url=base_url,
        path=path,
        body=body,
        correlation_id=correlation_id,
        timeout_seconds=timeout_seconds,
        idempotency_key=idempotency_key,
        transport=transport,
    )
    return res if isinstance(res, dict) else {"raw": res}


def _parse_shared_office(raw: dict[str, Any]) -> SharedOfficeRecord:
    raw_status = str(raw.get("office_status") or raw.get("status") or "ACTIVE").upper()
    office_status: Literal["ACTIVE", "INACTIVE"] = "ACTIVE" if raw_status == "ACTIVE" else "INACTIVE"
    parent_raw = raw.get("parent_office_id")
    return SharedOfficeRecord(
        office_id=UUID(str(raw["office_id"])),
        organisation_id=UUID(str(raw.get("organisation_id") or UUID(int=0))),
        office_code=str(raw.get("office_code") or ""),
        office_name=str(raw.get("office_name") or raw.get("name") or ""),
        office_status=office_status,
        parent_office_id=UUID(str(parent_raw)) if parent_raw else None,
    )


class HttpSharedCoreAdapter:
    """Live HTTP adapter for Shared Platform Core (APIM)."""

    def __init__(
        self, base_url: str, *, timeout_seconds: float = 5.0, transport: httpx.AsyncBaseTransport | None = None
    ) -> None:
        self._base_url = base_url
        self._timeout = timeout_seconds
        self._transport = transport

    async def submit_access_request(self, req: AccessRequestSubmission) -> ConnectorReceipt:
        data = await _post_json(
            system_name="shared_core",
            base_url=self._base_url,
            path="/api/v1/admin-access-requests",
            body={
                "provisioning_request_id": str(req.provisioning_request_id),
                "user_id": str(req.user_id),
                "request_type": req.request_type,
                "requested_roles": list(req.requested_roles),
                "sla_deadline_iso": req.sla_deadline_iso,
            },
            correlation_id=req.correlation_id,
            timeout_seconds=self._timeout,
            idempotency_key=str(req.provisioning_request_id),
            transport=self._transport,
        )
        return ConnectorReceipt(
            accepted=True,
            mode="live",
            target_system="shared_core",
            reference_id=str(data.get("request_id") or req.provisioning_request_id),
        )

    async def create_document_grant(
        self, document_id: UUID, actor_user_id: UUID, *, purpose: str
    ) -> dict[str, str]:
        data = await _post_json(
            system_name="shared_core",
            base_url=self._base_url,
            path=f"/api/v1/documents/{document_id}/grants",
            body={"actor_user_id": str(actor_user_id), "purpose": purpose},
            correlation_id=uuid4().hex,
            timeout_seconds=self._timeout,
            transport=self._transport,
        )
        return {k: str(v) for k, v in data.items()}

    async def write_audit_event(
        self, *, actor_user_id: UUID, action: str, resource_type: str, resource_id: str, correlation_id: str
    ) -> ConnectorReceipt:
        data = await _post_json(
            system_name="shared_core",
            base_url=self._base_url,
            path="/api/v1/audit-logs",
            body={
                "actor_user_id": str(actor_user_id),
                "action": action,
                "resource_type": resource_type,
                "resource_id": resource_id,
            },
            correlation_id=correlation_id,
            timeout_seconds=self._timeout,
            transport=self._transport,
        )
        return ConnectorReceipt(
            accepted=True,
            mode="live",
            target_system="shared_core",
            reference_id=str(data.get("audit_id") or correlation_id),
        )

    async def list_roles(self) -> list[SharedRoleRecord]:
        raw = await _request_json(
            method="GET",
            system_name="shared_core",
            base_url=self._base_url,
            path="/api/v1/roles",
            correlation_id=get_correlation_id(),
            timeout_seconds=self._timeout,
            transport=self._transport,
        )
        items = raw.get("items", []) if isinstance(raw, dict) else raw
        return [
            SharedRoleRecord(role_id=UUID(str(r["role_id"])), role_code=str(r["role_code"]).upper())
            for r in items or []
        ]

    async def get_office(self, office_id: UUID) -> SharedOfficeRecord | None:
        raw = await _request_json(
            method="GET",
            system_name="shared_core",
            base_url=self._base_url,
            path=f"/api/v1/offices/{office_id}",
            correlation_id=get_correlation_id(),
            timeout_seconds=self._timeout,
            allow_404=True,
            transport=self._transport,
        )
        if not isinstance(raw, dict):
            return None
        return _parse_shared_office(raw)

    async def list_offices(
        self, *, organisation_id: UUID | None = None, active_only: bool = True
    ) -> list[SharedOfficeRecord]:
        params: dict[str, str] = {"active_only": str(active_only).lower()}
        if organisation_id is not None:
            params["organisation_id"] = str(organisation_id)
        raw = await _request_json(
            method="GET",
            system_name="shared_core",
            base_url=self._base_url,
            path="/api/v1/offices",
            params=params,
            correlation_id=get_correlation_id(),
            timeout_seconds=self._timeout,
            transport=self._transport,
        )
        items = raw.get("items", []) if isinstance(raw, dict) else (raw if isinstance(raw, list) else [])
        return [_parse_shared_office(item) for item in items if isinstance(item, dict)]

    async def request_office(self, req: SharedOfficeRequest) -> SharedOfficeRecord:
        data = await _post_json(
            system_name="shared_core",
            base_url=self._base_url,
            path="/api/v1/offices",
            body={
                "organisation_id": str(req.organisation_id),
                "office_code": req.office_code,
                "office_name": req.office_name,
                "parent_office_id": str(req.parent_office_id) if req.parent_office_id else None,
            },
            correlation_id=req.correlation_id,
            timeout_seconds=self._timeout,
            idempotency_key=req.idempotency_key,
            transport=self._transport,
        )
        return _parse_shared_office(data)


class HttpCrmsAdapter:
    """Live HTTP adapter for CRMS peer system (APIM)."""

    def __init__(
        self, base_url: str, *, timeout_seconds: float = 5.0, transport: httpx.AsyncBaseTransport | None = None
    ) -> None:
        self._base_url = base_url
        self._timeout = timeout_seconds
        self._transport = transport

    async def publish_persona_delta(self, delta: PersonaDeltaPayload) -> ConnectorReceipt:
        data = await _post_json(
            system_name="crms",
            base_url=self._base_url,
            path="/api/v1/hrms-sync/persona-deltas",
            body={
                "user_id": str(delta.user_id),
                "persona_code": delta.persona_code,
                "grant_status": delta.grant_status,
                "district_codes": list(delta.district_codes),
            },
            correlation_id=delta.correlation_id,
            timeout_seconds=self._timeout,
            transport=self._transport,
        )
        return ConnectorReceipt(
            accepted=True,
            mode="live",
            target_system="crms",
            reference_id=str(data.get("sync_id") or delta.user_id),
        )

    async def notify_officer_availability(
        self, *, employee_id: UUID, availability_status: str, district_codes: tuple[str, ...], correlation_id: str
    ) -> ConnectorReceipt:
        data = await _post_json(
            system_name="crms",
            base_url=self._base_url,
            path="/api/v1/hrms-sync/officer-availability",
            body={
                "employee_id": str(employee_id),
                "availability_status": availability_status,
                "district_codes": list(district_codes),
            },
            correlation_id=correlation_id,
            timeout_seconds=self._timeout,
            transport=self._transport,
        )
        return ConnectorReceipt(
            accepted=True,
            mode="live",
            target_system="crms",
            reference_id=str(data.get("sync_id") or employee_id),
        )


class HttpFmsAdapter:
    """Live HTTP adapter for BTP FMS (APIM)."""

    def __init__(
        self, base_url: str, *, timeout_seconds: float = 5.0, transport: httpx.AsyncBaseTransport | None = None
    ) -> None:
        self._base_url = base_url
        self._timeout = timeout_seconds
        self._transport = transport

    async def notify_payroll_finalised(
        self, *, payroll_run_id: UUID, company_id: UUID, correlation_id: str
    ) -> ConnectorReceipt:
        data = await _post_json(
            system_name="fms",
            base_url=self._base_url,
            path="/api/v1/salary-batches/payroll-finalised",
            body={"payroll_run_id": str(payroll_run_id), "company_id": str(company_id)},
            correlation_id=correlation_id,
            timeout_seconds=self._timeout,
            idempotency_key=str(payroll_run_id),
            transport=self._transport,
        )
        return ConnectorReceipt(
            accepted=True,
            mode="live",
            target_system="fms",
            reference_id=str(data.get("batch_id") or payroll_run_id),
        )

    async def get_expense_embed_session(
        self, *, user_id: UUID, company_id: UUID, branch_id: UUID | None
    ) -> ExpenseEmbedSession:
        cleaned = self._base_url.strip().rstrip("/")
        if not cleaned:
            raise UpstreamUnavailableError("fms", "FMS_BASE_URL is not configured for INTEGRATION_MODE=live.")
        branch_q = f"&branch_id={branch_id}" if branch_id else ""
        return ExpenseEmbedSession(
            embed_url=f"{cleaned}/screens/FMS-SCR-09?user_id={user_id}{branch_q}",
            target_screen="FMS-SCR-09",
            mode="live",
            company_id=company_id,
        )


class HttpSalesNotificationAdapter:
    """Live Flow #23 notification client guaranteeing reference-only non-sensitive metadata."""

    def __init__(
        self, base_url: str, *, timeout_seconds: float = 5.0, transport: httpx.AsyncBaseTransport | None = None
    ) -> None:
        self._base_url = base_url
        self._timeout = timeout_seconds
        self._transport = transport

    async def send_notification(self, message: NotificationMessage) -> ConnectorReceipt:
        safe_meta = sanitize_event_payload(message.metadata)
        data = await _post_json(
            system_name="sales_notify",
            base_url=self._base_url,
            path="/api/v1/notifications",
            body={
                "recipient_user_id": str(message.recipient_user_id),
                "template_code": message.template_code,
                "reference_type": message.reference_type,
                "reference_id": message.reference_id,
                "metadata": safe_meta,
            },
            correlation_id=message.correlation_id,
            timeout_seconds=self._timeout,
            transport=self._transport,
        )
        return ConnectorReceipt(
            accepted=True,
            mode="live",
            target_system="sales_notify",
            reference_id=str(data.get("notification_id") or message.reference_id),
        )
