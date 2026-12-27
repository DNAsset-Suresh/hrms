# ADR-0014: Server-Side Session Digest Revocation and Edge Request Body Size Limits

**Date**: 2026-12-27
**Status**: accepted
**Deciders**: BTP HRMS Engineering Owner, API Security & Resilience Audit (`Phase A1.2`)

## Context

The `Phase A1.2` enterprise auth and edge resilience audit uncovered three gaps:
1. Replaying a captured `hrms_dev_session` cookie after calling `POST /api/v1/auth/logout` succeeded for the remainder of its 12-hour TTL because logout only deleted the browser cookie.
2. Non-dict JSON (`[1, 2]`), bad UUIDs, or invalid `roles` claim types in `X-Dev-Identity` raised unhandled `ValueError`/`TypeError` (`500 INTERNAL_ERROR`) instead of `401 UNAUTHORIZED`.
3. JSON mutation endpoints had no request body size ceiling prior to Pydantic deserialization, allowing multi-megabyte JSON DoS payloads (while `/api/v1/files/{file_id}/content` intentionally requires up to `10 MiB` binary uploads).

## Decision

1. Record the SHA-256 hex digest of logged-out session cookies in a thread-safe TTL-pruned revocation registry (`revoke_session_token` / `is_session_token_revoked` in `app/core/security_guards.py`) invoked on `POST /api/v1/auth/logout` and checked before cookie/CSRF verification (`401` on replay).
2. Normalize all malformed auth claim type/UUID exceptions (`dict` check, `roles`/`amr` type guards, `ValueError`/`TypeError` catches) to `401 UNAUTHORIZED` (`never 500`).
3. Enforce configurable `max_request_body_bytes` (`1 MiB` default) inside HTTP middleware for non-binary mutating `/api/` routes, returning structured `413 PAYLOAD_TOO_LARGE` (`correlation_id` preserved) while exempting `PUT /api/v1/files/*/content`.

## Alternatives Considered

### Alternative 1: Database Session Table Lookup on Every Request
- **Pros**: Shared revocation across horizontally scaled replicas.
- **Cons**: Requires schema migration + DB write/read overhead on every cookie request when production traffic primarily uses short-lived Entra RS256 Bearer tokens (`JWKS`) and `ai_assistant` is DB-less (`DATABASE_URL=""`).
- **Why not**: In-memory SHA-256 digest revocation keeps DB-less isolation intact and adds zero DB latency; multi-replica Entra session revocation remains governed by Entra CAE / token `exp`.

### Alternative 2: Rely Solely on ASGI/Reverse-Proxy Body Caps
- **Pros**: Zero middleware code in FastAPI.
- **Cons**: Local/CI ASGI servers (`TestClient`, `uvicorn`) and varied proxy configs expose inconsistent limits, and binary `/files/*/content` (`10 MiB`) needs a different ceiling than JSON APIs (`1 MiB`).
- **Why not**: Endpoint-aware middleware enforces a deterministic `1 MiB` JSON cap and `10 MiB` file upload cap identically in tests, CI, and production.

## Consequences

### Positive
- Logged-out cookie replay, malformed auth claims, and multi-megabyte JSON DoS payloads all fail cleanly with `401` / `413` JSON envelopes containing `correlation_id`.

### Negative
- In-process revocation registry resets on process restart (acceptable since dev cookies are ephemeral local tokens and production uses Entra ID JWTs).

### Risks
- Clients uploading JSON batches > `1 MiB` must override `MAX_REQUEST_BODY_BYTES` or stream via `/api/v1/files/*`.
