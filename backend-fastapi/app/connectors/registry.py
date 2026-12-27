"""Connector bundle factory resolving Mock vs Live adapters from Settings."""

from __future__ import annotations

import httpx

from app.connectors.ai_model import AzureOpenAiModelAdapter, MockAiModelAdapter
from app.connectors.http_live import (
    HttpCrmsAdapter,
    HttpFmsAdapter,
    HttpSalesNotificationAdapter,
    HttpSharedCoreAdapter,
)
from app.connectors.mock import (
    MockConnectorState,
    MockCrmsAdapter,
    MockEventBusAdapter,
    MockFmsAdapter,
    MockSalesNotificationAdapter,
    MockSharedCoreAdapter,
)
from app.connectors.protocols import ConnectorBundle, SharedOfficeStore
from app.connectors.service_bus import AzureServiceBusEventAdapter
from app.core.config import Settings, get_settings

_MOCK_STATE = MockConnectorState()


def get_mock_connector_state() -> MockConnectorState:
    """Return shared in-memory mock connector ledger for inspection in dev/tests."""
    return _MOCK_STATE


def _build_live_ai_model(
    cfg: Settings, transport: httpx.AsyncBaseTransport | None
) -> AzureOpenAiModelAdapter | MockAiModelAdapter:
    if cfg.azure_openai_endpoint.strip() and cfg.azure_openai_deployment.strip():
        return AzureOpenAiModelAdapter(
            endpoint=cfg.azure_openai_endpoint,
            deployment=cfg.azure_openai_deployment,
            api_key=cfg.azure_openai_api_key,
            timeout_seconds=cfg.connector_timeout_seconds,
            transport=transport,
        )
    return MockAiModelAdapter()


def build_connector_bundle(
    settings: Settings | None = None,
    *,
    mock_state: MockConnectorState | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
    office_store: SharedOfficeStore | None = None,
) -> ConnectorBundle:
    """Construct the active mock or live ConnectorBundle based on INTEGRATION_MODE."""
    cfg = settings or get_settings()
    if cfg.integration_mode == "live":
        return ConnectorBundle(
            mode="live",
            shared_core=HttpSharedCoreAdapter(
                cfg.shared_core_base_url, timeout_seconds=cfg.connector_timeout_seconds, transport=transport
            ),
            crms=HttpCrmsAdapter(
                cfg.crms_base_url, timeout_seconds=cfg.connector_timeout_seconds, transport=transport
            ),
            fms=HttpFmsAdapter(
                cfg.fms_base_url, timeout_seconds=cfg.connector_timeout_seconds, transport=transport
            ),
            sales_notify=HttpSalesNotificationAdapter(
                cfg.sales_notify_base_url, timeout_seconds=cfg.connector_timeout_seconds, transport=transport
            ),
            event_bus=AzureServiceBusEventAdapter(cfg.service_bus_connection_string),
            ai_model=_build_live_ai_model(cfg, transport),
        )

    state = mock_state or _MOCK_STATE
    return ConnectorBundle(
        mode="mock",
        shared_core=MockSharedCoreAdapter(state, office_store),
        crms=MockCrmsAdapter(state),
        fms=MockFmsAdapter(state),
        sales_notify=MockSalesNotificationAdapter(state),
        event_bus=MockEventBusAdapter(state),
        ai_model=MockAiModelAdapter(),
    )


def _mock_office_store(cfg: Settings) -> SharedOfficeStore | None:
    """Return the PostgreSQL mock offices, or None for a profile without a database."""
    if not cfg.database_url.strip() or cfg.service_name == "ai_assistant":
        return None
    # Imported here because the services package itself imports this registry.
    from app.services.mock_shared_offices import PgMockOfficeStore

    return PgMockOfficeStore()


def get_connectors() -> ConnectorBundle:
    """FastAPI dependency returning active mock or live peer connectors."""
    cfg = get_settings()
    office_store = _mock_office_store(cfg) if cfg.integration_mode == "mock" else None
    return build_connector_bundle(cfg, office_store=office_store)
