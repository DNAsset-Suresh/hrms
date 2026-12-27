# ADR-0012: Live Connector Wiring, Service Bus CloudEvents v1, DB-Less AI Proxy, and Blob-Backed PDF Payslips

**Date**: 2026-12-27
**Status**: accepted
**Deciders**: BTP HRMS Engineering Owner, Platform Architecture & Security Review

## Context

`Modules D2` and `D3.2` required moving peer integrations and file artifacts from stubbed placeholders to production-capable Ports & Adapters without breaking offline development (`INTEGRATION_MODE=mock`):
1. Lifecycle (`MOVER`, `LEAVER`) and Payroll (`FINALISED`) services used default singleton connectors rather than request-scoped dependency-injected `ConnectorBundle` instances with non-blocking failure resilience.
2. Async BTP platform integration required Azure Service Bus (`azure-servicebus`) CloudEvents v1.0 publishing (`OutboxRelay`) and an inbound `--job inbound` / `--pump-inbound` Flow #25 worker pump with dead-letter handling.
3. The `ai_assistant` microservice (`SERVICE_NAME=ai_assistant`, `DATABASE_URL=""`) still imported local DB paths for `/ai/history` and lacked a pluggable `AiModelPort` for Azure OpenAI / Azure AI Search.
4. `HrPayslips` stored random unbacked `document_id` UUIDs (`404` on download), and `files.py` hardcoded local `.dev_uploads` I/O without an Azure Blob Storage adapter or `RESTRICTED_PAYROLL` payslip download PDP checks.

## Decision

1. Thread `ConnectorBundle` explicitly via FastAPI `Depends(get_connectors)` into lifecycle transfer/separation and payroll finalisation services, catching transient connector outages after DB commit (`warning` log, outbox events preserved for replay).
2. Add `EventBusPort` (`AzureServiceBusEventAdapter` + CloudEvents 1.0 envelopes with secret/statutory field stripping) and Flow #25 `--job inbound` / `--pump-inbound` dead-lettering for `UserDisabled`, `AccessRequestDecided`, `ConsentGranted`, and `ExpenseApproved`.
3. Separate `ai_assistant` into a true DB-less HTTP proxy forwarding bearer/dev headers to `HRMS_API_BASE_URL` cleanly (`503 DB_DISABLED` when misconfigured) backed by `AiModelPort` (`MockAiModelAdapter` / `AzureOpenAiModelAdapter`) with output redaction.
4. Extract `BlobStoragePort` (`LocalBlobStorage` / `AzureBlobStorageAdapter`) in `app/services/blob_storage.py`, render deterministic formula-safe PDF 1.4 payslips in `app/services/payroll/payslip_pdf.py` during `finalise_payroll_run`, and enforce `RESTRICTED_PAYROLL` owner (`payslip.self`) vs admin (`payroll.view` + MFA + purpose) checks in `files.py`.

## Alternatives Considered

### Alternative 1: WeasyPrint / Headless Chromium PDF Rendering in Container
- **Pros**: Arbitrary HTML/CSS payslip styling.
- **Cons**: Pulls hundreds of megabytes of native Cairo/Pango/Chromium packages into the slim container, expanding CVEs and Trivy failure surface.
- **Why not**: A pure-Python PDF 1.4 generator produces compliant, formula-safe `%PDF-1.4` bytes with zero external binaries and passes Trivy `CRITICAL/HIGH` scans effortlessly.

### Alternative 2: Direct Read-Replica DB Credentials in `ai_assistant`
- **Pros**: No internal HTTP hop for `/ai/history`.
- **Cons**: Violates microservice DB isolation (`ADR-0003`) and widens secret blast radius to an LLM-facing container.
- **Why not**: Proxying strictly over authenticated internal HTTP enforces the central API PDP and keeps `DATABASE_URL=""` intact.

## Consequences

### Positive
- Every external boundary (`SharedCore`, `CRMS`, `FMS`, `SalesNotify`, `ServiceBus`, `AzureOpenAI`, `AzureBlob`) is testable offline with mock adapters and fails closed with typed `503` errors if enabled in `live` mode without configuration.
- Published employee payslips now download end-to-end as real verified PDFs through `/api/v1/files/{id}/download` and `/content`.

### Negative
- Dual HTTP hops (`ai_assistant` -> `hrms-api`) add small intra-cluster latency on AI chat history lookups.

### Risks
- Missing Azure optional SDKs (`azure-servicebus`, `azure-storage-blob`) or secrets at live deploy time; mitigated by lazy imports raising explicit `503 *_UNCONFIGURED` errors and full adapter unit coverage.
