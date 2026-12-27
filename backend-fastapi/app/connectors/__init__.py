"""Pluggable Ports & Adapters for peer BTP systems (mock now, live HTTP/Service Bus later)."""

from app.connectors.ai_model import AzureOpenAiModelAdapter, MockAiModelAdapter
from app.connectors.protocols import (
    AccessRequestSubmission,
    AiModelPort,
    AiSynthesisRequest,
    AiSynthesisResult,
    BusMessageHandle,
    ConnectorBundle,
    ConnectorReceipt,
    CrmsPort,
    EventBusPort,
    ExpenseEmbedSession,
    FmsPort,
    NotificationMessage,
    PersonaDeltaPayload,
    SalesNotificationPort,
    SharedCorePort,
)
from app.connectors.registry import build_connector_bundle, get_connectors
from app.connectors.service_bus import AzureServiceBusEventAdapter, build_cloudevent_envelope

__all__ = [
    "AccessRequestSubmission",
    "AiModelPort",
    "AiSynthesisRequest",
    "AiSynthesisResult",
    "AzureOpenAiModelAdapter",
    "AzureServiceBusEventAdapter",
    "BusMessageHandle",
    "ConnectorBundle",
    "ConnectorReceipt",
    "CrmsPort",
    "EventBusPort",
    "ExpenseEmbedSession",
    "FmsPort",
    "MockAiModelAdapter",
    "NotificationMessage",
    "PersonaDeltaPayload",
    "SalesNotificationPort",
    "SharedCorePort",
    "build_cloudevent_envelope",
    "build_connector_bundle",
    "get_connectors",
]
