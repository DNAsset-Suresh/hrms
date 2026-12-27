# Enterprise API, Authorization & Resilience Audit — Phased Implementation Plan

> **Canonical Skill:** [api-resilience-audit](../../../.agents/skills/api-resilience-audit/SKILL.md)  
> **Companion Project Context:** [docs/PROJECT_CONTEXT.md](../../../docs/PROJECT_CONTEXT.md)  
> **Mandatory Workflow Discipline:** Execute **strictly one Audit Module, one Phase at a time** using **TDD (`RED -> GREEN -> REFACTOR`)** whenever a defect, missing validation, authorization gap, or resilience hole is uncovered. After EVERY completed phase: update checklist + [docs/PROJECT_CONTEXT.md](../../../docs/PROJECT_CONTEXT.md); whenever a phase introduces an architectural or cross-cutting security/resilience decision, record an ADR in [docs/adr/](../../../docs/adr/README.md).

---

## 1. Verified Project Context & Discovery Baseline (`2026-12-27`)

| Layer | Verified Runtime Inventory | Primary Entry / Config Files |
| --- | --- | --- |
| **Backend API (`backend-fastapi/`)** | **`143` OpenAPI paths (`190` HTTP operations)** across `19` router modules (`TEN_HRMS_SERVICES` + `/auth`, `/files`, `/notifications`, `/health`) | [app/main.py](../../app/main.py), [app/api/v1/__init__.py](../../app/api/v1/__init__.py), [app/services/service_registry.py](../../app/services/service_registry.py) |
| **Auth, CSRF & Startup Guards** | Entra RS256 JWKS rotation cache (`clear_jwks_cache`), dev cookie HMAC (`scope="dev-session"`), CSRF (`scope="csrf"`), security headers | [app/core/auth.py](../../app/core/auth.py), [app/core/security_guards.py](../../app/core/security_guards.py), [app/core/crypto.py](../../app/core/crypto.py) |
| **Central PDP & RLS** | **`23` roles** in `ROLE_POLICIES`, 6-step default-deny PDP, `7` sensitivity classes, PG19 `FORCE ROW LEVEL SECURITY`, `4` immutability triggers | [app/pdp/catalogue.py](../../app/pdp/catalogue.py), [app/pdp/engine.py](../../app/pdp/engine.py), [app/pdp/rls.py](../../app/pdp/rls.py) |
| **External Ports & Worker** | `SharedCore`, `CRMS`, `FMS`, `SalesNotify`, `ServiceBus`, `AiModelPort`, `BlobStoragePort`; worker `--job all` / `--pump-inbound` | [app/connectors/protocols.py](../../app/connectors/protocols.py), [app/connectors/service_bus.py](../../app/connectors/service_bus.py), [app/worker/runner.py](../../app/worker/runner.py) |
| **FastMCP Server** | **`34` MCP tools** with `channel="AI"` PDP + PII redaction; isolated DB-less HTTP proxy on `ai_assistant` | [app/mcp/tools.py](../../app/mcp/tools.py), [app/mcp/guardrails.py](../../app/mcp/guardrails.py), [app/services/ai_proxy_client.py](../../app/services/ai_proxy_client.py) |
| **Frontend (`frontend/`)** | **`35` page components**, `Layout` + `Gate` + `ErrorBoundary`, **`9` typed API modules**, shared `createAppQueryClient` (`30s` staleTime) | [src/App.tsx](../../../frontend/src/App.tsx), [src/services/api.ts](../../../frontend/src/services/api.ts), [src/lib/queryClient.ts](../../../frontend/src/lib/queryClient.ts) |
| **Baseline Test Suite** | `252` backend pytest cases (`PG19` live + unit), `151` mypy clean, `26` Vitest files / `67` UI tests | [backend-fastapi/tests/](../../tests/), [frontend/src/test/](../../../frontend/src/test/) |

---

## 2. Skills Required Per Phase

Always read applicable `SKILL.md` files before designing or editing a phase:
1. `.agents/skills/api-resilience-audit/SKILL.md` (Master Audit Methodology)
2. `.agents/skills/coding-standards/SKILL.md` (Max `450`L Py / `50`L fn / `400`L TS / `0` new `any`)
3. `.agents/skills/sdlc-test-and-release/SKILL.md` (FSD `§4.4` 20-cell matrix & release gates)
4. Skill overlays per domain: `error-handling`, `api-design`, `database-standards`, `auth`, `modern-security-standards`, `compliance-standards`, `typescript-patterns`, `react-performance`.

---

## 3. Phased Audit Execution Plan & Context-Aware File Map

### **Audit Module `A1` — Complete Discovery Inventory & Auth/Session/CSRF Boundary**

#### **Phase `A1.1` — Programmatic OpenAPI, MCP & Frontend API Cross-Walk**
- **Context Files to Read:**
  - `backend-fastapi/app/api/v1/*.py`, `backend-fastapi/app/services/service_registry.py`, `backend-fastapi/app/mcp/tools*.py`
  - `frontend/src/services/api/*.ts`, `frontend/src/App.tsx`, `frontend/src/components/layout/navConfig.ts`
- **Audit Execution:**
  1. Generate a verified endpoint inventory covering all `190` HTTP operations + `34` MCP tools and map each to its frontend API client and UI route/button.
  2. Flag any mismatch (`HTTP method`, `path`, query parameter, schema shape, or unreferenced orphan route).
- **TDD Output:** `tests/test_audit_a1_1_endpoint_inventory.py` verifying zero unmapped frontend API calls and zero broken OpenAPI route contracts + inventory ledger in `docs/features/`.

#### **Phase `A1.2` — Authentication, Session Expiry, CSRF Parity & Brute-Force / Startup Security Audit**
- **Context Files to Read:**
  - `backend-fastapi/app/core/auth.py`, `app/core/security_guards.py`, `app/core/crypto.py`, `app/services/auth_session.py`, `app/api/v1/auth.py`
  - `frontend/src/services/api.ts`, `frontend/src/hooks/auth.tsx`, `frontend/src/pages/Login.tsx`
- **Audit Execution & Edge Cases:**
  - Test expired RS256 JWT mid-workflow, tampered `kid`, revoked/separated user mid-session (`is_active=False`), missing/wrong-user `X-CSRF-Token`, oversized JSON/header payloads, HTTP method mismatch (`405`), and frontend `401`/`403` CSRF auto-refresh recovery (`sendWithCsrfRetry`) without UI loops.
  - Record an ADR if missing rate-limiting / lockout / session-revocation enhancements are introduced.

---

### **Audit Module `A2` — 23-Role RBAC/ABAC Matrix, Core Org & Employee Data Isolation**

#### **Phase `A2.1` — Full 23-Role RBAC, ABAC Scope & Privilege Escalation Matrix**
- **Context Files to Read:**
  - `backend-fastapi/app/pdp/catalogue.py`, `app/pdp/engine.py`, `app/pdp/dependencies.py`, `app/pdp/rls.py`
  - `frontend/src/components/layout/navConfig.ts`, `frontend/src/App.tsx` (`Gate`)
- **Audit Execution & Edge Cases:**
  - Exercise ALL `23` roles (including `OVERALL_ADMIN`, `BOARD_CHAIRPERSON`, `CEO`, `CFO`, `CTO`, `COO`, `CMO`, `ASSOCIATE_FINANCE_OFFICER`, `ASSOCIATE_LEGAL_OFFICER`, `SITE_INSPECTION_OFFICER`, `BRANCH_*`, `DEPARTMENT_*`, `TEAM_LEAD`, `EMPLOYEE`) across API + MCP + UI `Gate`.
  - Verify horizontal & vertical escalation fails (`COMPANY` vs `BRANCH` vs `DEPARTMENT_SUBTREE` vs `TEAM` vs `SELF`, `CONSOLIDATED` group size `< 5` suppression, `explicit_denies` precedence, dynamic `hr_role_mappings`).

#### **Phase `A2.2` — `H1` Org, `H2` Employees, `H10` Governance & `H12` Districts/Franchises**
- **Context Files to Read:**
  - `backend-fastapi/app/api/v1/{org,board,districts,employees,me,governance}.py`
  - `backend-fastapi/app/services/{employee,organisation,governance}*.py`
  - `frontend/src/pages/{Employees,EmployeeProfiles,OrgChart,GovernancePolicy,WorkLocations,CrmsAccess,MyWorkspace}.tsx`
- **Audit Execution & Edge Cases:**
  - Validate PAN/Aadhaar/Bank AES-256-GCM encryption at rest, `value_hash` duplicate rejections (`409`), unmasked field access requiring BOTH non-empty `X-Access-Purpose` AND `mfa_verified=True`, `employee.change-request` SoD (`requester != approver`), cross-tenant UUID manipulation, and `hr_policy_decisions` / `hr_restricted_access_log` audit writes.

---

### **Audit Module `A3` — Talent, Onboarding, Lifecycle & File/Blob Security**

#### **Phase `A3.1` — `H3` Talent/Onboarding & `H4` Lifecycle Transfers/Separations**
- **Context Files to Read:**
  - `backend-fastapi/app/api/v1/{talent,onboarding,lifecycle}.py`
  - `backend-fastapi/app/services/{talent,lifecycle}/*.py`
  - `frontend/src/pages/{Planning,Recruitment,Interviews,Onboarding,Offboarding}.tsx`
- **Audit Execution & Edge Cases:**
  - Validate candidate cooling period enforcement (`422` structured error details), invalid offer/checklist state transitions (`409`), separation clearance gates before `LEAVER` finalization, outbox/connector resilience during `SharedCore`/`CRMS` outage (DB state commits cleanly without silent corruption).

#### **Phase `A3.2` — Shared Document Bridge (`BlobStoragePort`), File Security & Fault Recovery**
- **Context Files to Read:**
  - `backend-fastapi/app/api/v1/files.py`, `app/services/files.py`, `app/services/blob_storage.py`
  - `frontend/src/services/api.ts` (`uploadFile`, `openFile`)
- **Audit Execution & Edge Cases:**
  - Validate extension/MIME mismatches, declared vs actual size spoofing (`> MAX_FILE_BYTES`), expired upload/download HMAC tokens, wrong-file-ID token replay, path-traversal filename sanitization, `RESTRICTED_MEDICAL` (leave/emp docs) & `RESTRICTED_PAYROLL` (payslips) download enforcement, and `AzureBlobStorageAdapter` unconfigured/outage containment (`503`).

---

### **Audit Module `A4` — Time, Leave, Payroll & FMS Financial Integrity**

#### **Phase `A4.1` — `H5` Attendance & `H6` Leave Contract, Trigger & Concurrency Audit**
- **Context Files to Read:**
  - `backend-fastapi/app/api/v1/{attendance,leave}.py`, `app/services/time/*.py`
  - `frontend/src/pages/{Attendance,Leave}.tsx`
- **Audit Execution & Edge Cases:**
  - Test locked attendance period mutation blocks (`409`), duplicate punch-in/out handling, overlapping leave requests, negative leave balance ledger rejections, `> 3` days escalation to `HR_ADMIN`, append-only PG ledger trigger preservation, and manager cross-branch denial.

#### **Phase `A4.2` — `H7` Payroll Run State Machine, FMS Consumption & PDF Payslip Resilience**
- **Context Files to Read:**
  - `backend-fastapi/app/api/v1/payroll.py`, `app/services/payroll/*.py`
  - `frontend/src/pages/{Payroll,Compensation,Compliance,Expenses}.tsx`
- **Audit Execution & Edge Cases:**
  - Test state transitions (`DRAFT -> CALCULATED -> SUBMITTED -> FINALISED`), SoD (`preparer != finaliser`), `>10%` variance note requirement, double-finalise idempotency guard, concurrent/duplicate FMS `ExpenseApproved` claiming (`hr_inbox_event_consumptions`), and end-to-end PDF payslip download under valid vs unauthorized callers.

---

### **Audit Module `A5` — Performance, Reporting, AI/MCP & Async Worker Resilience**

#### **Phase `A5.1` — `H9` Performance & `H11` Reporting Anonymity / Export Safety**
- **Context Files to Read:**
  - `backend-fastapi/app/api/v1/{performance,reports}.py`, `app/services/reporting/*.py`
  - `frontend/src/pages/{Performance,Analytics,TeamReports,Audit}.tsx`
- **Audit Execution & Edge Cases:**
  - Verify `100%` goal weight validation, CEO/Board consolidated `group_size >= 5` suppression across ALL slice dimensions, CSV formula-prefix neutralization (`=`, `+`, `-`, `@`, `\t`, `\r`), expired export artifact rejection (`403`/`410`), and reporting window cap (`<= 366` days).

#### **Phase `A5.2` — `ai_assistant` Proxy, 34 MCP Tools & Worker Recovery Under Faults**
- **Context Files to Read:**
  - `backend-fastapi/app/api/v1/ai_assistant.py`, `app/services/ai_assistant.py`, `app/services/ai_proxy_client.py`, `app/connectors/ai_model.py`, `app/mcp/*.py`
  - `backend-fastapi/app/worker/*.py`
- **Audit Execution & Edge Cases:**
  - Inject upstream `HRMS_API_BASE_URL` timeout / `503` / malformed JSON against DB-less `ai_assistant`; verify `AiModelPort` timeout/outage degradation + output PII redaction; run red-team prompts across all `34` MCP tools; inject malformed CloudEvents / transient transport errors in worker `--pump-inbound` & `--job outbox` verifying retry limits (`max_retries`), sanitized error logs, and `DEAD_LETTERED` recovery without duplicate DB rows.

---

### **Audit Module `A6` — End-to-End Chaos Recovery, Fixes & 16-Section Final Sign-Off**

#### **Phase `A6.1` — Frontend Fault Injection, Double-Submit & Recovery Suite**
- **Context Files to Read:**
  - `frontend/src/services/api.ts`, `frontend/src/components/ErrorBoundary.tsx`, `frontend/src/hooks/data.ts`, `frontend/src/App.tsx`
- **Audit Execution & Edge Cases:**
  - Simulate network disconnects, `500` HTML/malformed responses, mid-workflow `401` session expiration + re-login recovery, double-click submit suppression / idempotent retry behavior, preserved user form input on recoverable `422`/`503` errors, and UI usability (zero blank screens across route `ErrorBoundary`).

#### **Phase `A6.2` — Compile Final 16-Section Enterprise Audit Report, ADRs & Release Verdict**
- **Deliverable:** Write complete evidence-backed 16-Section Audit Report (Endpoint Inventory, 23-Role Matrix, Defect Severity Register, Fault/Recovery Matrix, Audit Logs Verification, Regression Plan, Coverage & Verdict), update `docs/PROJECT_CONTEXT.md`, finalize any new ADRs (`docs/adr/`), and run full backend + frontend CI suites (`0` errors, `0` skipped).

---

## 4. Per-Phase Operating Workflow (Mandatory)

```text
[1. Load Phase Context Files + Relevant Skills]
        │
        ▼
[2. Run Audit Probes & Execute Edge/Failure Scenarios]
        │
        ▼
[3. Write TDD RED Regression Test for Any Defect/Gap]
        │
        ▼
[4. Implement Minimal Standards-Compliant Fix (GREEN -> REFACTOR)]
        │
        ▼
[5. Verify Full Backend (standards/ruff/mypy/pytest) + Frontend (lint/tsc/build/vitest)]
        │
        ▼
[6. Update docs/PROJECT_CONTEXT.md + Record ADR (if architectural decision) + Mark Phase Done]
```
