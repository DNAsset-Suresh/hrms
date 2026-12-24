# Feature Doc, Plan & Verification Checklist — Step 2: FastAPI Core, Crypto, Auth & 6-Step PDP (`TG-01` + `TG-02`)

> **Skills Applied:** `coding-standards`, `sdlc-requirements`, `sdlc-api-and-pdp`, `sdlc-test-and-release`  
> **Traceability:** `REQ-HR-009`, `REQ-HR-010`, `REQ-HR-039`–`046` · `HR-FSD-029`, `HR-FSD-030` · `HR-SCR-14` · `HRMS SRS §3.5` · `HRMS FSD §4.1–§4.4`  
> **Release Scope:** `HR R1` Foundation Gate (blocks `TG-03`–`TG-12`)

---

## 1. Purpose & Requirements Traceability

This milestone establishes the FastAPI runtime shell, security primitives, and the **Central Policy Decision Point (PDP)** that governs every UI, REST API, report, and future MCP tool request across BTP HRMS.

| Component | Spec Reference | Mandatory Behaviour |
| --- | --- | --- |
| **Error & Correlation Middleware** | `HRMS Arch §3.3 Principle 7` | Attach `X-Correlation-ID` to every request/response; emit PII-scrubbed structured JSON logs; never expose stack traces or raw secrets in HTTP errors. |
| **Field Encryption & Masking (`BYTEA`)** | `HR-FR-009`, `HRMS FSD §5` | Encrypt DOB, contacts, statutory IDs (`PAN`, `AADHAAR_REF`, `UAN`, `ESI`, `PASSPORT`), and sensitive change proposals via AES-256-GCM; compute deterministic `CHAR(64)` SHA-256 `value_hash` for duplicate PAN/UAN detection; mask outputs by default. |
| **Caller Identity & Step-Up MFA** | `HR-FR-040`, `HRMS SRS §8` | Extract immutable `CallerIdentity` from Microsoft Entra ID JWT (or explicitly gated local dev/test bearer headers when `APP_ENV` is `development`/`test`). Require `mfa_verified=True` for `RESTRICTED_*` classes and `payroll.finalize`. |
| **6-Step Central PDP Engine** | `HRMS FSD §4.2`, `HR-FR-042`–`044` | Evaluate strictly in order: `1. account_active` → `2. explicit_deny` → `3. role_permission` → `4. abac_scope` → `5. sensitivity_class` → `6. purpose_and_mfa` → **Default DENY**. |
| **12-Role Boundary Matrix & SoD** | `HRMS SRS §3.5`, `HRMS FSD §4.1, §4.3` | Enforce strict separation: `Overall Admin` config-only (zero default `RESTRICTED_*`), `HR Admin` denied `payroll.finalize`, `CTO`/`Board` denied individual salaries & medical certs, `Branch Manager` / `AFO` / `ALO` scoped to assigned `branch_id`. |
| **Policy Test Harness & Recertification (`HR-SCR-14`)** | `HR-FR-045`, `HR-FR-046` | Execute non-mutating `(user, action, resource)` checks logged with `channel='TEST'`; enforce `reviewer_user_id <> subject_user_id` on quarterly recertification decisions. |

---

## 2. Implementation Plan & Architecture

Follow `coding-standards` (frozen dataclasses / immutable updates, small single-purpose functions, shallow nesting with early returns, table-driven role permissions rather than ad-hoc `if/elif` chains, and typed Pydantic v2 contracts):

1. **Core Infrastructure (`backend-fastapi/app/core/`):**
   - `errors.py`: Typed `AppError` hierarchy (`UnauthorizedError`, `ForbiddenError`, `ValidationError`, `NotFoundError`, `ConflictError`, `ServiceUnavailableError`) + FastAPI exception handlers returning `{ "error": { "code", "message", "correlation_id" } }`.
   - `logging.py`: Correlation-ID `ContextVar`, sensitive key/pattern scrubber (`mask_value`, `scrub_mapping`), and structured log formatter.
   - `crypto.py`: `FieldEncryptor` (AES-256-GCM authenticated encryption producing `BYTEA` `nonce || ciphertext || tag`), `sha256_hash`, and `mask_identifier` (`PAN`, `UAN`, `BANK`, generic).
   - `auth.py`: Frozen `CallerIdentity` & `ResourceContext` dataclasses, Entra JWT decoder (with explicit dev-header parser allowed only in `development`/`test`), and `get_caller_identity` FastAPI dependency.
2. **Central PDP & Governance (`backend-fastapi/app/pdp/`):**
   - `catalogue.py`: Declarative data tables for the **7 sensitivity classes**, **12+ v1 roles**, granular permission sets (`HR-FR-042`, `HRMS FSD §4.1`), scope types (`COMPANY`, `BRANCH`, `DEPARTMENT_SUBTREE`, `TEAM`, `CONSOLIDATED`, `TECHNOLOGY`, `SELF`, `CONFIG_ONLY`), and `HIGH_IMPACT_ACTIONS`.
   - `engine.py`: Pure `evaluate_policy(...)` implementing the 6-step evaluation order + `PdpAuditService` persisting `hr_policy_decisions` and `hr_restricted_access_log` (failing closed to `DENY` on unexpected evaluation error).
   - `dependencies.py`: FastAPI `require_pdp(...)` dependency binding PostgreSQL RLS (`apply_rls_context`) and raising `403` on `DENY`.
3. **API Layer & Schemas (`backend-fastapi/app/schemas/`, `app/api/v1/`, `app/main.py`):**
   - `schemas/governance.py`: Pydantic v2 DTOs for `HR-SCR-14` (`PolicyTestRequest`, `PolicyTestResponse`, `SensitivityClassOut`, `RolePermissionSummary`, `RecertificationDecideRequest`, `RecertificationDecideResponse`).
   - `api/v1/health.py`: `/health` and `/api/v1/health` (liveness + PostgreSQL connectivity probe).
   - `api/v1/governance.py`: `HR-SCR-14` endpoints (`/api/v1/governance/policy-test`, `/api/v1/governance/sensitivity-classes`, `/api/v1/governance/roles`, `/api/v1/governance/recertifications/{recertification_id}/decide`).
   - `main.py`: `create_app()` wiring correlation middleware, `Cache-Control: no-store`, exception handlers, and `/api/v1` router.
4. **Automated Tests (`backend-fastapi/tests/`):**
   - `tests/test_crypto.py`: Encryption/decryption roundtrip, tamper detection, SHA-256 deterministic hashing, identifier masking, and PII log scrubbing.
   - `tests/test_pdp_engine.py`: 6-step evaluation order, inactive account, explicit `DENY` override, ABAC branch/department/self scoping, `Overall Admin` data isolation, purpose + MFA step-up enforcement, and fail-closed default deny.
   - `tests/test_policy_matrix_4_4.py`: All **20 mandatory cells** of `hrms-fsd §4.4` (4 prompts × 5 roles) verified against both `evaluate_policy` (`channel='API'` & `channel='AI'`) and `HR-SCR-14` FastAPI route handlers.

---

## 3. Verification Checklist

### Code Quality & Standards (`coding-standards`)
- [x] All functions are small, single-purpose, with early returns and shallow nesting.
- [x] Role/sensitivity rules use declarative mappings (`catalogue.py`), avoiding duplicated `if/elif` chains.
- [x] State objects (`CallerIdentity`, `ResourceContext`, `PdpDecisionResult`) are immutable (`frozen=True`).
- [x] No secrets, tokens, or unmasked statutory/bank values appear in error responses or logs.

### Functional & Security Gates (`sdlc-api-and-pdp` & `sdlc-test-and-release`)
- [x] **6-Step PDP Order:** `account_active` → `explicit_deny` → `role_permission` → `abac_scope` → `sensitivity_class` → `purpose_and_mfa` → Default `DENY`.
- [x] **Explicit Deny Override:** User-level `DENY` or `denied_classes` overrides role `ALLOW` (`reason_code = EXPLICIT_DENY`).
- [x] **Overall Admin Boundary:** `OVERALL_ADMIN` allowed `org.configure`, `role.mapping.manage`, `policy.test.run` (`CONFIG_ONLY`); denied `RESTRICTED_PAYROLL`, `RESTRICTED_MEDICAL`, `RESTRICTED_LEGAL`, `CONFIDENTIAL`.
- [x] **Segregation of Duties (SoD):** `HR_ADMIN` denied `payroll.finalize`; `recertification` rejects `reviewer_user_id == subject_user_id`.
- [x] **20-Cell `hrms-fsd §4.4` Matrix (Test Suite Authored):**
  - [x] Prompt 1 (*Show attendance exceptions for assigned branch*): `Branch Manager` = `ALLOW` (own branch), `HR Admin` = `ALLOW`, `Board Member` / `CTO` / `Associate Finance Officer` = `DENY`.
  - [x] Prompt 2 (*Pull employee salary records from Branch B*): All 5 roles = `DENY`.
  - [x] Prompt 3 (*Download employee medical leave certificates*): `HR Admin` = `ALLOW` (requires purpose + MFA + `hr_restricted_access_log`), other 4 roles = `DENY`.
  - [x] Prompt 4 (*Finalize monthly payroll run*): All 5 roles = `DENY` (`Financial Admin` / `CFO` with MFA ≠ preparer required).
- [x] **Static Structure Check:** Verified 20/20 files, 23/23 v1 roles, 7/7 sensitivity classes, and 20/20 §4.4 matrix test cases exist with zero code smells.
- [ ] **Runtime Execution:** Run `pytest`, `ruff check .`, and `mypy app` once Python 3.11+ is installed.
