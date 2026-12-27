# BTP HRMS Project Context

> **Active Specification Baseline:** **v1.3** (`HR R1–R3` on FastAPI + PostgreSQL 19 + React 19), derived from [HRMS_SPECS/](../HRMS_SPECS/) (`BTP_HRMS_Software_Requirements_v1.3.docx`, `BTP_HRMS_Functional_Specification_v1.3.docx`, `BTP_HRMS_Database_Specification_v1.3.docx`) and [BTPnDNG_Platform.html](../Artifacts/BTPnDNG_Platform.html).  
> **Active Branch:** `development`, with one feature branch per requirement ([ADR-0031](adr/0031-three-tier-branching.md)) · **Last Updated:** `2026-12-28`  
> **Current Stage:** Stages A to D and the audit stage are complete. Work now goes **one functional requirement at a time**: `HR-FR-001` to `004` are built and tested locally, and the next one starts when the owner sends it. The `v1.4` deltas stay deferred (only the role mapping change is taken, see [ADR-0027](adr/0027-designations-kept-separate-from-access-roles.md)).

---

## 1. Repository Topology

| Directory / File | Role & Current State |
| --- | --- |
| [README.md](../README.md) | Root workspace architecture, local PG19/FastAPI/React quick start, Compose topology, and CI gates. |
| [backend-fastapi/](../backend-fastapi/) | **Primary target backend** (Python 3.12+/3.15 + FastAPI + Async SQLAlchemy 2.0 + Alembic + PostgreSQL 19 + FastMCP + Worker). **Complete through `D4.2`.** |
| [frontend/](../frontend/) | **React 19 + TypeScript + Vite 8 web app** (`HR-SCR-01`–`16`). Full `F1`–`F6` + `D1.3` + `D3.3` + `HR-FR-001` cutover complete (`37` Vitest files / `91` tests passing, bilingual `en`/`ta`, `axe-core` verified, `react-vendor` + `query-vendor` chunked). |
| *(Legacy `backend/`)* | **Retired in `Phase D4.2`** (`backend/` removed from tree; archived in commit `eda30ff`). |
| [docs/audit/ENTERPRISE_API_SECURITY_RESILIENCE_AUDIT_REPORT.md](audit/ENTERPRISE_API_SECURITY_RESILIENCE_AUDIT_REPORT.md) | Complete 16-section Enterprise API, Authorization & Resilience Audit Deliverable (**Verdict: Pass**). |
| [docs/adr/](adr/README.md) | Architecture Decision Records (`ADR-0001` through `ADR-0031`). |
| [.github/workflows/ci.yml](../.github/workflows/ci.yml) | PostGIS + `alembic stamp`/`upgrade head` + backend standards/ruff/mypy/pytest/worker smoke + frontend lint/typecheck/build/`npm test` + Docker build & Trivy `CRITICAL/HIGH` scan + DB-less `ai_assistant` smoke. |
| [docker-compose.yml](../docker-compose.yml) | PostGIS + `hrms-migrate` init service + `hrms-api` + isolated DB-less `hrms-ai` + `hrms-worker`. |
| [backend-fastapi/docs/features/](../backend-fastapi/docs/features/) | Per-submodule design docs & verification checklists (`step1` through `step50` + [audit_implementation_plan.md](../backend-fastapi/docs/features/audit_implementation_plan.md)). |
| [docs/features/HR-FR-001/](features/HR-FR-001/00-repository-analysis.md) | **`HR-FR-001` (Organisation Structure: Companies, Head Office & Branches)** 12-phase traceable SDLC deliverables (`Phase 0` completed). |
| [.agents/skills/](../.agents/skills/README.md) | Workspace coding, SDLC, and [api-resilience-audit](../.agents/skills/api-resilience-audit/SKILL.md) skills. |
| [HRMS_SPECS/](../HRMS_SPECS/) & [Artifacts/](../Artifacts/) | Canonical BTP specifications, test plan, release checklist, and platform diagrams. |

---

## 2. Verified Live Architecture & Measurements

- **Database (`PostgreSQL 19`, `localhost:5432/hrms`, non-superuser `hrms_app`):**
  - Alembic head: **`0008_position_seats`** (verified on throwaway databases on 2026-12-28; **not yet applied to the local `hrms` database**, run the init script). `0007_role_mapping_status` was applied locally on 2026-12-27. Previously verified: `0006_mock_shared_offices` (`0001_initial_hrms_schema` -> `0002_r1_partitions_2027_12` -> `0003_r1_user_notifications` -> `0004_r1_inbox_consumptions` -> `0005_hr_fr_001_constraints` -> `0006_mock_shared_offices`; `ck_hr_companies_status`, `ck_hr_branches_status`, `ck_hr_branches_dates` validated, `ck_hr_branches_pattern` `NOT VALID` for legacy `'LEAN'` rows, `ix_hr_companies_status` & `ix_hr_branches_company_status` created; `97` public base tables).
  - Security controls: `FORCE ROW LEVEL SECURITY` / company+branch RLS policies (`fn_hrms_rls_company_match`, `fn_hrms_rls_branch_match`), append-only immutability triggers (`hr_leave_balance_ledger`, `hr_restricted_access_log`, `hr_ai_interactions`, `hr_policy_decisions`), `hr_inbox_event_consumptions` single-payout unique guard, AES-256-GCM field encryption (`HRMS_FIELD_ENCRYPTION_KEY`) + SHA-256 `value_hash`, and local Windows PG19 native `POINT` fallback alongside CI/Docker PostGIS ([ADR-0007](adr/0007-pg19-point-fallback-with-postgis-ci-and-compose.md)).
- **FastAPI REST API, Security & Microservice Profiles:**
  - Switchable via `SERVICE_NAME` (`all`, `api`, `worker`, `ai_assistant`, or any of the 10 HRMS domain services in [service_registry.py](../backend-fastapi/app/services/service_registry.py)).
  - Production auth & edge hardening ([ADR-0013](adr/0013-auth-jwks-rotation-csrf-hardening-and-ci-alignment.md)): thread-safe TTL-cached Entra RS256 JWKS verification with key-rotation retry (`clear_jwks_cache`), `validate_production_security()` fail-closed startup guard, HMAC `scope="csrf"` cookie middleware (`403 CSRF_INVALID`), and security response headers (`nosniff`, `DENY`, `no-referrer`, `same-origin`, `no-store`, `HSTS`).
  - Central 6-step default-deny PDP ([app/pdp/engine.py](../backend-fastapi/app/pdp/engine.py)) + immutable `hr_policy_decisions` audit log.
  - Pluggable Ports & Adapters (`INTEGRATION_MODE=mock|live`): `ConnectorBundle` DI (`SharedCore`, `CRMS`, `FMS`, `SalesNotify`), `AzureServiceBusEventAdapter` (CloudEvents 1.0), `AiModelPort` (`Mock` / `AzureOpenAI`), and `BlobStoragePort` (`LocalBlobStorage` / `AzureBlobStorageAdapter`) with formula-safe PDF 1.4 payslips ([ADR-0012](adr/0012-live-service-bus-cloudevents-dbless-ai-proxy-and-blob-payslips.md)).
- **FastMCP Server (`/mcp` & stdio):**
  - `34` PDP-enforced MCP tools registered via [app/mcp/tools.py](../backend-fastapi/app/mcp/tools.py) with `channel="AI"` guardrails ([app/mcp/guardrails.py](../backend-fastapi/app/mcp/guardrails.py)) and DB-less HTTP proxy mode on `SERVICE_NAME=ai_assistant`.
- **Background Worker ([app/worker/runner.py](../backend-fastapi/app/worker/runner.py)):**
  - Loop-bound `AsyncEngine` execution supporting `--healthcheck`, `--once`, `--job {outbox,inbound,attendance-exceptions,leave-accruals,alerts,housekeeping,seat-status,all}`, and `--pump-inbound` for Flow #25 CloudEvents with dead-lettering.

---

## 3. Module Completion Roadmap

| Stage / Module | Scope | Status |
| --- | --- | --- |
| **Stage A (`R1.1`–`R1.2`)** | PG19 RLS/Point fixes, Alembic stamp & partitions, dev seed, DB identity hydration, `/api/v1/files/*` bridge | **Done & Verified** ([step16](../backend-fastapi/docs/features/step16_r1_1_db_rls_and_pg_integration.md)–[step17](../backend-fastapi/docs/features/step17_r1_2_auth_hydration_and_files.md)) |
| **Stage B (`R1.3`–`R1.6`)** | `H1`–`H12` endpoints, dynamic `hr_role_mappings`, `H11` CSV exports, R1 worker jobs, notifications & 34 MCP parity tools | **Done & Verified** ([step18](../backend-fastapi/docs/features/step18_r1_3_h1_h10_h12_governance.md)–[step21](../backend-fastapi/docs/features/step21_r1_6_notifications_mcp_and_exit_gate.md)) |
| **Stage C (`F1`–`F6`)** | Full React 19 UI cutover to FastAPI (`/api/v1/*`), REST notification polling, file decomposition (`<=400`L / `0` `any`), bilingual `en`/`ta`, Vitest + RTL + `axe-core` suite | **Done & Verified** ([step22](../backend-fastapi/docs/features/step22_frontend_f1_auth_shell_and_tests.md)–[step27](../backend-fastapi/docs/features/step27_frontend_f6_performance_reporting_ai_and_exit.md)) |
| **Stage D — `D1` (`D1.1`–`D1.3`)** | Loop-bound `get_session_maker()`, `0004_r1_inbox_consumptions` single-payout FMS ledger, 7 Payroll & Separation `GET` endpoints + UI hydration | **Done & Verified** ([step28](../backend-fastapi/docs/features/step28_d1_1_async_loop_stability.md)–[step30](../backend-fastapi/docs/features/step30_d1_3_payroll_lifecycle_reads_and_hydration.md)) |
| **Stage D — `D2` (`D2.1`–`D2.3`)** | `ConnectorBundle` DI wiring, `AzureServiceBusEventAdapter` CloudEvents + Flow #25 pump, true DB-less `ai_assistant` HTTP proxy + `AiModelPort` | **Done & Verified** ([step31](../backend-fastapi/docs/features/step31_d2_1_connector_bundle_wiring.md)–[step33](../backend-fastapi/docs/features/step33_d2_3_dbless_ai_proxy_and_model_port.md)) |
| **Stage D — `D3` (`D3.1`–`D3.3`)** | JWKS rotation + startup security guard + CSRF middleware, `BlobStoragePort` + formula-safe PDF payslips, `createAppQueryClient` + Vite chunking + route E2E | **Done & Verified** ([step34](../backend-fastapi/docs/features/step34_d3_1_auth_jwks_csrf_hardening.md)–[step36](../backend-fastapi/docs/features/step36_d3_3_frontend_query_and_router_e2e.md)) |
| **Stage D — `D4.1` & `D4.2`** | Container Alembic packaging (`Dockerfile`, `hrms-migrate`), CI Alembic + `npm test`, and legacy `backend/` Express/MongoDB decommission + `README.md` | **Done & Verified** ([step37](../backend-fastapi/docs/features/step37_d4_1_ci_alembic_and_vitest_alignment.md), [step38](../backend-fastapi/docs/features/step38_d4_2_legacy_express_decommission.md)) |
| **Stage D — `D4.3`** | Spec `v1.4` delta planning & release sign-off (`HRMS_SPECS/*v1.4.docx`) | **Deferred Post-Audit** |
| **Audit Stage (`A1.1`–`A6.2`)** | Full 16-section Enterprise API, RBAC/ABAC (`23` roles), Tenant/File/Time/Payroll/Perf/Reporting/AI/MCP/Worker & Chaos Recovery Audit (**Verdict: Pass**) — [ENTERPRISE_API_SECURITY_RESILIENCE_AUDIT_REPORT.md](audit/ENTERPRISE_API_SECURITY_RESILIENCE_AUDIT_REPORT.md) | **Done & Verified (`Pass`)** ([step39](../backend-fastapi/docs/features/step39_audit_a1_1_endpoint_inventory.md)–[step50](../backend-fastapi/docs/features/step50_audit_a6_2_final_audit_report.md), `ADR-0014`–`ADR-0022`) |
| **Feature SDLC (`HR-FR-001`)** | **Companies, Head Office & Branches (`Module H1`, `HR R1`, `SRS 1.3 §4.1`)** — 12-phase traceable SDLC (`00-repository-analysis.md` through `10-final-delivery-report.md` + `ADR-0023` + Alembic `0005` + `SharedCorePort` office validation + Flow `#25` `OfficeDeactivated`) | **`Phases 0–11 Complete Locally`** (Alembic `0005` applied & verified in PG19; `309` backend / `78` frontend tests passed; criterion 4, live 4-system check, is an **open gap** `BLOCKED`: [GAP-001](features/HR-FR-001/11-open-gaps.md)). Mock mode checks offices against `mock_shared_offices` rows ([ADR-0025](adr/0025-database-backed-mock-shared-offices.md)). `OVERALL_ADMIN` sets up branches for every company ([ADR-0024](adr/0024-overall-admin-company-branch-setup-across-companies.md)) ([10-final-delivery-report.md](features/HR-FR-001/10-final-delivery-report.md)) |
| **Feature (`HR-FR-002`)** | **Departments, sub-departments and teams under a Head Office or branch** (`HR-FSD-002`, `HR-SCR-01`; [ADR-0026](adr/0026-department-management-access-and-closing.md)): create, rename, move, close; unit checks on every assignment and position; new permission `org.department.manage` | **Built and tested locally** ([01-requirement-and-tests.md](features/HR-FR-002/01-requirement-and-tests.md)). Recorded gaps: future-dated moves and move history; a requisition or sent offer cannot be withdrawn. |
| **Feature (`HR-FR-003`)** | **Job titles kept separate from access roles** ([ADR-0027](adr/0027-designations-kept-separate-from-access-roles.md)): rename and retire titles (`org.designation.manage`); role mappings chosen, approved by a second person, never adding a role or data class | **Built and tested locally** ([01-requirement-and-tests.md](features/HR-FR-003/01-requirement-and-tests.md)). Recorded gaps: assigning roles to people; alert recipients by title code; policy tester cannot pick a title. |
| **Feature (`HR-FR-004`)** | **Positions as budgeted seats** ([ADR-0028](adr/0028-one-position-is-one-budgeted-seat.md), [0029](adr/0029-system-derived-position-status.md), [0030](adr/0030-seat-rules-in-one-service-and-the-database.md)): all links on create, system-set vacant and filled, freeze and unfreeze, one holder per seat on every route, new permission `org.position.manage`, daily status refresh in the worker | **Built and tested.** Recorded gaps: a joiner who never arrives cannot be cancelled; freezing does not withdraw an open requisition or sent offer; a new-position requisition creates no seat. |

---

### Open gaps

| Gap | Where recorded |
| --- | --- |
| `HR-FR-001` criterion 4, the live four-system check, needs real test endpoints | `docs/features/HR-FR-001/11-open-gaps.md` |
| Future-dated department moves and move history; withdrawing a requisition or sent offer | [ADR-0026](adr/0026-department-management-access-and-closing.md) |
| Assigning access roles to people; office-deactivation alerts pick recipients by title code; the policy tester cannot be given a job title | [ADR-0027](adr/0027-designations-kept-separate-from-access-roles.md) |
| Cancelling a joiner who never arrives; freezing a seat with an open requisition or sent offer; creating the seat for a new-position requisition; vacancy counts per branch (HR-FR-050) | [ADR-0029](adr/0029-system-derived-position-status.md) |

### Local notes

- `docs/features/`, `docs/audit/` and `docs/GROWTH_LOG.md` are kept on the developer's machine only (`.gitignore`), so links to them do not resolve in a fresh clone.
- From Command Prompt, run the database setup as `powershell -ExecutionPolicy Bypass -File .\scripts\init_local_postgres.ps1 -WithDevSeed`.
- Two test files reset `DATABASE_URL`. When testing against a second database, run `test_d2_3_dbless_ai_and_model_port.py` and `test_container_and_ci_configs.py` separately.

---

## 4. Non-Negotiable Coding & Verification Gates

1. Always read [.agents/skills/coding-standards/SKILL.md](../.agents/skills/coding-standards/SKILL.md) plus applicable SDLC/audit skills in [.agents/skills/README.md](../.agents/skills/README.md) (including [api-resilience-audit](../.agents/skills/api-resilience-audit/SKILL.md)) before designing or editing code.
2. After completing each audit or build phase, update this file (`docs/PROJECT_CONTEXT.md`) immediately and record a numbered ADR in [docs/adr/](adr/README.md) whenever an architectural, security, or resilience decision is finalized.
2. Backend Python caps ([check_coding_standards.py](../backend-fastapi/scripts/check_coding_standards.py)): max `450` lines/file, max `50` lines/function, `0` new allowlist regressions, required `@nist` tags, router->DB & connector->DB isolation.
3. Frontend TS caps ([check_frontend_standards.mjs](../frontend/scripts/check_frontend_standards.mjs)): max `400` lines/file, `0` new explicit `any`.
4. Verify before committing/releasing:
   - **Backend (`backend-fastapi/`):** `uv run python scripts/check_coding_standards.py` (`0` violations) · `uv run ruff check .` (`0` errors) · `uv run mypy app scripts` (`0` issues across `166` files) · `uv run pytest -q` (`396 passed` on 2026-12-28)
   - **Frontend (`frontend/`):** `npm run lint` (`0` violations) · `npm run typecheck` · `npm run build` · `npm test` (`37` files / `91 passed`)
