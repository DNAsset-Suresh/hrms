# ADR-0010: Idempotent Scheduled R1 Worker Modes (`--job`) and Flow #25 Inbox Deduplication

**Date**: 2026-12-26
**Status**: accepted
**Deciders**: BTP HRMS Engineering Owner, Reliability & QA Review

## Context

`HR R1` requires automated background execution for nightly attendance exception detection (`MISSING_PUNCH`, `LATE`/`HALF_DAY` at `120` min, `ABSENT`), periodic leave balance accruals (`MONTHLY`/`QUARTERLY`/`YEARLY`), probation (`T_30`/`T_7`/`OVERDUE_ESCALATE`) and overdue onboarding alerts, overdue recertification auto-revocation + export expiry, and `Flow #25` inbound event handling (`UserDisabled`, `AccessRequestDecided`, `ConsentGranted`/`ConsentWithdrawn`). Additionally, `hr_leave_balance_ledger` is protected by an append-only PG19 trigger, and running two `asyncio.run(...)` calls sequentially causes SQLAlchemy `asyncpg` pool errors on closed event loops.

## Decision

We organize worker execution into focused modules (`app/worker/r1_attendance_jobs.py`, `app/worker/r1_jobs.py`, `app/worker/r1_inbound.py`, `app/worker/runner.py`) running within a single `asyncio.run(_run_cli_once(...))` lifecycle per CLI invocation (`--job {outbox,attendance-exceptions,leave-accruals,alerts,housekeeping,all}` and validated `--date`), enforce DB deduplication before appending ledger/exception/inbox rows (`hr_inbox_events.message_id`), and log/return structured `InboundStatus` (`PROCESSED` | `DUPLICATE` | `IGNORED`) on malformed inbound payloads.

## Alternatives Considered

### Alternative 1: Cron-Triggered HTTP Endpoints on the FastAPI API Service
- **Pros**: No extra worker CLI flags.
- **Cons**: Couples long batch jobs to HTTP timeouts, requires cross-company bypass credentials on public HTTP paths, and blurs worker container responsibility.
- **Why not**: Dedicated `worker` profile cleanly isolates batch execution under `apply_rls_context(..., bypass_rls=True)`.

### Alternative 2: External Celery/Redis Task Queue on Day 1
- **Pros**: Distributed worker dashboard.
- **Cons**: Adds Redis/broker infrastructure outside the Azure Container Apps + PostgreSQL 19 baseline.
- **Why not**: Unnecessary operational cost when scheduled ACA jobs + PG outbox/inbox handle R1 scale cleanly.

## Consequences

### Positive
- Re-running any R1 job on the same date or replaying `Flow #25` `message_id` produces `0` duplicate side effects against PG19.
- `--healthcheck` verifies DB readiness cleanly and invalid `--date` fails fast with CLI exit code `2`.

### Negative
- Large-scale multi-tenant batch sweeps run sequentially inside one transaction per job unless sharded by `company_id` in later releases.

### Risks
- Forgetting `await session.flush()` or pre-assigned UUIDs before `enqueue_outbox_event`; mitigated by generating explicit UUID PKs (`uuid4()`) and verifying against live PG19 NOT NULL constraints.
