# ADR-0011: Loop-Bound Async Engine Registry and Single-Payout FMS Reimbursement Ledger

**Date**: 2026-12-27
**Status**: accepted
**Deciders**: BTP HRMS Engineering Owner, Backend & Database Review

## Context

Three structural gaps blocked `HR R1 -> Production Exit` across `Module D1`:
1. Module-level `AsyncEngine` instances bound to a closed `asyncio` event loop caused `RuntimeError: Event loop is closed` across sequential CLI worker invocations and sequential `pytest` asyncio loops.
2. `FMS ExpenseApproved` reimbursements ingested into `hr_inbox_events` (`Flow #25`) lacked a durable per-payroll consumption join table, risking double payout across overlapping payroll runs or loss of audit trail for `H11` reporting.
3. Frontend Payroll (`Periods`, `Runs`, `Salary Components`, `Salary Structures`, `Salaries`, `Statutory Rules`, `My Payslips`) and Separation pages lacked persisted `GET` read endpoints and mount-time query hydration.

## Decision

1. Bind `get_engine()` and `get_session_maker()` in `app/db/session.py` to the active `asyncio.get_running_loop()` identity (`id(loop)` via `weakref`/loop registry), gracefully disposing stale engines tied to dead event loops while honoring DB-less `ai_assistant` mode (`DATABASE_URL=""`).
2. Add Alembic migration `0004_r1_inbox_consumptions` defining `hr_inbox_event_consumptions` (`UNIQUE (inbox_event_id, payroll_result_id)` + `company_id` RLS) so payroll calculation claims each approved FMS reimbursement atomically once while retaining `hr_inbox_events` for reporting.
3. Expose the 7 persisted `GET` read endpoints across Payroll & Separations with strict central 6-step PDP + ABAC scoping and hydrate all corresponding React 19 UI panels cleanly via TanStack Query.

## Alternatives Considered

### Alternative 1: `NullPool` Everywhere With Fresh Engines Per Request
- **Pros**: No cross-loop pool affinity issues.
- **Cons**: Eliminates async connection pooling in production FastAPI handlers and increases PostgreSQL handshake latency under load.
- **Why not**: Loop-keyed engine reuse preserves production `AsyncEngine` connection pooling within a running server loop while isolating sequential test/CLI loops cleanly.

### Alternative 2: Soft-Delete or Mutate `hr_inbox_events.status` on Payroll Payout
- **Pros**: No extra ledger table required.
- **Cons**: Obscures immutable inbox audit lineage and fails when concurrent payroll runs contend on the same expense event.
- **Why not**: `hr_inbox_event_consumptions` provides relational uniqueness + payroll result traceability without mutating inbound event history.

## Consequences

### Positive
- Sequential PG19 async tests, MCP guardrails, and worker jobs run reliably across fresh event loops without pool teardown leaks.
- Every approved FMS reimbursement is paid out at most once (`UNIQUE` DB guard) while remaining queryable in `H11` reporting projections.

### Negative
- Tests/workers creating thousands of disposable event loops would retain weak loop entries unless cleaned up; mitigated via weak-keyed loop tracking and engine disposal.

### Risks
- Forgetting `0004_r1_inbox_consumptions` in fresh DB bootstrap; mitigated by running `alembic upgrade head` in `init_local_postgres.ps1`, Docker `hrms-migrate`, and GitHub Actions CI.
