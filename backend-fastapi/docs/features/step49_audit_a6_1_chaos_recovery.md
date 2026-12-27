# Step 49 — Audit Module A6, Phase A6.1: Cross-Stack Chaos Recovery, Fault Injection & UI Recovery Suite

**Scope:** Enterprise API, Authorization & Resilience Audit — Phase `A6.1` (Database `OperationalError`/`TimeoutError` `503` Envelope Containment & Recovery, Network Disconnect `NETWORK_ERROR` Typed `ApiError` Wrapping, HTML `502` / Gateway Fault Preservation of Form State, Mid-Workflow `401` Upload Step-2 Recovery, and Route `ErrorBoundary` Crash Isolation).

## TDD Verification Checklist

- [x] **Backend DB Outage & Timeout Containment (`app/core/errors.py`):**
  - `_register_db_exception_handlers` maps `OperationalError` and `TimeoutError` (`SQLAlchemyError`) to typed `503 DATABASE_UNAVAILABLE` JSON envelopes (`correlation_id`, zero SQL/driver leaks), with `/api/v1/health` recovering cleanly to `200` when PG restores.
- [x] **Frontend Network Failure & Upload `401` Fault Containment (`frontend/src/services/api.ts`):**
  - `sendWithCsrfRetry` catches network `fetch` failures (`TypeError` / `DOMException`) and throws typed `ApiError(0, 'NETWORK_ERROR', ...)`.
  - `uploadFile` step-2 `PUT` invokes `onUnauthenticated()` on `401` and parses structured `ApiError` envelopes or controlled fallback errors.
- [x] **Frontend Chaos & Recovery End-to-End Suite (`a6Phase1ChaosRecoveryAudit.test.tsx`):**
  - Simulates HTML `502` + network offline drops preserving user form inputs -> retry recovery without duplicates, `401` upload expiration recovery, and `ErrorBoundary` crash containment + `Try again` recovery.
- [x] **Full Verification Gates:**
  - Backend: `check_coding_standards.py` (`0` violations), `ruff check .` (clean), `mypy app scripts` (`152` source files clean), `uv run pytest -v` (`304 passed in 100.96s`).
  - Frontend: `npm run lint` (`0` new violations), `npm run typecheck`, `npm run build`, `npm test` (`31` files / `77 passed in 40.73s`).
