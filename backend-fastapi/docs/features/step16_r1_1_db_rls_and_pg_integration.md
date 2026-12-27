# Feature Doc, Plan & Verification Checklist — Module `R1.1`: Database Reconciliation, Live PG19 RLS & Spatial Compatibility, Hygiene & PG Integration Suite

> **Skills Applied:** `coding-standards`, `error-handling`, `python-patterns`, `python-testing`, `fastapi-patterns`, `database-standards`, `modern-security-standards`, `sdlc-requirements`, `sdlc-db-migration`, `sdlc-api-and-pdp`, `sdlc-test-and-release`  
> **Traceability:** `HRMS DB 1.3 §4`, `HR-FR-043`, `HR-FR-044`, `HR-FR-056`, `ADR-0007`  
> **Baseline / Release Scope:** Spec `v1.3` — **Stage A, Submodule `R1.1`** (`HR R1 — Foundation` runtime stabilization)

---

## 1. Problems Addressed

1. **PostgreSQL RLS Runtime Blocking & Ordering Defects (`hrms_app` non-superuser, `rolbypassrls=false`):**
   - `app/pdp/dependencies.py` and `app/mcp/guardrails.py` passed `branch_ids=None` whenever `caller.assigned_branch_ids` was empty (e.g., `HR_ADMIN`, `CFO`, `CEO`, `COO`, `OVERALL_ADMIN`). Under `fn_hrms_rls_branch_match()`, a `NULL` `app.current_branch_ids` returns `FALSE`, blocking legitimate queries/inserts on `hr_employee_assignments` and `hr_attendance_exceptions`.
   - Services using **in-service PDP** (`get_employee_profile`, `list_masked_statutory_ids`, `unmask_statutory_id`, `read_employee_document`, `review_attendance_exception`, `read_leave_document`) queried RLS-protected tables **before** calling `apply_rls_context()`, returning `404 NotFoundError` on live PostgreSQL 19.
2. **PostGIS `Geography` vs Local PG19 Native `POINT` Mismatch:**
   - `sql/001_hrms_schema.sql` intentionally falls back to native PostgreSQL `point` when PostGIS is unavailable (Windows local PostgreSQL 19). `HrWorkerLocations.base_location` used `geoalchemy2.Geography`, which injects `ST_GeogFromText(...)` / `ST_AsEWKB(...)` and fails on native `point`.
3. **Alembic Version Drift & Partition Window:**
   - Local PG19 initialized via `psql` had no `alembic_version` row, causing `alembic check` to fail, and `hr_policy_decisions` monthly partitions ended at `2027-03`.
4. **Operational & Dev Seed Hygiene:**
   - `app/core/errors.py` used deprecated `status.HTTP_422_UNPROCESSABLE_ENTITY` (38 warnings).
   - `backend-fastapi/Dockerfile` `HEALTHCHECK` probed HTTP `/health` on `SERVICE_NAME=worker` containers that run no HTTP server.
   - Local PG19 lacked an idempotent `HR R1` dev tenant dataset (`branches`, `departments`, `positions`, `employees`, `hr_role_mappings`, `hr_checklist_templates`, `hr_leave_types`, `hr_leave_policies`).
5. **Live Database Test Coverage Gap:**
   - Zero `pytest` suites exercised live PostgreSQL 19 RLS policies, append-only triggers, partial unique indexes, R1 API endpoints, or worker outbox relay.

---

## 2. Architecture & Design Decisions

### 2.1 Centralized Caller RLS Helper (`app/pdp/rls.py` + `app/db/session.py`)
- Add `resolve_rls_branch_tokens(caller: CallerIdentity) -> list[str]`:
  - Returns `["*"]` when the caller holds any role whose `ROLE_POLICIES` scope is `COMPANY`, `CONSOLIDATED`, `CONFIG_ONLY`, or `TECHNOLOGY` (or `DEPARTMENT_SUBTREE` when `not caller.assigned_branch_ids`).
  - Otherwise returns `[str(branch_id) for branch_id in caller.assigned_branch_ids]` (strict branch-scoped isolation).
- Add `apply_caller_rls_context(session: AsyncSession, caller: CallerIdentity, *, bypass_rls: bool = False) -> None`:
  - Single reusable helper binding `app.bypass_rls`, `app.current_company_id`, and `app.current_branch_ids` cleanly (always setting empty strings when blank so pooled connections never retain stale GUCs).
  - Never sets `bypass_rls=True` during user API/MCP requests; cross-company isolation (`app.current_company_id = caller.company_id`) always stays enforced.
- Call `apply_caller_rls_context` consistently in:
  - `app/pdp/dependencies.py` (`_evaluate_and_enforce`)
  - `app/mcp/guardrails.py` (`_execute_permitted_handler`)
  - All 6 in-service PDP methods before initial candidate row queries (`get_employee_profile`, `list_masked_statutory_ids`, `unmask_statutory_id`, `read_employee_document`, `review_attendance_exception`, `read_leave_document`).

### 2.2 Dual PostGIS / Native `POINT` Support (`app/db/spatial.py` & `districts.py`)
- Define `SpatialPoint` (`sqlalchemy.types.UserDefinedType`) for `HrWorkerLocations.base_location` so ORM metadata reflects `geography(POINT,4326)` without emitting PostGIS-only `ST_AsEWKB` / `ST_GeogFromText` SQL expressions during generic selects/refreshes.
- In `upsert_worker_base_location()`, detect `postgis` extension availability via `is_postgis_available(session)` (`pg_extension`) and execute parameterized SQL:
  - **PostGIS present:** `ST_SetSRID(ST_MakePoint(:lng, :lat), 4326)::geography`
  - **Native `point` fallback:** `point(:lng, :lat)`
- Keep `check_coding_standards.py` compliant (`<= 50` lines/function, `<= 450` lines/file, `0` allowlist entries).

### 2.3 Alembic `0002`, Dev Seed `003` & Hygiene
- Stamp local PG19 at `0001_initial_hrms_schema` and apply `0002_r1_partitions_2027_12.py` creating idempotent monthly partitions `hr_policy_decisions_2027_04` through `hr_policy_decisions_2027_12`.
- Update `scripts/init_local_postgres.ps1` to stamp `alembic_version` cleanly after SQL bootstrap.
- Add idempotent dev dataset `sql/003_dev_seed_r1.sql` (separate from production reference seed `002_seed_reference_data.sql`) for local R1 testing.
- Upgrade `HTTP_422_UNPROCESSABLE_ENTITY` -> `HTTP_422_UNPROCESSABLE_CONTENT` in `app/core/errors.py`.
- Update `backend-fastapi/Dockerfile` `HEALTHCHECK` so `SERVICE_NAME=worker` pings PostgreSQL via `app.db.session.ping_database` instead of HTTP `/health`.

### 2.4 Live PG19 Integration Test Suite (`tests/test_pg19_r1_integration.py`)
- Marked `@pytest.mark.pg_integration`; runs automatically against PostgreSQL when reachable (`DATABASE_URL`), cleaning up its isolated test company/branch/employee rows via unique UUIDs so both local PG19 and CI PostGIS stay repeatable.

---

## 3. Verification Checklist

- [x] `alembic current` reports `0002_r1_partitions_2027_12 (head)` (verified after `init_local_postgres.ps1 -WithDevSeed`).
- [x] Coding standards guardrail passes: `python scripts/check_coding_standards.py` (`0` violations, `0` Python allowlist entries).
- [x] Lint & typecheck pass: `ruff check app tests` and `mypy app scripts` (`122` source files).
- [x] Existing unit/API/MCP tests + live PG19 integration suite pass (`178/178` passed; `check_coding_standards.py` `0` violations; `ruff` `0`; `mypy` `0` across `122` source files).
- [x] Verified in live PG19 (`hrms_app`, non-superuser):
  - [x] Empty RLS GUCs return 0 rows on `hr_employees`.
  - [x] `HR_ADMIN` (`*` branch token) creates/reads employees across branches, unmasks PAN (`MFA` + purpose -> `hr_restricted_access_log`), and reads `RESTRICTED_MEDICAL` leave docs.
  - [x] `BRANCH_MANAGER` (`branch_a`) reviews Branch A attendance exceptions (including post-commit `refresh`) and is denied (`403`/`404`) on Branch B employees/exceptions/medical docs.
  - [x] Append-only trigger blocks `DELETE` on `hr_policy_decisions` (`pg19_reference_seeds_role_privileges_and_immutability_trigger`).
  - [x] `PUT /api/v1/districts/field-officers/{id}/base-location` succeeds on local PG19 native `point`.
  - [x] `python -m app.worker.runner --healthcheck` exits `0` and `relay_pending_outbox_events` relays `PENDING` outbox rows to `PUBLISHED` in PG19.
- [x] `sql/003_dev_seed_r1.sql` applied idempotently to local PG19 `hrms` DB (`2` branches, `3` departments, `5` positions, `5` employees/assignments, `10` role mappings, `2` checklist templates, `3` leave types/policies).
