# Next-Step Implementation Plan — Step 3 (`HR R1` FastAPI Slice) & Step 4 (MCP Server Bundling)

> **Skills Applied:** `coding-standards`, `sdlc-requirements`, `sdlc-api-and-pdp`, `sdlc-mcp-tools`, `sdlc-test-and-release`  
> **Branch:** `feat/fastapi-postgres-mcp`  
> **Prerequisites:** Commit `e273956` (Step 1 DB) & Commit `6f9e162` (Step 2 Core + 6-Step PDP)

---

## 0. Immediate Pre-Flight Gate (Live Runtime Verification)

Before writing Step 3 domain endpoints, verify Step 1 & Step 2 on your local machine:
1. **Apply PostgreSQL 19 Schema & Seed (`pgAdmin 4` or `psql`):**
   - Create database `hrms` on `localhost:5432`.
   - Execute [001_hrms_schema.sql](file:///c:/Users/DELL/Downloads/HRMS/backend-fastapi/sql/001_hrms_schema.sql) and [002_seed_reference_data.sql](file:///c:/Users/DELL/Downloads/HRMS/backend-fastapi/sql/002_seed_reference_data.sql).
   - Verify `78 + 2` tables, `5` partitions on `hr_policy_decisions`, `7` sensitivity classes, `8` scopes, `23` designations, and `9` CRMS personas.
2. **Run Step 2 Pytest Suite (requires Python 3.11+):**
   - `cd backend-fastapi && python -m venv .venv && .venv\Scripts\activate`
   - `pip install -e ".[dev]"`
   - `pytest` (confirm `test_crypto.py`, `test_pdp_engine.py`, and all 20 cells of `test_policy_matrix_4_4.py` pass).

---

## 1. Step 3 — FastAPI `HR R1` Core Vertical Slice (`TG-03`, `TG-04`, `TG-06`)

Each sub-feature below gets its own feature doc + verification checklist in `backend-fastapi/docs/features/` before code is written.

### Feature 3A: Transactional Outbox & Audit Helpers (`app/services/outbox.py`)
- **Goal:** Commit domain mutations and integration events (`hr_outbox_events`) in the same SQLAlchemy transaction (`BranchCreated`, `DepartmentChanged`, `ReportingLineChanged`, `EmployeeJoined`, `EmployeeAssignmentChanged`, `LeaveApproved`, `LeaveCancelled`, `AttendanceLocked`).
- **Boundary Rule:** Emit IDs, timestamps, and status only — never salary, medical, or statutory values.

### Feature 3B: `H1` Organisation Structure & Dual Reporting (`TG-03`)
- **Traceability:** `REQ-HR-001`–`007`, `041` · `HR-FSD-001`–`006` · `HR-SCR-01`–`03`
- **Endpoints (`app/api/v1/org.py` & `app/services/org.py`):**
  - `POST/GET /api/v1/org/companies`, `/branches` (1 HO/company, 1:1 `office_id` XREF, block closure with active staff)
  - `POST/GET/PATCH /api/v1/org/departments` (recursive cycle check & `depth <= 6`; support lean small branches without empty roles) & `/teams`
  - `POST/GET /api/v1/org/designations` (zero permissions granted), `/grades`, `/positions` (block requisitions on `FROZEN`/`CLOSED`)
  - `POST/GET /api/v1/org/reporting-lines` (1 open `SOLID`, `DOTTED` requires `purpose_code`, atomic replacement when updating `SOLID`)
  - `GET /api/v1/org/chart` (PDP-filtered directory fields + distinct solid/dotted edges)
  - `POST/GET /api/v1/org/board/members`, `/meetings`, `/documents` (`employee_id = NULL` supported, `BOARD` sensitivity class)

### Feature 3C: `H2` Employees, `BYTEA` Encryption & Self-Service (`TG-04`)
- **Traceability:** `REQ-HR-008`–`012` · `HR-FSD-007`–`009` · `HR-SCR-04`–`05`
- **Endpoints (`app/api/v1/employees.py` & `app/services/employees.py`):**
  - `POST/GET/PATCH /api/v1/employees` & `/assignments` (1 primary active assignment, effective-dated history)
  - `POST/GET /api/v1/employees/{id}/statutory-ids` & `POST /employees/{id}/statutory-ids/{type}/unmask` (encrypt via `crypto.py`, check duplicate `value_hash`, mask by default, require `hr.statutory.unmask` + purpose + MFA + `hr_restricted_access_log`)
  - `POST/GET /api/v1/employees/{id}/bank-accounts` (tokenised `account_token`, `account_last4`, `ifsc_code` only; zero corporate banking credentials)
  - `PUT /api/v1/me/contacts` (direct update, max 3 emergency contacts) & `POST/GET /api/v1/me/change-requests` + HR `decide` (`BANK`/`NAME`/`STATUTORY_ID`/`DOB` encrypted with `evidence_document_id`)

### Feature 3D: `H5` Attendance & `H6` Leave (`TG-06`)
- **Traceability:** `REQ-HR-022`–`029` · `HR-FSD-017`–`022` · `HR-SCR-09`–`10`
- **Ported Logic:** Port Haversine/geofence rules from [geofence.ts](file:///c:/Users/DELL/Downloads/HRMS/backend/src/services/geofence.ts) and year-split/working-day rules from [leave.ts](file:///c:/Users/DELL/Downloads/HRMS/backend/src/services/leave.ts).
- **Endpoints (`app/api/v1/time.py` & `app/services/time.py`):**
  - Shifts (`employee > team > branch` precedence), holiday calendars, check-in/out (server timestamps, `<= 24h`, consented geo-tag for field roles only), biometric import adapter
  - Exception review scoped to `branch_id` (`Branch Manager` sees own branch only), regularisations, and period lock (`AttendanceLocked`)
  - Leave types/policies, append-only `hr_leave_balance_ledger` (`SUM(days)`), apply/cancel (reversing `CANCELLED` ledger row, `is_loss_of_pay`), recommend (`leave.recommend`) → approve (`leave.approve` / `leave.manage`)
  - Leave medical attachments (`hr_leave_documents` tagged `RESTRICTED_MEDICAL`, denied to managers/Board/CEO/CFO/CTO/AFO; audited read for employee & `medical_records.view` HR Admin only)

---

## 2. Step 4 — MCP Server & Endpoint Bundling (`app/mcp/`, `TG-12` Core)

### Feature 4A: Caller-Identity Guardrail Wrapper (`app/mcp/guardrails.py`)
- **Traceability:** `REQ-HR-047`–`049` · `HR-FSD-031` · `HR-SCR-15` · `sdlc-mcp-tools`
- **Architecture:**
  - `@pdp_mcp_tool(action, resource_type, sensitivity_class, high_impact=False)` decorator wrapping every MCP tool.
  - Resolves caller's `CallerIdentity` from authenticated MCP request context (Entra JWT or dev test header) — **never** uses an elevated service credential or raw SQL.
  - Blocks `HIGH_IMPACT_ACTIONS` (`payroll.finalize`, `employee.terminate`, `employee.salary.modify`) immediately with `HIGH_IMPACT_ACTION` + UI navigation guidance.
  - Invokes `evaluate_policy(..., channel="AI")` and logs redacted prompt/summary + `decision_ids` into `hr_policy_decisions` and `hr_ai_interactions`.

### Feature 4B: Bundled MCP Tools & Transport (`app/mcp/server.py`, `app/mcp/tools_*.py`)
- **Transport:** Mount `FastMCP` Streamable HTTP/SSE onto FastAPI `/mcp` in [main.py](file:///c:/Users/DELL/Downloads/HRMS/backend-fastapi/app/main.py) AND provide standalone `python -m app.mcp.server` stdio entrypoint.
- **Tool Catalogue (Mapped 1:1 to FastAPI Services):**
  1. `org_get_chart` / `org_list_branches` (`H1`)
  2. `employee_get_profile` / `employee_list_scoped` / `employee_update_contact` (`H2`)
  3. `attendance_check_in` / `attendance_list_exceptions` / `attendance_submit_regularisation` (`H5`)
  4. `leave_get_balances` / `leave_apply` / `leave_list_requests` (`H6` — excludes `RESTRICTED_MEDICAL` attachments unless `medical_records.view` + stated purpose + MFA)
  5. `governance_explain_access` (read-only PDP check explanation)
- **MCP Resources:** `hrms://org/chart`, `hrms://me/profile`, `hrms://me/leave-balances` (all gated by `@pdp_mcp_tool`).

### Feature 4C: Verification Gate (`tests/test_api_r1.py`, `tests/test_mcp_guardrails.py`)
- [ ] All `H1`, `H2`, `H5`, `H6` integration tests pass against PostgreSQL 19 (cycle checks, duplicate PAN hash, medical cert denial, branch-scoped exceptions, append-only ledger).
- [ ] **20-cell `hrms-fsd §4.4` policy suite** passes through **both** FastAPI HTTP endpoints and MCP tools.
- [ ] Adversarial prompt-injection tests verify **0 responses leaking restricted fields** and PII redaction in `hr_ai_interactions`.
- [ ] `ruff check .`, `mypy app`, and `pytest --cov=app` (`≥ 80%` line coverage; `100%` branch coverage on PDP & MCP guardrails).

---

## 3. Later Milestones After Step 3 & Step 4
- **Step 5 (`HR R1` Completion — `TG-05`, `TG-07`, `TG-08`):** `H3` Talent & Joiner (no AI candidate scoring), `H12` District Offices / Field Officers / CRMS 9-persona grants (`Flows #5, #10`), `H11` baseline reporting (`group_size >= 5`).
- **Step 6 (`HR R2` Pay & Exit — `TG-09`, `TG-10`):** `H4` Movers & Separations (`<= 1h` leaver SLA), `H7` Payroll (`payrollEngine.ts` + `statutory.ts` + `settlement.ts` ported, SoD `finalised_by <> prepared_by`, FMS `Flows #19–#20`), decommission local `expenses` (`H8` -> `FMS-SCR-09`).
- **Step 7 (`HR R3` & Frontend Cutover — `TG-11`, `Frontend`):** `H9` Performance/KPIs/SOPs, React/Vite cutover to FastAPI + Entra ID, English + Tamil i18n, WCAG 2.2 AA audit.
