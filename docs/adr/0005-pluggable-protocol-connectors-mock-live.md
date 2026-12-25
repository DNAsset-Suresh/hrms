# ADR-0005: Pluggable `Protocol` Connectors With `INTEGRATION_MODE=mock|live`

**Date**: 2026-12-25
**Status**: accepted
**Deciders**: BTP HRMS Engineering Owner, Dev-Team Review

## Context

The Sales, Shared Platform Core, CRMS, and FMS backends are developed by separate partner teams and have no live staging endpoints available during HRMS development. Hardcoding inline stubs or unabstracted `httpx` URLs inside HRMS services would block local testing today or force widespread rewrites when live APIs arrive.

## Decision

We isolate all cross-system calls (`SharedCorePort`, `CrmsPort`, `FmsPort`, `SalesNotificationPort`, `EventBusPort`) behind structural `typing.Protocol` interfaces in `app/connectors/protocols.py`, switched centrally via `Settings.integration_mode` (`mock` | `live`) in `app/connectors/registry.py`.

## Alternatives Considered

### Alternative 1: Wait for Partner Teams' Live Staging Environments
- **Pros**: Tests against real partner services from day one.
- **Cons**: Blocks all HRMS end-to-end work indefinitely on external schedules.
- **Why not**: Violates autonomous delivery for the HRMS team.

### Alternative 2: Hardcoded Inline Mock Conditionals Inside Domain Services
- **Pros**: Fewer abstraction files initially.
- **Cons**: Pollutes business logic with `if mock` branches that must be manually ripped out later.
- **Why not**: Makes refactoring error-prone and breaks clean separation of concerns.

## Consequences

### Positive
- HRMS runs 100% standalone locally in `INTEGRATION_MODE=mock` with inspectable `MockConnectorState`.
- Live HTTP adapters fail closed (`503 UpstreamUnavailableError`) with `X-Correlation-ID` and `Idempotency-Key` headers tested against `httpx.MockTransport`.

### Negative
- Requires keeping mock adapter payloads aligned with versioned OpenAPI/event contracts agreed with peer teams.

### Risks
- Service mutation paths (lifecycle exit, payroll finalisation) not yet wired directly to `ConnectorBundle`; scheduled in Phase 3 (`Module P1`) alongside adapter-parity tests.
