"""Transactional outbox service (Integration Principle 2 & HRMS DB §3)."""

from __future__ import annotations

from typing import Any
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.logging import get_correlation_id
from app.models.outbox import HrOutboxEvent

_FORBIDDEN_EVENT_KEYS = frozenset({
    "password",
    "secret",
    "token",
    "authorization",
    "ifsc",
    "ifsc_code",
    "account_token",
    "annual_ctc",
    "salary",
    "gross_pay",
    "net_pay",
    "band_min",
    "band_max",
    "pan",
    "aadhaar",
    "aadhaar_ref",
    "uan",
    "esic",
    "esi",
    "passport",
    "bank_account",
    "account_number",
    "medical",
    "medical_notes",
    "diagnosis",
    "medical_certificate",
})


def sanitize_event_payload(payload: dict[str, Any]) -> dict[str, Any]:
    """Return an immutable copy of event payload with restricted/PII keys stripped."""
    sanitized: dict[str, Any] = {}
    for key, value in payload.items():
        if key.lower() in _FORBIDDEN_EVENT_KEYS:
            continue
        if isinstance(value, dict):
            sanitized[key] = sanitize_event_payload(value)
        elif isinstance(value, list):
            sanitized[key] = [
                sanitize_event_payload(item) if isinstance(item, dict) else item
                for item in value
            ]
        elif isinstance(value, UUID):
            sanitized[key] = str(value)
        else:
            sanitized[key] = value
    return sanitized


def enqueue_outbox_event(
    session: AsyncSession,
    *,
    aggregate_type: str,
    aggregate_id: UUID,
    event_type: str,
    payload: dict[str, Any],
    event_version: int = 1,
    correlation_id: str | None = None,
) -> HrOutboxEvent:
    """Attach a sanitized domain event to the active DB transaction (commits with caller)."""
    event = HrOutboxEvent(
        aggregate_type=aggregate_type,
        aggregate_id=aggregate_id,
        event_type=event_type,
        event_version=event_version,
        correlation_id=correlation_id or get_correlation_id(),
        payload=sanitize_event_payload(payload),
        publish_status="PENDING",
    )
    session.add(event)
    return event
