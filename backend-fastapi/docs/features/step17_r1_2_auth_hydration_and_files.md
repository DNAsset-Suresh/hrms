# Feature Doc, Plan & Verification Checklist — Module `R1.2`: Auth DB Hydration, `/api/v1/auth/me` & Shared File Service Bridge

> **Skills Applied:** `coding-standards`, `error-handling`, `python-patterns`, `python-testing`, `fastapi-patterns`, `database-standards`, `modern-security-standards`, `sdlc-requirements`, `sdlc-api-and-pdp`, `sdlc-test-and-release`  
> **Traceability:** `HR-FR-009`, `HR-FR-012`, `HR-FR-019`, `HR-FR-021`, `HR-FR-029`, `HR-FR-040`, `HR-FR-043`–`045`, `HR-FR-062`, `HR-FR-063` · `HRMS SRS §8`  
> **Baseline / Release Scope:** Spec `v1.3` — **Stage A, Submodule `R1.2`** (`HR R1 — Foundation` Identity & Document Boundary)

---

## 1. Purpose & Scope

1. **Authoritative Database Identity Hydration (`app/core/identity_hydration.py` + `app/core/auth.py`):**
   - Never trust stale branch, department, team, separation, or deny attributes from bearer/dev tokens alone when an active DB employee profile exists.
   - After validating credentials (`Bearer <Entra RS256>` or gated `development`/`test` `X-Dev-Identity` / HMAC-signed `hrms_dev_session` cookie), fail closed `401` before any DB lookup, then hydrate `CallerIdentity` from PostgreSQL (`hr_employees`, `hr_employee_assignments`, `hr_departments` descendant subtree, `hr_role_mappings.denied_classes`).
   - Separated employees (`employee_status = 'SEPARATED'`) automatically resolve `is_active = False` so PDP Step 1 denies access (`HR-FR-021`, `HR-FR-063`).
   - Non-employee identities (`board_members`, synthetic test claims without an employee row) preserve claim attributes cleanly (`HR-FR-062`).
2. **Authentication & Dev-Session Endpoints (`app/api/v1/auth.py`, `app/schemas/auth.py`):**
   - `GET /api/v1/auth/me`: Returns hydrated caller identity, resolved RBAC permissions, sensitivity class allowances, branch/department/team scopes, direct-report count, optional employee summary, and CSRF token (`401` when unauthenticated).
   - `GET /api/v1/auth/dev-personas`, `POST /api/v1/auth/dev-session`, `POST /api/v1/auth/logout`: Strictly gated to `APP_ENV in {"development", "test"}` (fail closed `403` in production/staging); issues HMAC-signed `HttpOnly; SameSite=Lax` cookie (`hrms_dev_session`) alongside CSRF protection without storing PII/tokens in `localStorage`.
3. **Shared Document Service Bridge (`app/api/v1/files.py`, `app/services/files.py`, `app/schemas/files.py`):**
   - Exposes `POST /api/v1/files/upload-url`, `PUT /api/v1/files/{file_id}/content`, `POST /api/v1/files/{file_id}/complete`, `GET /api/v1/files/{file_id}/download`, and `GET /api/v1/files/{file_id}/content`.
   - Enforces filename sanitization, strict MIME allowlist (`application/pdf`, `image/jpeg`, `image/png`, `text/csv`), `10 MiB` size ceiling, HMAC-signed time-limited upload/download URLs (`TTL = 300s`), safe UUID-keyed local dev storage (`backend-fastapi/.dev_uploads/` gitignored), and sensitivity/audit enforcement (`RESTRICTED_MEDICAL` / `RESTRICTED_PAYROLL` / `RESTRICTED_LEGAL` / `BOARD` via `ConnectorBundle.shared_core.create_document_grant` + `hr_restricted_access_log`).

---

## 2. Security & Architecture Controls

- `@nist ia-2`, `@nist ia-5`: Fail closed `401` on missing/invalid bearer or dev credentials before touching PostgreSQL; reject unsigned or tampered `hrms_dev_session` cookies and upload/download tokens using `hmac.compare_digest` over SHA-256 HMAC signatures.
- `@nist ac-3`, `@nist ac-6`: DB hydration overrides stale JWT branch/department/team claims (`HR-FR-019`) and propagates `hr_role_mappings.denied_classes` overrides into `explicit_denies`.
- `@nist si-10`: Prevent path traversal by storing local dev blobs solely under `<upload_root>/<file_uuid>.bin` (never user filenames on disk) and streaming downloads with `X-Content-Type-Options: nosniff` + `Content-Disposition: attachment`.

---

## 3. Verification Checklist

- [x] Coding standards guardrail passes (`python scripts/check_coding_standards.py` -> `0` violations, `0` Python allowlist exemptions).
- [x] `ruff check app tests alembic` and `mypy app scripts` pass with `0` errors across `129` source files.
- [x] `pytest` passes all `183` tests (unit + API/MCP + live PostgreSQL 19 integration suites):
  - [x] Hydrated `CallerIdentity` pulls `employee_id`, active `branch_id`s, descendant `department_subtree_ids`, `team_ids`, and `hr_role_mappings.denied_classes` from PG19.
  - [x] Employee with `employee_status = 'SEPARATED'` is hydrated with `is_active = False` and denied (`403`) by PDP even with a valid credential.
  - [x] Unauthenticated `GET /api/v1/auth/me` fails closed `401`; authenticated `GET /api/v1/auth/me` returns live permissions & scope.
  - [x] `dev-personas` / `dev-session` succeed in `development`/`test` and return `403` when `APP_ENV=production`.
  - [x] Tampered `hrms_dev_session` cookie or upload/download HMAC token is rejected (`401`/`403`).
  - [x] `/api/v1/files/*` roundtrip enforces MIME/size bounds, blocks cross-branch/non-HR medical cert downloads (`RESTRICTED_MEDICAL`), and logs audited `HR_ADMIN` MFA downloads to `hr_restricted_access_log` + `MockSharedCoreAdapter`.
- [x] Standards-audit hardening (`/error-handling`, `/api-design`, `/database-standards`, `/coding-standards`):
  - [x] `POST /api/v1/files/upload-url` returns `201 Created` with RFC 9110 `Location: /api/v1/files/{fileId}` header.
  - [x] `GET /api/v1/auth/dev-personas` validates bounded `limit`/`offset` (`422 REQUEST_VALIDATION_ERROR` on out-of-range parameters).
  - [x] `POST /api/v1/auth/dev-session` blocks separated/inactive employees (`403 EXPLICIT_DENY`) and sets `secure` cookie flag dynamically from `APP_ENV`.
  - [x] `store_uploaded_blob` rejects payload larger than declared size (`422`) and corrupted file metadata JSON raises typed `500 CORRUPT_FILE_METADATA`.
  - [x] `_hydrate_from_request_db` raises typed `500 DB_DEPENDENCY_EMPTY` if an overridden DB dependency yields no session, and linked-document lookups scope explicitly by `company_id`.
  - [x] `AuditColumnsMixin.updated_at` uses `datetime.now(UTC)` (`0` SQLAlchemy deprecation warnings).
