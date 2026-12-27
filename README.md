# BTP HRMS Microservice (`v1.3`)

Modular Human Resources Management System microservice (`H1`–`H12`) built with **FastAPI**, **Async SQLAlchemy 2.0**, **PostgreSQL 19 / PostGIS**, **FastMCP**, and **React 19 + TypeScript + Vite 8**.

> Legacy Express/MongoDB `backend/` was retired and archived in commit `eda30ff` (`ADR-0001` completion). All runtime routes, auth, background jobs, MCP tools, and UI views target `backend-fastapi/` exclusively.

---

## Architecture Overview

- **[backend-fastapi/](backend-fastapi/)**: Single switchable Python service (`SERVICE_NAME=all|api|worker|ai_assistant|<domain>`) with:
  - 6-step centralized RBAC + ABAC Policy Decision Point (`app/pdp/engine.py`) + forced PostgreSQL RLS policies (`fn_hrms_rls_*`).
  - Pluggable Ports & Adapters (`INTEGRATION_MODE=mock|live`): `SharedCore`, `CRMS`, `FMS`, `SalesNotify`, Azure Service Bus CloudEvents v1.0 (`app/connectors/service_bus.py`), `AiModelPort` (`app/connectors/ai_model.py`), and `BlobStoragePort` (`app/services/blob_storage.py`).
  - Production auth hardening: Entra RS256 JWKS key-rotation resolver, fail-closed startup guards, HMAC CSRF cookie validation, and security response headers (`app/core/security_guards.py`).
  - Co-hosted `FastMCP` server (`/mcp`) and DB-less HTTP proxy profile (`SERVICE_NAME=ai_assistant`).
  - Idempotent background worker (`app/worker/runner.py`) for outbox publishing, Flow #25 Service Bus inbound events, attendance exceptions, leave accruals, and alerts.
- **[frontend/](frontend/)**: React 19 + TypeScript + TanStack Query UI (`HR-SCR-01`–`HR-SCR-16`), bilingual `en`/`ta` i18n, and Vitest + RTL + MSW + `axe-core` test suite.
- **[docs/adr/](docs/adr/README.md)** & **[docs/PROJECT_CONTEXT.md](docs/PROJECT_CONTEXT.md)**: Architectural Decision Records (`ADR-0001`–`ADR-0013`) and current platform context.

---

## Local Quick Start

1. **Initialize PostgreSQL & Alembic (`backend-fastapi/`):**
   ```powershell
   .\backend-fastapi\scripts\init_local_postgres.ps1 -WithDevSeed
   ```
2. **Run FastAPI API (`http://localhost:8000`):**
   ```powershell
   cd backend-fastapi
   uv run uvicorn app.main:app --reload --port 8000
   ```
3. **Run Worker Once (optional batch sweep):**
   ```powershell
   cd backend-fastapi
   uv run python -m app.worker.runner --job all --once
   ```
4. **Run Frontend Dev Server (`http://localhost:5173`):**
   ```powershell
   cd frontend
   npm install
   npm run dev
   ```

## Container Compose

```bash
docker compose up --build
```
Runs `postgres` (PostGIS 16), `hrms-migrate` (`alembic upgrade head`), `hrms-api` (`:8000`), isolated DB-less `hrms-ai` (`:8001`), and `hrms-worker`.

## Verification Gates

- **Backend (`backend-fastapi/`):** `uv run python scripts/check_coding_standards.py` · `uv run ruff check .` · `uv run mypy app scripts` · `uv run pytest -v`
- **Frontend (`frontend/`):** `npm run lint` · `npm run typecheck` · `npm run build` · `npm test`
