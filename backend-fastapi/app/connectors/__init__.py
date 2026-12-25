"""Pluggable Ports & Adapters for peer BTP systems (mock now, live HTTP/Service Bus later)."""

from app.connectors.protocols import (
    AccessRequestSubmission,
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

__all__ = [
    "AccessRequestSubmission",
    "ConnectorBundle",
    "ConnectorReceipt",
    "CrmsPort",
    "EventBusPort",
    "ExpenseEmbedSession",
    "FmsPort",
    "NotificationMessage",
    "PersonaDeltaPayload",
    "SalesNotificationPort",
    "SharedCorePort",
    "build_connector_bundle",
    "get_connectors",
]
