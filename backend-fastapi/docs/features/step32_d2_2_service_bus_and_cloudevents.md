# Feature Doc, Plan & Verification Checklist — Module `D2`, Phase `D2.2`: Azure Service Bus, CloudEvents 1.0 & Flow #25 Inbound Pump

> **Skills Applied:** `coding-standards`, `error-handling`, `api-design`, `database-standards`, `modern-security-standards`, `event-driven-standards`, `compliance-standards`  
> **Traceability:** Integration Flows `#19–#25`, `EVENT_DRIVEN_STANDARDS §2.1 & §3`, Stage D — Module `D2`, Phase `D2.2`

---

## 1. Purpose & Design

- **CloudEvents 1.0 Contracts (`app/connectors/service_bus.py`, `mock.py`):**
  - Wrap outbound `hrms.*` topic events in spec-compliant CloudEvents 1.0 envelopes (`specversion: "1.0"`, `id`, `source`, `type`, `time`, `subject`, `datacontenttype`, sanitized `data`, and `metadata` with `correlationId`, `traceId`, `version`).
  - Maintain backward-compatible `MockConnectorState.published_events` fields alongside `"cloudevent"` so existing worker assertions remain intact.
- **Live Azure Service Bus Adapter (`app/connectors/service_bus.py`, `registry.py`, `http_live.py`):**
  - Replace the non-sending `LiveEventBusStubAdapter` stub with `AzureServiceBusEventAdapter` supporting both `publish_event` (topic sender) and `receive_inbound_messages` (subscription receiver with `complete_message` / `dead_letter_message`).
  - Fail closed cleanly with `UpstreamUnavailableError` when `SERVICE_BUS_CONNECTION_STRING` is blank or optional `azure-servicebus` SDK (`[project.optional-dependencies] azure`) is absent without a mock client factory.
- **Worker Flow #25 Inbound Pump (`app/worker/runner.py`):**
  - Add `pump_inbound_bus_events` to parse CloudEvents 1.0 and domain JSON inbound messages, dispatch idempotently via `process_inbound_event` (`hr_inbox_events`), ack processed/duplicate messages, and dead-letter malformed poison payloads with redacted DLQ reasons (`@nist si-11`).
  - Expose `--job inbound` and `--pump-inbound` loop flags in `worker/runner.py`.

## 2. Verification Checklist

- [x] TDD RED `tests/test_d2_2_service_bus_and_cloudevents.py` failed (`ModuleNotFoundError: No module named 'app.connectors.service_bus'`) before implementation.
- [x] CloudEvents 1.0 envelopes include all mandatory attributes (`specversion`, `id`, `source`, `type`, `time`, `datacontenttype`, `data`, `metadata`) and strip restricted/PII keys (`net_pay`, `pan`, `salary`).
- [x] `AzureServiceBusEventAdapter` publishes, receives, completes, and dead-letters cleanly and fails closed (`UpstreamUnavailableError`) on missing config or SDK.
- [x] Worker Flow #25 inbound pump handles PG19 `UserDisabled`, deduplication, and DLQ isolation cleanly; `check_coding_standards.py` (`0` violations), `ruff` (`All checks passed!`), `mypy` (`146` source files, `0` issues), and `uv run pytest -v` (`243 passed in 39.04s`) pass cleanly.
