# ADR-0013: Production Auth Hardening, Cookie CSRF Parity, Frontend Query Tuning, and CI Alignment

**Date**: 2026-12-27
**Status**: accepted
**Deciders**: BTP HRMS Engineering Owner, Security, Frontend & DevOps Review

## Context

`Modules D3.1`, `D3.3`, and `D4.1` addressed production security, frontend performance, and CI pipeline parity gaps before final release sign-off:
1. Entra ID JWT validation used an unbounded `@lru_cache` `PyJWKClient` without cooldown-guarded rotation retry, `create_app()` lacked fail-closed startup secret checks outside `development`/`test`, cookie-authenticated mutating routes did not validate `X-CSRF-Token`, and HSTS/nosniff/frame-denial headers were incomplete.
2. Frontend `QueryClient` settings differed between `main.tsx` and `testUtils.tsx`, `useAction()` allocated un-memoized closures, `useQueries` observers on `Dashboard`/`Approvals` fired redundant hooks, `Layout.tsx` assumed `approvals.data?.items` was always defined (`approvals.data?.items.length`), and Vite lacked vendor chunk splitting.
3. GitHub Actions CI (`ci.yml`) did not apply forward Alembic migrations (`0002`–`0004`) or run `npm test` (Vitest), and the backend `Dockerfile` omitted `alembic.ini`, `alembic/`, and `sql/`.

## Decision

1. Implement thread-safe TTL-cached JWKS resolution (`_JWKS_LOCK` + cooldown-limited refresh retry on `PyJWKClientError` + `clear_jwks_cache()`), strict `RS256` (`require: ["exp", "iss", "aud"]`), `validate_production_security()` fail-closed startup guard, HMAC `scope="csrf"` cookie validation (`403 CSRF_INVALID`), and security response headers (`nosniff`, `DENY`, `no-referrer`, `same-origin`, `no-store`, `HSTS` outside dev/test) in `app/core/auth.py` and `app/core/security_guards.py`.
2. Unify TanStack `QueryClient` configuration in `frontend/src/lib/queryClient.ts` (`staleTime: 30_000`, `gcTime: 300_000`, smart non-`4xx` single retry), add `enabled` flags in `Approvals.tsx` and `useDashboardData.ts`, fix the defensive `Array.isArray(approvals.data?.items)` check in `Layout.tsx`, add `react-vendor` / `query-vendor` `manualChunks` in `vite.config.ts`, and verify routes end-to-end with `axe-core`.
3. Package `alembic.ini`, `alembic/`, and `sql/` in `backend-fastapi/Dockerfile`, add `hrms-migrate` (`service_completed_successfully`) in `docker-compose.yml`, and enforce both `alembic upgrade head` and `npm test` in `.github/workflows/ci.yml`.

## Alternatives Considered

### Alternative 1: Keep Short-Lived `@lru_cache` JWKS Without Rotation Retry
- **Pros**: Fewer lines in `auth.py`.
- **Cons**: Rotating Entra signing keys breaks token verification for cached processes until restart or TTL expiry.
- **Why not**: Cooldown-protected cache eviction on unknown `kid` gives zero-downtime key rollover while preventing JWKS flood DoS.

### Alternative 2: Require `alembic check` in CI Against Raw Baseline SQL
- **Pros**: Automated schema drift check.
- **Cons**: Baseline SQL `001_hrms_schema.sql` contains partitioned child tables, native partial indexes, and PG19 `POINT` fallback columns that `alembic check` flags as false-positive diffs even on a clean synced DB.
- **Why not**: Stamping `0001_initial_hrms_schema`, running `alembic upgrade head`, and asserting `alembic current` reliably validates every forward Alembic revision in CI.

## Consequences

### Positive
- Production misconfigurations (`HRMS_FIELD_ENCRYPTION_KEY`, partial OIDC config, non-HTTPS JWKS URIs) fail closed on `create_app()`.
- Full route-shell transitions (`/ -> /employees -> /performance -> /approvals -> /analytics`) pass MSW + `axe-core` + cache reuse checks, and CI runs both full Vitest and full Alembic forward migrations.

### Negative
- Existing local cookie workflows must supply `X-CSRF-Token` from `/auth/me` or `/auth/dev-session` (handled transparently by `frontend/src/services/api.ts`).

### Risks
- Future `v1.4` schema changes (`Phase D4.3`) must keep SQLAlchemy models and Alembic migrations synchronized; tracked via dedicated `D4.2` cleanup and `v1.4` planning gates.
