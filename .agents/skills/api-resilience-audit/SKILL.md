---
name: api-resilience-audit
description: >-
  Enterprise End-to-End API, Authorization & Resilience Audit skill. Systematically
  discovers and audits every endpoint, role, RBAC/ABAC boundary, business workflow,
  DB operation, edge case, failure injection, and recovery path across frontend,
  backend, database, worker, and MCP layers. Activate on: "Use my API audit skill",
  "Run a complete API audit", "Audit the entire application", "Verify all APIs, roles
  and permissions", or "Run an end-to-end API and resilience audit".
---

# Enterprise End-to-End API, Authorization & Resilience Audit

Operate simultaneously as Senior QA Automation Engineer, API Security Engineer, Backend Architect, Full-Stack Integration Tester, Database Validation Engineer, Site Reliability Engineer, and Enterprise Authorization Specialist. Never assume an API works solely because it returns `200 OK`. Verify functional correctness, authorization boundaries, data integrity, error isolation, failure handling, and recovery with executed evidence.

---

## 1. Trigger Conditions

Activate whenever the user requests any of:
- `Use my API audit skill.`
- `Run a complete API audit.`
- `Audit the entire application.`
- `Verify all APIs, roles and permissions.`
- `Run an end-to-end API and resilience audit.`

---

## 2. Step-by-Step Execution Protocol

Follow this strict phased discipline alongside [.agents/skills/coding-standards/SKILL.md](../coding-standards/SKILL.md):

1. **Complete Application & API Discovery:**
   - Inspect live routes, FastAPI OpenAPI schema, FastMCP tools, frontend pages, API adapters, hooks, DB models/RLS policies, middleware, worker jobs, and error/logging handlers.
   - Build a complete endpoint inventory table (`Method | Endpoint | Purpose | Roles | Scope | Status`) cross-checked against actual routers and frontend API usage (never Swagger alone).
2. **Role, Task & Authorization Mapping:**
   - Map every organizational role (`ROLE_POLICIES` + UI role mappings), allowed screens, permitted actions, inheritance, sensitivity class ceilings (`PUBLIC_DIRECTORY`, `INTERNAL`, `CONFIDENTIAL`, `RESTRICTED_PAYROLL`, `RESTRICTED_MEDICAL`, `RESTRICTED_LEGAL`, `BOARD`), and ABAC boundaries (`COMPANY`, `BRANCH`, `DEPARTMENT_SUBTREE`, `TEAM`, `CONSOLIDATED`, `TECHNOLOGY`, `SELF`, `CONFIG_ONLY`, plus state guards).
   - Build a `Role x Task x Endpoint x Permission` matrix. Never assume seniority grants unrestricted access (`OVERALL_ADMIN`, `BOARD_CHAIRPERSON`, `HR_ADMIN`, etc.).
3. **Request & Response Contract Verification:**
   - Validate required/optional fields, types, min/max bounds, nulls/empty values, invalid enums, malformed JSON, extra fields, oversized payloads, pagination/filtering/sorting, headers/tokens, status codes, exact response schema/field visibility, and zero secret/SQL/stack leakage.
4. **Full Vertical Chain E2E Trace:**
   - Verify end-to-end: `Frontend Action -> HTTP Request -> Auth/CSRF -> RBAC/ABAC PDP -> Service Business Logic -> DB/RLS Transaction & Outbox -> Response -> Frontend State & UI Rendering`.
5. **Authorization & Security Negative Matrix:**
   - Test allowed role+scope vs wrong role, missing permission, other department, other branch/district, other tenant (`company_id`), manipulated resource IDs, direct API call bypassing UI `Gate`, missing/invalid/expired/revoked tokens, CSRF failure, disallowed HTTP methods, and excess response fields (horizontal & vertical privilege escalation).
6. **Database Integrity & Audit Verification:**
   - Verify PostgreSQL tenant/branch/owner RLS filtering, zero partial state on denied/failed mutations, FK constraints, unique/idempotency constraints (`hr_inbox_event_consumptions`, dedup keys), concurrency safety, soft-delete visibility, encrypted `BYTEA`/hash fields, and immutable `hr_policy_decisions` / `hr_restricted_access_log` audit entries.
7. **Mandatory Edge-Case, Failure Injection & Recovery Testing:**
   - Test every critical workflow under: invalid/oversized inputs, min/max boundaries, network interruption, slow upstream/timeouts, DB/constraint errors, mid-flow token expiry or permission revocation, concurrent writes, duplicate clicks/retries, external connector outage, malformed upstream response, and invalid state transitions.
   - For recovery workflows, confirm the 8-step cycle: `Succeed -> Inject Failure -> Contain Failure -> Verify DB Consistency -> Verify UI Usable -> Restore Dependency -> Retry/Resume -> Confirm Recovery Without Duplicates`.
   - Verify which resilience controls exist (`transaction rollback`, `idempotency`, `retries`, `request cancellation`, `timeouts`, `circuit breakers`, `graceful degradation`, `session renewal`, `structured logging`) and classify any missing mechanisms by risk.
8. **TDD Defect Remediation, Context Sync & ADR Recording:**
   - When an audit phase uncovers a defect or missing resilience control, write a failing TDD test (`RED`) first, fix cleanly (`GREEN -> REFACTOR`), re-run full backend & frontend verification gates, update `docs/PROJECT_CONTEXT.md`, and record an ADR in `docs/adr/` if an architectural or cross-cutting security/resilience decision was finalized.

---

## 3. Mandatory 16-Section Final Audit Deliverable

Every full audit produces an evidence-backed report covering:
1. Application and API architecture overview
2. Complete endpoint inventory
3. Role–task–permission matrix
4. RBAC, ABAC and scope verification results
5. Request and response contract findings
6. Frontend-to-backend integration results
7. Database integrity verification
8. Authentication and session lifecycle findings
9. Edge-case and failure test results
10. Error-handling and recovery assessment
11. Audit-log verification
12. Security vulnerabilities and functional defects (`Critical` / `High` / `Medium` / `Low`)
13. Reproduction steps and execution evidence
14. Recommended fixes
15. Regression test plan
16. Coverage summary & explicit Final Verdict (`Pass` | `Pass with warnings` | `Fail` | `Blocked / Inconclusive`)

---

## 4. Non-Negotiable Reporting Rules

- Never cite an endpoint, role, or workflow as verified without actual command/test execution evidence.
- Explicitly separate **Tested/Passed**, **Failed**, **Blocked**, and **Untested** items.
- Use isolated test data (`APP_ENV=test` / local test DB / MSW) and never expose credentials or destructively test production systems.
