# Feature Doc, Plan & Verification Checklist — Module `R1.6`: Action Inbox (`/api/v1/notifications`), R1 MCP Parity & `HR R1` Exit Gate

> **Skills Applied:** `coding-standards`, `error-handling`, `python-patterns`, `python-testing`, `fastapi-patterns`, `database-standards`, `modern-security-standards`, `sdlc-requirements`, `sdlc-db-migration`, `sdlc-api-and-pdp`, `sdlc-mcp-tools`, `sdlc-test-and-release`  
> **Traceability:** `HR-FR-015`, `HR-FR-017`, `HR-FR-045`–`053`, `HRMS FSD §4.4`, Integration `Flow #23`, Release Gate `HR R1 — Foundation`  
> **Baseline / Release Scope:** Spec `v1.3` — **Stage B Final Backend Module `R1.6`**

---

## 1. Purpose & Phased Execution Plan

1. **Phase 1 — Design & Verification Doc:** Lock schema, API contracts, MCP tool parity, security controls, and 12-role exit gate criteria in this document.
2. **Phase 2 — PG19 In-App Action & Notification Inbox (`0003_r1_user_notifications`, `app/models/notifications.py`, `app/schemas/notifications.py`, `app/services/notifications.py`, `app/api/v1/notifications.py`):**
   - Create additive table `hr_user_notifications` via Alembic migration `0003_r1_user_notifications` (`notification_id`, `company_id`, `recipient_user_id`, `notif_type`, `title`, `message`, `related_entity`, `related_id`, `action_url`, `metadata_json`, `is_read`, `read_at`, `dismissed_at`, `created_at`, `updated_at`), composite index `(company_id, recipient_user_id, dismissed_at, created_at DESC)`, and PostgreSQL RLS policy scoping rows strictly to `company_id = current_company_id`.
   - Expose REST routes compatible with `NotificationBell.tsx`:
     - `GET /api/v1/notifications/unread-count` -> `{"unreadCount": N}`
     - `GET /api/v1/notifications` (`limit: 1..100`, `offset >= 0`, `include_read`) -> `{"items": [...], "unreadCount": N}`
     - `POST /api/v1/notifications/{notification_id}/read` -> `200 OK`
     - `POST /api/v1/notifications/read-all` -> `200 OK`
     - `DELETE /api/v1/notifications/{notification_id}` -> `204 No Content` (soft-dismisses `dismissed_at`)
   - Wire helper `record_user_notification(...)` cleanly into R1 alert/leave/onboarding notification dispatches so in-app alerts appear in real PG19 without calling legacy Express/MongoDB or Socket.IO.
3. **Phase 3 — R1 MCP Server Tool Parity (`app/mcp/tools_org_emp.py`, `app/mcp/tools_time.py`, `app/mcp/tools_reporting.py`):**
   - Expose missing R1 read capabilities under strict caller-identity PDP (`channel="AI"`), PII redaction, and `hr_ai_interactions` logging:
     - `employees_directory_options(search, limit)` -> `PUBLIC_DIRECTORY` directory search (`employee.directory.view`)
     - `leave_list_my_balances()` -> caller's aggregated balances across all company leave types (`leave.self`)
     - `leave_list_requests(request_status, limit)` -> ABAC-scoped leave requests (`leave.self`/`leave.view`/`leave.recommend`/`leave.approve`/`leave.manage`, `CONFIDENTIAL`)
     - `governance_list_policy_decisions(limit)` -> read-only policy audit trail (`security.audit.view`, domain `governance`)
     - `reporting_list_exports(limit)` -> company-scoped export job metadata (`hr.dashboard.view`/`branch.summary.view`/`payroll.cost.view`, consolidated)
   - Verify high-impact mutations (`payroll.finalize`, `employee.terminate`, `employee.salary.modify`) stay blocked via MCP (`HIGH_IMPACT_ACTION`).
4. **Phase 4 — Formal `HR R1` 12-Role Matrix & Data-Protection Exit Gate (`tests/test_r1_6_notifications_mcp_and_exit_gate.py`):**
   - Verify all 12+ R1 roles (`HR_ADMIN`, `OVERALL_ADMIN`, `FINANCIAL_ADMIN`, `LEGAL_ADMIN`, `BRANCH_MANAGER`, `BRANCH_SUPERVISOR`, `DEPARTMENT_HEAD`, `DEPARTMENT_MANAGER`, `TEAM_LEAD`, `EMPLOYEE`, `CTO`, `CFO`, `CEO`, `COO`, `BOARD_MEMBER`, `BOARD_CHAIRPERSON`) against REST + MCP data sensitivity boundaries (`PUBLIC_DIRECTORY`, `INTERNAL`, `CONFIDENTIAL`, `RESTRICTED_PAYROLL`, `RESTRICTED_MEDICAL`, `RESTRICTED_LEGAL`, `BOARD`).
   - Verify live PG19 notifications CRUD + RLS isolation across users/companies + MCP parity tools + full guardrail suite.

---

## 2. Security, Performance & Database Standards

- `@nist ac-3`, `@nist ac-6`: `hr_user_notifications` enforces PostgreSQL RLS on `company_id` AND service-layer ownership checks (`recipient_user_id == caller.user_id`) so no user—even `HR_ADMIN`—can read, mark read, or dismiss another user's notifications.
- `@nist si-10`, `@nist au-2`: All new MCP tools invoke existing PDP-enforced FastAPI services through `execute_pdp_guarded_tool` (`channel="AI"`), logging redacted summaries into `hr_ai_interactions` linked to `hr_policy_decisions`.
- Performance (`DBS`): Indexed on `(company_id, recipient_user_id, dismissed_at, created_at DESC)` for `< 10 ms` unread count & inbox fetches.

---

## 3. Verification Checklist

- [x] Alembic migration `0003_r1_user_notifications` applies cleanly on live PG19 (`alembic upgrade head`, `alembic current` == `0003_r1_user_notifications`), and grants privileges to `hrms_app`.
- [x] `GET /api/v1/notifications/unread-count`, `GET /api/v1/notifications`, `POST .../read`, `POST .../read-all`, `DELETE ...` persist state in PG19 and block cross-user / cross-company access (`404`/`403`).
- [x] All 5 new R1 MCP tools execute via `execute_pdp_guarded_tool`, redact PII, and reject out-of-scope or unprivileged callers with structured `ReasonCode`.
- [x] Automated `HR R1` 12+ role access boundary matrix & data protection tests pass cleanly across REST and MCP.
- [x] `check_coding_standards.py` (`0` violations), `ruff`, `mypy`, worker `--healthcheck`, unit tests, and live PG19 integration tests all pass 100%.
