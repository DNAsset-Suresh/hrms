# Feature Doc, Plan & Verification Checklist — Feature 3C: `H2` Employees, Encryption & Self-Service (`TG-04`)

> **Skills Applied:** `coding-standards`, `sdlc-requirements`, `sdlc-api-and-pdp`, `sdlc-test-and-release`  
> **Traceability:** `REQ-HR-008`–`012`, `039`–`040` · `HR-FSD-007`–`009` · `HR-SCR-04`–`05` · `Module H2` (`7` tables)  
> **Release Scope:** `HR R1` (`TG-04`)

---

## 1. Purpose & Requirements Traceability

| Requirement | Rule / Acceptance Criteria |
| --- | --- |
| `REQ-HR-008` (`HR-FSD-007`) | Employee master (`hr_employees`) & effective-dated placements (`hr_employee_assignments` superseding `user_office_assignments`); unique `(company_id, employee_number)`, partial unique `(company_id, user_id)` where `<> SEPARATED`, 1 primary open assignment. |
| `REQ-HR-009` (`HR-FSD-007, 009`) | Statutory IDs (`PAN`, `AADHAAR_REF`, `UAN`, `ESI`, `PASSPORT`) validated by pattern, encrypted (`BYTEA`), hashed (`CHAR(64)` SHA-256) to block duplicates, masked by default, and unmasked only via `hr.statutory.unmask` + purpose + MFA + `hr_restricted_access_log`. |
| `REQ-HR-010` (`HR-FSD-007`) | Bank accounts (`hr_employee_bank_accounts`) store tokenised references only (`account_token`, `account_last4`, `ifsc_code`); zero raw account numbers or corporate banking credentials exist in schemas/APIs. |
| `REQ-HR-011` (`HR-FSD-008`) | Self-service updates personal contacts/address directly (max 3 `EMERGENCY` contacts); sensitive changes (`BANK`, `NAME`, `STATUTORY_ID`, `DOB`) create `PENDING` encrypted `hr_employee_change_requests` with evidence until HR approves/rejects. |
| `REQ-HR-012` (`HR-FSD-009`) | Employee documents (`hr_employee_documents`) validate PDF/JPEG/PNG `<= 10 MB`, store Shared Document Service XREF + `sensitivity_class` + `retention_until`, and log every `RESTRICTED_*` read to `hr_restricted_access_log`. |

---

## 2. Implementation Plan

1. **Schemas (`app/schemas/employees.py`):**
   - Pure format validators for `PAN`, `UAN`, `ESI`, `IFSC`, `account_last4`, joining age (`>= 18`), and upload metadata (`<= 10 MB`, `PDF/JPEG/PNG`).
   - DTOs for employee creation/listing/detail, primary assignment creation, statutory ID registration & audited unmask, tokenised bank account registration, direct contact updates, sensitive change requests & HR decision, and classified document registration/access.
2. **Domain Service (`app/services/employees.py`):**
   - Pure validation helpers (`validate_joining_age`, `validate_statutory_id_format`, `enforce_emergency_contact_limit`) decoupled from DB I/O.
   - `create_employee` (encrypts DOB into `date_of_birth_encrypted`, creates initial `is_primary=True` assignment, enqueues `EmployeeJoined` outbox event).
   - `get_employee_profile` (enforces object-level PDP across `HR_ADMIN`, branch-scoped `BRANCH_MANAGER`, `DEPARTMENT_HEAD`, and `SELF`; never returns raw DOB/statutory IDs).
   - `upsert_statutory_id` & `unmask_statutory_id` (enforces `hr.statutory.unmask` + purpose + MFA + `hr_restricted_access_log`).
   - `add_bank_account`, `upsert_self_contact` (max 3 emergency contacts), `submit_change_request` (encrypts proposed JSON), `decide_change_request` (enforces SoD `decider != subject` and applies approved fields).
   - `register_employee_document` & `read_employee_document` (evaluates document `sensitivity_class` through PDP and writes `hr_restricted_access_log` on `RESTRICTED_*` reads).
3. **API Routers (`app/api/v1/employees.py`, `app/api/v1/me.py`):**
   - Register in `app/api/v1/__init__.py` with strict PDP dependencies (`employee.view`, `employee.lifecycle.manage`, `hr.statutory.unmask`, `self.view`, `self.update`).
4. **Tests (`tests/test_h2_employees.py`):**
   - Verify DOB/contact/change-request `BYTEA` encryption, PAN/UAN/ESI/IFSC regex & duplicate hash handling, max 3 emergency contacts, joining age `>= 18`, zero corporate banking fields in schemas, SoD self-approval block, and PDP isolation on unmask/restricted docs & cross-branch employee reads.

---

## 3. Verification Checklist

### Code Quality (`coding-standards`)
- [x] Validation tables (`_STATUTORY_PATTERNS`) replace repetitive `if/elif` regex branches.
- [x] Small single-purpose functions with early returns; zero raw secrets/PII in error messages.
- [x] Immutable `encrypt_field` / `decrypt_field` helpers used for all sensitive `BYTEA` fields.

### Functional & Security (`sdlc-requirements`, `sdlc-api-and-pdp`, `sdlc-test-and-release`)
- [x] Employee DOB, contacts, statutory IDs, and change-request payloads are stored encrypted (`BYTEA`).
- [x] Statutory IDs mask by default and unmask only with `hr.statutory.unmask` + stated `purpose` + `mfa_verified=True` (logged to `hr_restricted_access_log`).
- [x] Tokenised bank schemas contain only `account_token`, `account_last4`, and `ifsc_code` (no raw account numbers or corporate banking credentials).
- [x] Self-service rejects a 4th `EMERGENCY` contact; sensitive changes stay `PENDING` until HR approves/rejects (with SoD).
- [x] Documents reject unsupported MIME types or `> 10 MB` payloads and enforce `sensitivity_class` via PDP.
- [x] Static check passes and `tests/test_h2_employees.py` authored for Python 3.11+ execution.
