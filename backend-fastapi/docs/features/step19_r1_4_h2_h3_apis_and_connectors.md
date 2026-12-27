# Feature Doc, Plan & Verification Checklist — Module `R1.4`: `H2` + `H3` Directory, Self-Service, Talent & Onboarding APIs & Connectors

> **Skills Applied:** `coding-standards`, `error-handling`, `python-patterns`, `python-testing`, `fastapi-patterns`, `database-standards`, `modern-security-standards`, `sdlc-requirements`, `sdlc-api-and-pdp`, `sdlc-test-and-release`  
> **Traceability:** `HR-FR-008`–`017`, `HR-FSD-007`–`014`, `HR-SCR-04`–`08`  
> **Baseline / Release Scope:** Spec `v1.3` — **Stage B, Submodule `R1.4`** (`HR R1 — Foundation`)

---

## 1. Purpose & Phased Design

1. **Phase 1 — Design & Verification Spec:** Lock requirements traceability, ABAC/RLS boundaries, SoD rules, and connector semantics.
2. **Phase 2 — `H2` Employee Directory, Masked Bank Accounts & Self-Service:**
   - `GET /api/v1/employees`: Paginated company-scoped employee directory (`search`, `branch_id`, `status` filters) + lightweight `view=options` dropdown projection (`PUBLIC_DIRECTORY`-safe fields) vs `view=full` (`CONFIDENTIAL`, enforcing ABAC branch/dept/team isolation and PostgreSQL RLS).
   - `GET /api/v1/employees/{employee_id}/assignments`: Effective-dated assignment history ordered newest first (PDP + RLS).
   - `GET /api/v1/employees/{employee_id}/bank-accounts`: Token-free masked bank accounts (`account_last4`, `ifsc_code`, `is_primary`, validity window; `account_token` never serialized).
   - `GET /api/v1/employees/change-requests`: Company-scoped queue for HR/Manager review (`status`, `employee_id` filters, bounded pagination).
   - `GET /api/v1/me`, `GET /api/v1/me/contacts`, `GET /api/v1/me/change-requests`: Self-service profile, decrypted+masked contacts (`SelfContactOut`), and personal change-request tracking (`self_scoped=True`).
   - Complete `_apply_approved_change_request()` in `app/services/employee/self_service.py` for `"BANK"` (validates `BankAccountCreate`, closes previous primary account, creates verified tokenised account) and `"STATUTORY_ID"` (validates `StatutoryIdUpsert`, checks SHA-256 uniqueness across employees, encrypts and marks verified).
3. **Phase 3 — `H3` Talent & Onboarding Reads + `ConnectorBundle` Wiring:**
   - `GET /api/v1/talent/candidates`, `GET /api/v1/talent/applications`, `GET /api/v1/talent/interviews`, `GET /api/v1/talent/offers` (every offer serialized via `serialize_offer_for_caller` so `annual_ctc` is masked `None` without `payroll.view`).
   - `GET /api/v1/onboarding/templates`, `GET /api/v1/onboarding/checklists` (company-scoped for HR/COO `onboarding.manage`, strictly self-scoped for `EMPLOYEE`).
   - Wire `ConnectorBundle` post-commit into `H3`:
     - `activate_joiner()`: dispatches `SharedCorePort.submit_access_request` (`JOINER`, SLA + roles), `SharedCorePort.write_audit_event`, and `SalesNotificationPort.send_notification` (`JOINER_WELCOME`, reference-only).
     - `create_offer()` / `accept_offer()`: dispatches `SalesNotificationPort.send_notification` (`OFFER_ISSUED` / `OFFER_ACCEPTED`, zero salary/CTC/PII).
4. **Phase 4 — Verification & PG19 Integration:**
   - Unit tests covering `BANK`/`STATUTORY_ID` change-request apply validation & SoD, directory `options` projection, offer CTC masking, and post-commit connector payloads.
   - Live PostgreSQL 19 end-to-end tests covering Candidate -> Offer Accept (`PRE_JOINING`) -> Checklist Complete -> Joiner Activate (`MockConnectorState` verification) -> Employee Directory/Profile & Unmask PAN (`hr_restricted_access_log`), plus cross-branch ABAC isolation & `BANK`/`STATUTORY_ID` change-request approval.

---

## 2. Security & Quality Controls

- `@nist ac-3`, `@nist ac-6`: All employee/talent reads apply `caller.company_id`, PostgreSQL RLS (`apply_caller_rls_context`), ABAC branch filtering, and role-based salary/CTC redaction (`annual_ctc`, `account_token` omitted).
- `@nist sc-13`: `BANK` & `STATUTORY_ID` approved change requests validate decrypted JSON, verify duplicate hash uniqueness (`ConflictError`), and encrypt statutory values using AES-256-GCM before storage.
- `@nist ac-5`: Change-request review rejects `requester == decider` (`403 SOD_VIOLATION`), and privileged joiner activation blocks self-approval.

---

## 3. Verification Checklist

- [x] Coding standards guardrail passes (`python scripts/check_coding_standards.py` -> `0` violations).
- [x] `ruff check app tests alembic` and `mypy app scripts` pass with `0` errors.
- [x] `GET /employees` (`full` & `options`), `/{id}/assignments`, `/{id}/bank-accounts`, `/employees/change-requests`, and `GET /me*` enforce PDP, ABAC scope, and PG19 RLS.
- [x] Approved `BANK` and `STATUTORY_ID` change requests mutate `hr_employee_bank_accounts` and `hr_employee_statutory_ids` atomically with strict SoD (`403 SOD_VIOLATION`).
- [x] `GET /talent/{candidates,applications,interviews,offers}` & `GET /onboarding/{templates,checklists}` redact `annual_ctc` for non-payroll callers and enforce company/self scope.
- [x] `activate_joiner()` & `create_offer()`/`accept_offer()` dispatch `SharedCorePort` and reference-only `SalesNotificationPort` events cleanly in `MockConnectorState`.
- [x] Live PG19 tests verify Candidate -> Offer Accept -> Checklist Complete -> Joiner Activate -> Profile/Unmask PAN (`hr_restricted_access_log`) + cross-branch ABAC isolation.
- [x] Standards-audit hardening (`/error-handling`, `/api-design`, `/database-standards`, `/coding-standards`):
  - [x] RFC 9110 `201 Created` `Location` headers on `/employees/{id}/{assignments,bank-accounts,documents}`, `/me/{contacts,change-requests}`, and `/crms-access/grants`.
  - [x] Strict Literal query validation (`ChangeRequestStatus`, `PositionStatus`, `PdpChannel`, `PdpVerdict`) returning `422` on invalid values.
  - [x] Eager `ChangeRequestCreate` payload validation at submission boundary + explicit error for unknown `change_type`.
  - [x] Dynamic `RoleMappingOverride` & explicit deny consistency on `GET /employees?view=full`, SQL `LIKE` wildcard escaping on directory/candidate search, PG RLS context inside `list_my_contacts` / `list_my_change_requests`, and duplicate `user_id` guard in `create_prejoining_from_offer`.
