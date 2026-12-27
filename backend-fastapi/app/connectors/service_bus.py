"""Azure Service Bus adapter, CloudEvents 1.0 builder & Flow #25 inbound parser."""

from __future__ import annotations

import json
from collections.abc import Callable
from contextlib import AsyncExitStack
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

from app.connectors.http_live import UpstreamUnavailableError
from app.connectors.protocols import BusMessageHandle, ConnectorReceipt
from app.core.errors import ValidationAppError
from app.core.logging import get_logger, redact_text
from app.services.outbox import sanitize_event_payload

logger = get_logger(__name__)

DEFAULT_INBOUND_TOPICS: tuple[tuple[str, str], ...] = (
    ("shared.identity", "hrms-worker"),
    ("shared.access", "hrms-worker"),
    ("crms.consent", "hrms-worker"),
    ("btp.fms", "hrms-worker"),
)


@dataclass(frozen=True)
class InboundBusEnvelope:
    """Normalized inbound domain event unpacked from CloudEvents 1.0 or plain JSON."""

    message_id: str
    event_type: str
    source_system: str
    correlation_id: str
    payload: dict[str, Any]


def build_cloudevent_envelope(
    *,
    topic: str,
    event_type: str,
    payload: dict[str, Any],
    correlation_id: str,
    event_id: str | None = None,
    subject: str | None = None,
    event_version: int = 1,
) -> dict[str, Any]:
    """Build a CloudEvents 1.0 JSON envelope with sanitized data payload."""
    safe_data = sanitize_event_payload(payload)
    topic_segment = topic.removeprefix("hrms.").strip() or "domain"
    return {
        "specversion": "1.0",
        "id": event_id or str(uuid4()),
        "source": "urn:btp:hrms",
        "type": f"com.btp.hrms.{topic_segment}.{event_type}",
        "time": datetime.now(UTC).isoformat().replace("+00:00", "Z"),
        "subject": subject or str(safe_data.get("aggregate_id") or topic),
        "datacontenttype": "application/json",
        "data": safe_data,
        "metadata": {
            "correlationId": correlation_id,
            "traceId": correlation_id,
            "version": f"{event_version}.0.0",
            "topic": topic,
        },
    }


def _decode_raw_body(raw_body: str | bytes | dict[str, Any]) -> dict[str, Any]:
    if isinstance(raw_body, dict):
        return raw_body
    text = raw_body.decode("utf-8") if isinstance(raw_body, bytes) else raw_body
    try:
        parsed = json.loads(text)
    except (json.JSONDecodeError, UnicodeDecodeError) as exc:
        raise ValidationAppError("Malformed JSON in inbound Service Bus message.") from exc
    if not isinstance(parsed, dict):
        raise ValidationAppError("Inbound Service Bus message must decode to a JSON object.")
    return parsed


def parse_inbound_bus_envelope(
    raw_body: str | bytes | dict[str, Any],
    *,
    message_id: str | None = None,
    correlation_id: str | None = None,
    default_source_system: str = "BTP_BUS",
) -> InboundBusEnvelope:
    """Unpack a CloudEvents 1.0 or legacy JSON body into InboundBusEnvelope."""
    body = _decode_raw_body(raw_body)
    if body.get("specversion") == "1.0":
        raw_type = str(body.get("event_type") or body.get("type") or "").strip()
        event_type = raw_type.rsplit(".", 1)[-1] if "." in raw_type else raw_type
        raw_meta = body.get("metadata")
        meta: dict[str, Any] = raw_meta if isinstance(raw_meta, dict) else {}
        msg_id = str(body.get("id") or message_id or "").strip()
        source = str(body.get("source_system") or body.get("source") or default_source_system)[:30]
        corr_id = str(meta.get("correlationId") or body.get("correlation_id") or correlation_id or msg_id)[:80]
        data = body.get("data")
    else:
        event_type = str(body.get("event_type") or "").strip()
        msg_id = str(body.get("message_id") or message_id or "").strip()
        source = str(body.get("source_system") or default_source_system)[:30]
        corr_id = str(body.get("correlation_id") or correlation_id or msg_id)[:80]
        data = body.get("payload") if isinstance(body.get("payload"), dict) else body

    if not event_type or not msg_id or not isinstance(data, dict):
        raise ValidationAppError("Inbound Service Bus message missing event_type, message_id, or object data.")
    return InboundBusEnvelope(
        message_id=msg_id[:120],
        event_type=event_type[:80],
        source_system=source or default_source_system,
        correlation_id=corr_id or msg_id[:80],
        payload=data,
    )


def _message_bytes(raw_msg: Any) -> str | bytes | dict[str, Any]:
    body = getattr(raw_msg, "body", b"")
    if isinstance(body, (str, bytes, dict)):
        return body
    if isinstance(body, (list, tuple)):
        return b"".join(bytes(part) for part in body)
    return b"".join(bytes(part) for part in body)


def _wrap_bus_handle(topic_name: str, sub_name: str, receiver: Any, msg: Any) -> BusMessageHandle:
    async def _complete() -> None:
        await receiver.complete_message(msg)

    async def _dead_letter(reason: str) -> None:
        await receiver.dead_letter_message(msg, reason="InvalidInboundEvent", error_description=reason)

    return BusMessageHandle(
        topic=topic_name,
        subscription=sub_name,
        raw_body=_message_bytes(msg),
        message_id=getattr(msg, "message_id", None),
        correlation_id=getattr(msg, "correlation_id", None),
        complete_fn=_complete,
        dead_letter_fn=_dead_letter,
    )


class AzureServiceBusEventAdapter:
    """Azure Service Bus CloudEvents 1.0 publisher and Flow #25 topic receiver."""

    def __init__(
        self,
        connection_string: str,
        *,
        client_factory: Callable[[str], Any] | None = None,
        message_factory: Callable[..., Any] | None = None,
    ) -> None:
        self._connection_string = connection_string
        self._client_factory = client_factory
        self._message_factory = message_factory

    def _resolve_sdk(self) -> tuple[Callable[[str], Any], Callable[..., Any]]:
        if not self._connection_string.strip():
            raise UpstreamUnavailableError(
                "service_bus", "SERVICE_BUS_CONNECTION_STRING is required in live mode."
            )
        if self._client_factory is not None:
            msg_fn = self._message_factory or (lambda body, **kw: {"body": body, **kw})
            return self._client_factory, msg_fn
        try:
            from azure.servicebus import ServiceBusMessage  # type: ignore[import-not-found]
            from azure.servicebus.aio import ServiceBusClient  # type: ignore[import-not-found]
        except ImportError as exc:
            raise UpstreamUnavailableError(
                "service_bus",
                "azure-servicebus SDK is not installed; install [azure] extra for live mode.",
            ) from exc
        return ServiceBusClient.from_connection_string, ServiceBusMessage

    async def publish_event(
        self, *, topic: str, event_type: str, payload: dict[str, Any], correlation_id: str
    ) -> ConnectorReceipt:
        """Publish a CloudEvents 1.0 message to an Azure Service Bus topic."""
        client_factory, msg_factory = self._resolve_sdk()
        envelope = build_cloudevent_envelope(
            topic=topic, event_type=event_type, payload=payload, correlation_id=correlation_id
        )
        msg = msg_factory(
            json.dumps(envelope),
            message_id=envelope["id"],
            correlation_id=correlation_id,
            subject=event_type,
            content_type="application/cloudevents+json",
        )
        try:
            async with (
                client_factory(self._connection_string) as client,
                client.get_topic_sender(topic_name=topic) as sender,
            ):
                await sender.send_messages(msg)
        except UpstreamUnavailableError:
            raise
        except Exception as exc:
            raise UpstreamUnavailableError("service_bus", redact_text(str(exc))) from exc
        return ConnectorReceipt(
            accepted=True,
            mode="live",
            target_system="service_bus",
            reference_id=str(envelope["id"]),
            detail=f"Published CloudEvent {envelope['type']} to {topic}.",
        )

    async def receive_inbound_messages(
        self,
        *,
        topics: tuple[tuple[str, str], ...] = DEFAULT_INBOUND_TOPICS,
        max_messages: int = 25,
        exit_stack: AsyncExitStack | None = None,
    ) -> list[BusMessageHandle]:
        """Receive pending inbound subscription messages wrapped with ack & DLQ hooks."""
        client_factory, _ = self._resolve_sdk()
        target_topics = topics or DEFAULT_INBOUND_TOPICS
        handles: list[BusMessageHandle] = []

        async def _collect(stack: AsyncExitStack) -> None:
            client = await stack.enter_async_context(client_factory(self._connection_string))
            for topic_name, sub_name in target_topics:
                if len(handles) >= max_messages:
                    break
                receiver = await stack.enter_async_context(
                    client.get_subscription_receiver(topic_name=topic_name, subscription_name=sub_name)
                )
                batch = await receiver.receive_messages(
                    max_message_count=max_messages - len(handles), max_wait_time=1
                )
                for msg in batch:
                    handles.append(_wrap_bus_handle(topic_name, sub_name, receiver, msg))

        if exit_stack is not None:
            await _collect(exit_stack)
        else:
            async with AsyncExitStack() as temp_stack:
                await _collect(temp_stack)
        return handles


LiveEventBusStubAdapter = AzureServiceBusEventAdapter
