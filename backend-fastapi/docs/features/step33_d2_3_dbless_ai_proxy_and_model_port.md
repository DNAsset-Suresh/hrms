# Feature Doc, Plan & Verification Checklist — Module `D2`, Phase `D2.3`: DB-less `ai_assistant` HTTP Proxy & `AiModelPort`

> **Skills Applied:** `coding-standards`, `error-handling`, `api-design`, `database-standards`, `modern-security-standards`, `event-driven-standards`, `compliance-standards`  
> **Traceability:** `HR-SCR-15`, `HR-FSD-031`, `HR-FR-047..049`, `ADR-0003`, Stage D — Module `D2`, Phase `D2.3`

---

## 1. Purpose & Design

- **DB-less Microservice Runtime (`app/db/session.py`, `app/api/v1/ai_assistant.py`, `app/services/ai_proxy_client.py`):**
  - Replace hard `Depends(get_db)` on `ai_assistant` routes with `Depends(get_optional_db)`.
  - When `SERVICE_NAME=ai_assistant` runs with `DATABASE_URL=""`:
    - Fail closed (`503 DB_DISABLED`) if `HRMS_API_BASE_URL` is also empty.
    - When `HRMS_API_BASE_URL` is configured, execute zero-trust identity hydration (`GET /api/v1/auth/me`), server-side `channel="AI"` PDP evaluation (`POST /api/v1/governance/ai-pdp`), read-only domain queries (`/org/branches`, `/employees/{id}`, `/payroll/payslips/me`, `/payroll/fms-projections`, `/attendance/exceptions`, `/performance/kpis`, `/performance/sops/pending`), and immutable audit logging (`POST`/`GET /api/v1/governance/ai-interactions`) strictly via HTTP forwarding caller auth headers & `X-Correlation-ID` — with zero database secrets or drivers active in `hrms-ai`.
- **Governance Proxy Bridge (`app/api/v1/governance.py`, `app/schemas/governance.py`, `app/services/governance.py`):**
  - Expose `POST /api/v1/governance/ai-pdp`, `POST /api/v1/governance/ai-interactions`, and `GET /api/v1/governance/ai-interactions` on `hrms-api` (`SERVICE_NAME=api` & `all`).
- **Pluggable `AiModelPort` (`app/connectors/protocols.py`, `app/connectors/ai_model.py`, `app/connectors/registry.py`):**
  - Define `AiModelPort` (`MockAiModelAdapter` deterministic safe dispatcher in mock/unconfigured mode; `AzureOpenAiModelAdapter` with `httpx.AsyncBaseTransport` injection and output redaction via `redact_ai_text`).

## 2. Verification Checklist

- [x] TDD RED `tests/test_d2_3_dbless_ai_and_model_port.py` failed (`ModuleNotFoundError: No module named 'app.connectors.ai_model'`) before implementation.
- [x] `SERVICE_NAME=ai_assistant` with `DATABASE_URL=""` runs `POST /api/v1/ai/chat` and `GET /api/v1/ai/interactions` end-to-end against `hrms-api` HTTP proxy with zero direct DB connection (`engine is None`).
- [x] `HIGH_IMPACT_ACTION` (`payroll.finalize`, `employee.terminate`, `employee.salary.modify`) remains `DENY`, and blank `DATABASE_URL` + blank `HRMS_API_BASE_URL` fails closed (`503 DB_DISABLED`).
- [x] `MockAiModelAdapter` & `AzureOpenAiModelAdapter` redact sensitive outputs; `check_coding_standards.py` (`0` violations), `ruff` (`All checks passed!`), `mypy` (`148` source files, `0` issues), and `uv run pytest -v` (`245 passed in 46.58s`) pass cleanly.
