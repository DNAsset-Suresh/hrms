# BTP HRMS Project Context

> **Active Specification Baseline:** **v1.3** (`HR R1–R3` on FastAPI + PostgreSQL 19 + React 19), derived from [HRMS_SPECS/](../HRMS_SPECS/) (`BTP_HRMS_Software_Requirements_v1.3.docx`, `BTP_HRMS_Functional_Specification_v1.3.docx`, `BTP_HRMS_Database_Specification_v1.3.docx`) and [BTPnDNG_Platform.html](../Artifacts/BTPnDNG_Platform.html).  
> **Active Branch:** `feat/fastapi-postgres-mcp` · **Last Updated:** `2026-12-27`  
> **Current Stage:** Stage A (`R1.1`–`R1.2`), Stage B (`R1.3`–`R1.6`), Stage C (`F1`–`F6`), and Stage D (`D1.1`–`D4.1`) complete; **Stage D `Phase D4.2`** (legacy `backend/` Express/MongoDB decommission decision & final stack smoke) and **`Phase D4.3`** (`v1.4` spec deltas) next.

---

## 1. Repository Topology

| Directory / File | Role & Current State |
| --- | --- |
| [backend-fastapi/](../backend-fastapi/) | **Primary target backend** (Python 3.12+/3.15 + FastAPI + Async SQLAlchemy 2.0 + Alembic + PostgreSQL 19 + FastMCP + Worker). **Complete through `D4.1` (`251` pytest cases passing, `151` mypy files clean, `0` standards violations).** |
| [frontend/](../frontend/) | **React 19 + TypeScript + Vite 8 web app** (`HR-SCR-01`–`16`). Full `F1`–`F6` + `D1.3` + `D3.3` FastAPI cutover complete (`26` Vitest files / `67` tests passing, bilingual `en`/`ta`, `axe-core` verified, `react-vendor` + `query-vendor` chunked). |
| [backend/](../backend/) | **Legacy Express 5 + MongoDB/Mongoose reference** (ignored by CI; scheduled for removal/archival in `Phase D4.2` once user confirms). |
| [docs/adr/](adr/README.md) | Architecture Decision Records (`ADR-0001` through `ADR-0013`). |
| [.github/workflows/ci.yml](../.github/workflows/ci.yml) | PostGIS + `alembic stamp`/`upgrade head` + backend standards/ruff/mypy/pytest/worker smoke + frontend lint/typecheck/build/`npm test` + Docker build & Trivy `CRITICAL/HIGH` scan + DB-less `ai_assistant` smoke. |
| [docker-compose.yml](../docker-compose.yml) | PostGIS + `hrms-migrate` init service + `hrms-api` + isolated DB-less `hrms-ai` + `hrms-worker`. |
| [backend-fastapi/docs/features/](../backend-fastapi/docs/features/) | Per-submodule design docs & verification checklists (`step1` through `step37`). |
| [HRMS_SPECS/](../HRMS_SPECS/) & [Artifacts/](../Artifacts/) | Canonical BTP specifications, test plan, release checklist, and platform diagrams. |

---

## 2. Verified Live Architecture & Measurements

- **Database (`PostgreSQL 19`, `localhost:5432/hrms`, non-superuser `hrms_app`):**
  - Alembic head: **`0004_r1_inbox_consumptions`** (`0001_initial_hrms_schema` -> `0002_r1_partitions_2027_12` -> `0003_r1_user_notifications` -> `0004_r1_inbox_consumptions`).
  - Security controls: `FORCE ROW LEVEL SECURITY` / company+branch RLS policies (`fn_hrms_rls_company_match`, `fn_hrms_rls_branch_match`), append-only immutability triggers (`hr_leave_balance_ledger`, `hr_restricted_access_log`, `hr_ai_interactions`, `hr_policy_decisions`), `hr_inbox_event_consumptions` single-payout unique guard, AES-256-GCM field encryption (`HRMS_FIELD_ENCRYPTION_KEY`) + SHA-256 `value_hash`, and local Windows PG19 native `POINT` fallback alongside CI/Docker PostGIS ([ADR-0007](adr/0007-pg19-point-fallback-with-postgis-ci-and-compose.md)).
- **FastAPI REST API, Security & Microservice Profiles:**
  - Switchable via `SERVICE_NAME` (`all`, `api`, `worker`, `ai_assistant`, or any of the 10 HRMS domain services in [service_registry.py](../backend-fastapi/app/services/service_registry.py)).
  - Production auth & edge hardening ([ADR-0013](adr/0013-auth-jwks-rotation-csrf-hardening-and-ci-alignment.md)): thread-safe TTL-cached Entra RS256 JWKS verification with key-rotation retry (`clear_jwks_cache`), `validate_production_security()` fail-closed startup guard, HMAC `scope="csrf"` cookie middleware (`403 CSRF_INVALID`), and security response headers (`nosniff`, `DENY`, `no-referrer`, `same-origin`, `no-store`, `HSTS`).
  - Central 6-step default-deny PDP ([app/pdp/engine.py](../backend-fastapi/app/pdp/engine.py)) + immutable `hr_policy_decisions` audit log.
  - Pluggable Ports & Adapters (`INTEGRATION_MODE=mock|live`): `ConnectorBundle` DI (`SharedCore`, `CRMS`, `FMS`, `SalesNotify`), `AzureServiceBusEventAdapter` (CloudEvents 1.0), `AiModelPort` (`Mock` / `AzureOpenAI`), and `BlobStoragePort` (`LocalBlobStorage` / `AzureBlobStorageAdapter`) with formula-safe PDF 1.4 payslips ([ADR-0012](adr/0012-live-service-bus-cloudevents-dbless-ai-proxy-and-blob-payslips.md)).
- **FastMCP Server (`/mcp` & stdio):**
  - `34` PDP-enforced MCP tools registered via [app/mcp/tools.py](../backend-fastapi/app/mcp/tools.py) with `channel="AI"` guardrails ([app/mcp/guardrails.py](../backend-fastapi/app/mcp/guardrails.py)) and DB-less HTTP proxy mode on `SERVICE_NAME=ai_assistant`.
- **Background Worker ([app/worker/runner.py](../backend-fastapi/app/worker/runner.py)):**
  - Loop-bound `AsyncEngine` execution supporting `--healthcheck`, `--once`, `--job {outbox,inbound,attendance-exceptions,leave-accruals,alerts,housekeeping,all}`, and `--pump-inbound` for Flow #25 CloudEvents with dead-lettering.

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
| **Stage D — `D4.1`** | Container Alembic packaging (`Dockerfile`, `hrms-migrate` in `docker-compose.yml`), CI Alembic + `npm test` alignment | **Done & Verified** ([step37](../backend-fastapi/docs/features/step37_d4_1_ci_alembic_and_vitest_alignment.md)) |
| **Stage D — `D4.2` & `D4.3`** | Legacy `backend/` Express/MongoDB decommission & live stack smoke (`D4.2`); Spec `v1.4` delta planning (`D4.3`) | **Next** |

---

## 4. Non-Negotiable Coding & Verification Gates

1. Always read [.agents/skills/coding-standards/SKILL.md](../.agents/skills/coding-standards/SKILL.md) plus applicable SDLC skills in [.agents/skills/README.md](../.agents/skills/README.md) before designing or editing code.
2. Backend Python caps ([check_coding_standards.py](../backend-fastapi/scripts/check_coding_standards.py)): max `450` lines/file, max `50` lines/function, `0` new allowlist regressions, required `@nist` tags, router->DB & connector->DB isolation.
3. Frontend TS caps ([check_frontend_standards.mjs](../frontend/scripts/check_frontend_standards.mjs)): max `400` lines/file, `0` new explicit `any`.
4. Verify before committing/releasing:
   - **Backend (`backend-fastapi/`):** `uv run python scripts/check_coding_standards.py` (`0` violations) · `uv run ruff check .` (`0` errors) · `uv run mypy app scripts` (`0` issues across `151` files) · `uv run alembic current` (`0004_r1_inbox_consumptions (head)`) · `uv run pytest -v` (`251 passed`)
   - **Frontend (`frontend/`):** `npm run lint` (`0` violations) · `npm run typecheck` · `npm run build` · `npm test` (`26` files / `67 passed`)
