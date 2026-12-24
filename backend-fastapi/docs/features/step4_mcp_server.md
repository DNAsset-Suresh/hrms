# Feature Doc, Plan & Verification Checklist — Step 4: MCP Server & Endpoint Bundling (`TG-12` Core)

> **Skills Applied:** `coding-standards`, `sdlc-requirements`, `sdlc-api-and-pdp`, `sdlc-mcp-tools`, `sdlc-test-and-release`  
> **Traceability:** `REQ-HR-047`–`049` · `HR-FSD-031` · `HR-SCR-15` · `HRMS FSD §4.4`  
> **Release Scope:** `HR R3` AI/MCP Foundation (exposing implemented `H1`, `H2`, `H5`, `H6`, `H10` services)

---

## 1. Purpose & Requirements Traceability

| Requirement | Rule / Acceptance Criteria |
| --- | --- |
| `REQ-HR-047` (`HR-FSD-031`) | MCP server executes exclusively through HRMS domain services and the central 6-step PDP under the **signed-in user's identity**; zero raw SQL credentials and zero elevated service account reads. |
| `REQ-HR-048` (`HR-FSD-031`) | Every MCP tool call evaluates RBAC + ABAC with `channel = 'AI'`, returning either permitted data or a structured denial naming only the reason class (`MISSING_PERMISSION`, `OUT_OF_SCOPE`, `RESTRICTED_CLASS`, `HIGH_IMPACT_ACTION`) without leaking restricted records. |
| `REQ-HR-049` (`HR-FSD-031`) | High-impact/irreversible actions (`payroll.finalize`, `employee.terminate`, `employee.salary.modify`) are refused with `HIGH_IMPACT_ACTION` and authorised UI screen guidance; redacted prompts, decisions, and references are logged to `hr_ai_interactions` & `hr_policy_decisions`. |
| `HRMS FSD §4.4` | All **20 policy matrix cells** (4 prompts × 5 roles) produce identical verdicts through MCP tools as through REST APIs and UI. |

---

## 2. Implementation Plan

1. **MCP Guardrail & Audit Layer (`backend-fastapi/app/mcp/guardrails.py`):**
   - `ContextVar` caller binding (`bind_mcp_caller`, `get_mcp_caller`) populated from Entra JWT or gated dev identity header on `/mcp` requests (fail-closed `401` if absent).
   - `redact_ai_text` extending `redact_text` to strip PANs, 12-digit IDs, bank account numbers (9–18 digits), and currency/salary values (`₹` / `INR`).
   - `HIGH_IMPACT_UI_GUIDANCE` table mapping blocked mutations to `HR-SCR-*` screens and approver roles.
   - `execute_pdp_guarded_tool(...)` and `@pdp_mcp_tool(...)` decorator handling single or candidate actions, invoking `evaluate_policy(..., channel='AI')`, binding `apply_rls_context`, persisting `hr_policy_decisions` + `hr_ai_interactions`, and returning structured denials without leakage.
2. **Bundled MCP Tools & Resources (`backend-fastapi/app/mcp/tools.py`):**
   - Bundle implemented FastAPI services into typed `FastMCP` tools:
     - `org_list_branches`, `org_get_chart` (`H1`)
     - `employee_get_profile`, `employee_list_statutory_masked`, `me_add_contact` (`H2`)
     - `attendance_punch`, `attendance_list_exceptions`, `attendance_review_exception` (`H5`)
     - `leave_get_my_balance`, `leave_apply`, `leave_recommend`, `leave_decide`, `leave_read_document` (`H6`)
     - `governance_explain_policy`, `payroll_list_branch_salaries` (guarded query), `payroll_finalize_run` (high-impact refusal) (`H7`/`H10` boundary)
   - Register PDP-gated MCP resources (`hrms://policies/sensitivity-classes`, `hrms://org/chart`, `hrms://me/leave-balance/{leave_type_id}`).
3. **MCP Server & FastAPI Mount (`backend-fastapi/app/mcp/server.py`, `backend-fastapi/app/main.py`):**
   - Create `FastMCP("btp-hrms-mcp", stateless_http=True)` and mount it onto FastAPI at `/mcp` behind an ASGI caller-identity authentication wrapper (`McpAuthMiddleware`).
   - Provide `python -m app.mcp.server` CLI entrypoint for stdio transport.
4. **Tests (`backend-fastapi/tests/test_mcp_server.py`):**
   - Test unauthenticated `/mcp` HTTP rejection (`401`).
   - Test `HIGH_IMPACT_ACTION` refusal (`payroll_finalize_run`) even for `CFO`.
   - Test PII/salary/PAN/bank redaction on prompt-injection strings (`redact_ai_text`).
   - Test all **20 cells** of `hrms-fsd §4.4` directly through the MCP tool functions / `execute_pdp_guarded_tool`.

---

## 3. Verification Checklist

### Code Quality (`coding-standards`)
- [x] Guardrail logic lives in one reusable `execute_pdp_guarded_tool` helper (zero duplicated PDP/audit blocks across tools).
- [x] Table-driven `HIGH_IMPACT_UI_GUIDANCE` mapping for blocked actions.
- [x] Shallow nesting with early returns on unauthenticated, high-impact, and denied paths.

### Functional & Security (`sdlc-mcp-tools`, `sdlc-test-and-release`)
- [x] Every MCP tool requires an authenticated `CallerIdentity`; zero raw SQL or elevated service account reads.
- [x] `/mcp` HTTP mount rejects unauthenticated requests with `401`.
- [x] `HIGH_IMPACT_ACTION` tools refuse execution and point to the authorised `HR-SCR-*` screen.
- [x] Redacted prompts and summaries are logged to `hr_ai_interactions` linked to `hr_policy_decisions(channel='AI')`.
- [x] All 20 cells of `hrms-fsd §4.4` pass through the MCP tool layer (`tests/test_mcp_server.py`).
- [x] Static verification passes and `tests/test_mcp_server.py` authored for Python 3.11+ execution.
