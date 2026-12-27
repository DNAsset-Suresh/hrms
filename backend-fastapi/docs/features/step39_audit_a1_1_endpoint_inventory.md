# Step 39 (`Audit A1.1`): Complete OpenAPI, FastMCP & Frontend API Cross-Walk

## Audit Summary (`2026-12-27`)
- **OpenAPI Runtime Surface:** `143` paths / **`190` HTTP operations** (`189` `/api/v1/*` ops + `1` `/health` op) across `19` routers (`TEN_HRMS_SERVICES` + shared `auth`, `files`, `notifications`, `health`).
- **FastMCP Surface:** **`34` MCP tools** registered on `mcp.list_tools()`.
- **Frontend Coverage:** **`180+` API call sites** across `frontend/src/services/api/*.ts`, hooks, and components — **`0` unmatched or orphaned frontend routes**.
- **Route Auth/PDP Audit:**
  - `162` `/api/v1` operations protected directly by router-level `require_pdp` / `require_any_pdp` dependencies.
  - `21` `/api/v1` operations authenticated via `get_caller_identity` and delegating resource/self/service-level PDP enforcement downstream (scheduled for deep matrix verification in `A2`–`A5`):
    - `POST /api/v1/ai/chat`, `GET /api/v1/ai/interactions`, `POST /api/v1/governance/ai-interactions`, `POST /api/v1/governance/ai-pdp`
    - `GET /api/v1/auth/me`
    - `GET /api/v1/employees/{employee_id}*` (`overview`, `assignments`, `bank-accounts`, `documents/*`, `statutory-ids`, `unmask`)
    - `GET /api/v1/leave/documents/{leave_document_id}`
    - `POST /api/v1/attendance/exceptions/{exception_id}/review`
    - `POST /api/v1/talent/requisitions/{requisition_id}/approvals/{step_no}`
    - `GET /api/v1/files/{file_id}/download`, `POST /api/v1/files/{file_id}/complete`
    - `GET/POST/DELETE /api/v1/notifications*` (`5` self-inbox endpoints)
  - `6` intentionally public / HMAC-token routes: `/api/v1/health`, `/api/v1/auth/dev-personas` (blocked `403` in prod), `/api/v1/auth/dev-session` (blocked `403` in prod), `/api/v1/auth/logout`, and signed-token `GET/PUT /api/v1/files/{file_id}/content`.

## Verification Checklist
- [x] Programmatic discovery of all `189` `/api/v1` operations + `34` FastMCP tools completed.
- [x] Cross-walked all non-test frontend `get/post/put/patch/del/useGet` calls (`0` unmatched calls).
- [x] Automated regression test `tests/test_audit_a1_1_endpoint_inventory.py` added and verified.
- [ ] Phase `A1.2`: Auth, Session, CSRF, JWKS & Startup Guard Edge-Case Audit.
