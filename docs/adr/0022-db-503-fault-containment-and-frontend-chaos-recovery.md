# 0022 — DB 503 Fault Containment, Typed Network Errors & Chaos Recovery Guarantees

- **Status:** accepted
- **Date:** 2026-12-27
- **Deciders:** HRMS Platform Architecture & Security Audit Team
- **Audit Scope:** Audit Module `A6`, Phase `A6.1` (Cross-Stack Chaos Recovery & Fault Injection)

## Context

Controlled fault injection across backend persistence and frontend network/render boundaries identified two resilience gaps:

1. **Database Outage Leakage:** Transient `SQLAlchemy` `OperationalError` faults on `/api/v1/health` or route queries propagated past `register_exception_handlers` as unhandled `500` errors, risking internal driver/host details in server logs or test harnesses instead of a controlled `503` readiness response.
2. **Frontend Network Disconnects & Step-2 Upload `401` Expiry:** Offline/disconnected `fetch` failures inside `sendWithCsrfRetry` threw raw `TypeError` rather than typed `ApiError(0, 'NETWORK_ERROR', ...)`, and `uploadFile` step-2 `PUT` did not trigger `onUnauthenticated()` when a session expired (`401`) mid-upload.

## Decision

1. Register an `OperationalError` handler in `app/core/errors.py:_register_db_exception_handlers` mapping database connectivity/driver failures cleanly to HTTP `503 DATABASE_UNAVAILABLE` with correlation IDs and zero SQL/host disclosure.
2. Wrap `fetch` calls in `frontend/src/services/api.ts:safeFetch` to surface typed `ApiError(0, 'NETWORK_ERROR', ...)` consistently across JSON requests, uploads, and downloads, and invoke `onUnauthenticated()` on step-2 upload `401` responses.

## Consequences

- Database outages fail closed with structured `503 DATABASE_UNAVAILABLE` envelopes and recover cleanly to `200` on restore.
- Browser forms retain user inputs across network/HTML `502` faults, mid-upload `401` expirations trigger controlled re-authentication, and route `ErrorBoundary` instances isolate unexpected UI exceptions cleanly.
- Verified via [`test_audit_a6_1_chaos_recovery.py`](../../backend-fastapi/tests/test_audit_a6_1_chaos_recovery.py) (`304 passed` backend, `0` coding-standards violations, `ruff` clean, `mypy` `152` files clean) and [`a6Phase1ChaosRecoveryAudit.test.tsx`](../../frontend/src/test/a6Phase1ChaosRecoveryAudit.test.tsx) (`31` Vitest files / `77 passed`, `lint`/`typecheck`/`build` clean).
