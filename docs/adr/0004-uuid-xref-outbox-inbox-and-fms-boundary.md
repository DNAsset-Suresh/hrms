# ADR-0004: UUID XREF References, Transactional Outbox/Inbox, and H8 Expense Boundary

**Date**: 2026-12-25
**Status**: accepted
**Deciders**: BTP HRMS Engineering Owner, Platform Architecture

## Context

HRMS is one of four independent systems (`Sales`, `CRMS`, `HRMS`, `FMS`). Shared entities (users, roles, documents, offices, addresses, notifications) belong to Shared Core/Sales, while employee expenses and branch finance (`H8`) moved to BTP FMS (`FMS-SCR-09`). Direct cross-database foreign keys or synchronous chatty chains across systems would couple deployments and risk exposing salaries or medical records in shared events.

## Decision

We reference all external entities strictly by `UUID` `XREF` columns (zero cross-DB FKs), embed `FMS-SCR-09` for `H8` expenses, commit domain events atomically into `hr_outbox_events` with `_FORBIDDEN_EVENT_KEYS` sanitization (`app/services/outbox.py`), deduplicate incoming partner events in `hr_inbox_events`, and relay/redact failures via `app/worker/runner.py`.

## Alternatives Considered

### Alternative 1: Shared Multi-System Foreign Keys in One Mega-Database
- **Pros**: Database-level referential integrity across all 301 platform tables.
- **Cons**: Couples release cycles of four independent engineering teams and breaks FMS network/data isolation (`8`-year retention).
- **Why not**: Violates `BTPnDNG_Platform.html` "One owner per fact" and "References, not foreign keys" principles.

### Alternative 2: Direct HTTP Calls Inside Request Handlers Without Outbox
- **Pros**: Immediate propagation when all systems are healthy.
- **Cons**: Causes partial failures or lost events when Service Bus or partner endpoints have transient outages.
- **Why not**: Transactional Outbox guarantees at-least-once delivery with zero dual-write inconsistency.

## Consequences

### Positive
- Complete deployment independence for the HRMS team plus guaranteed Flow `#23` non-disclosure of salary, PAN, Aadhaar, UAN, or medical details.
- Failed outbox deliveries redact error text and transition to `FAILED` after `MAX_OUTBOX_RETRIES = 5`.

### Negative
- Eventual consistency delay (worker polling interval) between HRMS commits and downstream partner projections.

### Risks
- Malformed incoming payloads on `hr_inbox_events`; mitigated by strict Pydantic validation and typed `422 ValidationAppError` parsing in `ingest_fms_event()`.
