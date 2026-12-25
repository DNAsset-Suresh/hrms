"""Connector bundle factory resolving Mock vs Live adapters from Settings."""

from __future__ import annotations

import httpx

from app.connectors.http_live import (
    HttpCrmsAdapter,
    HttpFmsAdapter,
    HttpSalesNotificationAdapter,
    HttpSharedCoreAdapter,
    LiveEventBusStubAdapter,
)
from app.connectors.mock import (
    MockConnectorState,
    MockCrmsAdapter,
    MockEventBusAdapter,
    MockFmsAdapter,
    MockSalesNotificationAdapter,
    MockSharedCoreAdapter,
)
from app.connectors.protocols import ConnectorBundle
from app.core.config import Settings, get_settings

_MOCK_STATE = MockConnectorState()


def get_mock_connector_state() -> MockConnectorState:
    """Return shared in-memory mock connector ledger for inspection in dev/tests."""
    return _MOCK_STATE


def build_connector_bundle(
    settings: Settings | None = None,
    *,
    mock_state: MockConnectorState | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
) -> ConnectorBundle:
    """Construct the active mock or live ConnectorBundle based on INTEGRATION_MODE."""
    cfg = settings or get_settings()
    if cfg.integration_mode == "live":
        return ConnectorBundle(
            mode="live",
            shared_core=HttpSharedCoreAdapter(
                cfg.shared_core_base_url,
                timeout_seconds=cfg.connector_timeout_seconds,
                transport=transport,
            ),
            crms=HttpCrmsAdapter(
                cfg.crms_base_url,
                timeout_seconds=cfg.connector_timeout_seconds,
                transport=transport,
            ),
            fms=HttpFmsAdapter(
                cfg.fms_base_url,
                timeout_seconds=cfg.connector_timeout_seconds,
                transport=transport,
            ),
            sales_notify=HttpSalesNotificationAdapter(
                cfg.sales_notify_base_url,
                timeout_seconds=cfg.connector_timeout_seconds,
                transport=transport,
            ),
            event_bus=LiveEventBusStubAdapter(cfg.service_bus_connection_string),
        )

    state = mock_state or _MOCK_STATE
    return ConnectorBundle(
        mode="mock",
        shared_core=MockSharedCoreAdapter(state),
        crms=MockCrmsAdapter(state),
        fms=MockFmsAdapter(state),
        sales_notify=MockSalesNotificationAdapter(state),
        event_bus=MockEventBusAdapter(state),
    )


def get_connectors() -> ConnectorBundle:
    """FastAPI dependency returning active mock or live peer connectors."""
    return build_connector_bundle(get_settings())
