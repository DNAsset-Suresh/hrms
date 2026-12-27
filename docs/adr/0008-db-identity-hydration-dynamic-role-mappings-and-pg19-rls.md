# ADR-0008: PostgreSQL Identity Hydration, Dynamic `hr_role_mappings`, and Forced RLS Scoping

**Date**: 2026-12-26
**Status**: accepted
**Deciders**: BTP HRMS Engineering Owner, Security & Architecture Review

## Context

Stateless JWT or development header claims cannot reliably track real-time employment status (`SEPARATED`), current branch/department/team assignments, or approved designation-to-role overrides (`hr_role_mappings`, `HR-FR-045`). In addition, PostgreSQL tables owned by the migrating role bypass row-level security unless `FORCE ROW LEVEL SECURITY` is enabled, and collection-listing endpoints (`GET /attendance/*`, `GET /leave/*`) failed for `BRANCH_MANAGER`/`DEPARTMENT_HEAD`/`TEAM_LEAD` callers when `require_any_pdp` left resource scope attributes `None`.

## Decision

We hydrate `CallerIdentity` from PostgreSQL on every authenticated request (`app/core/identity_hydration.py`) and expose `GET /api/v1/auth/me` plus gated local `dev-session` cookies (`app/api/v1/auth.py`). We layer approved `hr_role_mappings` into `evaluate_policy` (`app/pdp/engine.py`), enforce `FORCE ROW LEVEL SECURITY` on new tenant-scoped tables, and pass `scope_from_caller=True` explicitly on collection/action dependencies while keeping single-entity checks strict (`scope_from_caller=False`).

## Alternatives Considered

### Alternative 1: Trust JWT/Header Claims Alone for ABAC Scopes
- **Pros**: One fewer database query per request.
- **Cons**: Separated leavers retain access until token expiry; branch transfers do not take effect immediately on effective date.
- **Why not**: Violates `HR-FR-021`, `HRMS FSD §4.2`, and `R1` security requirements.

### Alternative 2: Bypass Dependency-Level ABAC Checks on Collection Endpoints
- **Pros**: Simpler FastAPI dependency signatures.
- **Cons**: Weakens defense-in-depth before service SQL filters execute and leaves inconsistent PDP audit trails in `hr_policy_decisions`.
- **Why not**: Uniform 6-step PDP logging across REST and MCP is non-negotiable.

## Consequences

### Positive
- Inactive/separated employees fail closed (`403 INACTIVE_ACCOUNT`) across PDP-guarded and inbox routes immediately.
- Branch Managers, Department Heads, and Team Leads pass collection PDP gates while service SQL filters and PG19 RLS isolate rows strictly to assigned scopes.

### Negative
- Every authenticated API call executes an extra lightweight hydration lookup (`~1–2 ms` locally).

### Risks
- Misusing `scope_from_caller=True` on single-record read/write endpoints that skip service-level ABAC checks; mitigated by service-layer `enforce_employee_access` / `load_*_in_company` checks and `test_pg19_r1_3_fsd_4_4_20_cell_matrix_rest_and_mcp` + `test_r1_6_r1_12_role_data_protection_matrix`.
