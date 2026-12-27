# Feature Doc, Plan & Verification Checklist — Module `R1.5`: `H5` + `H6` + `H11 (Baseline)` APIs & Scheduled R1 Worker Jobs

> **Skills Applied:** `coding-standards`, `error-handling`, `python-patterns`, `python-testing`, `fastapi-patterns`, `database-standards`, `modern-security-standards`, `sdlc-requirements`, `sdlc-api-and-pdp`, `sdlc-test-and-release`  
> **Traceability:** `HR-FR-015`, `HR-FR-017`, `HR-FR-022`–`029`, `HR-FR-045`, `HR-FR-051`–`053` · `HR-FSD-017`–`022`, `HR-FSD-032 (baseline)` · `HR-SCR-09`, `10`, `16` · Integration `Flow #25`  
> **Baseline / Release Scope:** Spec `v1.3` — **Stage B, Submodule `R1.5`** (`HR R1 — Foundation`)

---

## 1. Purpose & Phased Design

1. **Phase 1 — Design & Verification Doc:** Lock `HR-FSD-017`–`022`, `HR-FSD-032 (baseline)`, worker job idempotency, and PG19 verification criteria in this document.
2. **Phase 2 — `H5` Attendance & `H6` Leave Read APIs + Defect Fixes:**
   - Fix swapped arguments `(session, branch_id, company_id)` in `list_open_attendance_exceptions()` (`capture_exceptions.py:428`).
   - Enforce `HR-FSD-021` `> 3 days` HR Admin approval threshold inside `decide_leave()`.
   - Add ABAC & PG19-RLS scoped read routes in `app/api/v1/attendance.py` + `app/services/time/time_queries.py`:
     - `GET /api/v1/attendance/shifts`
     - `GET /api/v1/attendance/shift-assignments`
     - `GET /api/v1/attendance/holiday-calendars` (+ `GET /api/v1/attendance/holiday-calendars/{id}/holidays`)
     - `GET /api/v1/attendance/periods`
     - `GET /api/v1/attendance/records` (`from_date`, `to_date`, `employee_id`, bounded pagination)
     - `GET /api/v1/attendance/exceptions` (`branch_id`, `review_status` filters)
     - `GET /api/v1/attendance/regularisations` (`request_status`, `employee_id` filters)
   - Add `H6` read routes in `app/api/v1/leave.py` + `app/services/time/time_queries.py`:
     - `GET /api/v1/leave/types`
     - `GET /api/v1/leave/policies`
     - `GET /api/v1/leave/requests`
     - `GET /api/v1/leave/balances` (single aggregated SQL `GROUP BY` ledger query per active leave type)
3. **Phase 3 — `H11 (Baseline)` Export Artifact Generator (`app/services/reporting/refresh_exports.py`):**
   - Materialise formula-safe CSV/JSON/XLSX-compatible artifacts via `app/services/files.py` (`save_generated_document`) during `create_export_job()`, linking `result_document_id`, enforcing ABAC branch scope + `group_size < 5` suppression on masked exports and MFA + purpose on `is_unmasked=True`.
   - Enforce company scoping cleanly on `GET /api/v1/reports/exports`.
4. **Phase 4 — Idempotent R1 Background Worker Jobs & Service Bus Consumer (`app/worker/r1_attendance_jobs.py`, `app/worker/r1_jobs.py`, `app/worker/r1_inbound.py`, `app/worker/runner.py`):**
   - `detect_attendance_exceptions`: flags `MISSING_PUNCH`, `LATE` (`> grace` / `>= 120` min late -> `HALF_DAY`), and `ABSENT` idempotently (0 duplicates on re-run).
   - `run_leave_accruals`: appends `MONTHLY` / `QUARTERLY` / `YEARLY` `ACCRUAL` rows to append-only `hr_leave_balance_ledger` idempotently (0 duplicates when re-run for same period).
   - `run_probation_and_onboarding_alerts`: dispatches reference-only `SalesNotificationPort` reminders for `T_30` / `T_7` / `OVERDUE_ESCALATE` probation and overdue onboarding checklist items.
   - `run_governance_and_export_housekeeping`: expires stale `hr_export_jobs` and auto-revokes overdue recertification items (`MOVER` provisioning + `RoleRevoked` outbox).
   - `process_inbound_event`: idempotent `hr_inbox_events` consumer (`UserDisabled`, `AccessRequestDecided`, `ConsentGranted`, `ConsentWithdrawn`).
5. **Phase 5 — Unit & Live PG19 Integration Verification:**
   - Test all new read endpoints, `> 3 days` HR Admin leave threshold, masked/unmasked export file download via `/api/v1/files/{result_document_id}/download`, worker job idempotency, and inbound `UserDisabled` lock against live PG19.

---

## 2. Security & Reliability Controls

- `@nist ac-3`, `@nist ac-6`: All attendance/leave reads enforce caller company, branch/dept/team/self ABAC scope, `scope_from_caller=True` collection PDP gating, PG19 RLS, and `> 3 days` HR Admin approval threshold (`HR-FSD-021`).
- `@nist si-10`: Export CSV generation escapes formula-injection characters and serves downloads only via signed `/api/v1/files/{id}/download` with PDP + purpose verification.
- `@nist au-2`: Inbound `UserDisabled` immediately locks active employee profiles (`SEPARATED`), revokes CRMS grants, and emits `EmployeeSeparated` outbox events; background jobs run idempotently under explicit transaction boundaries.

---

## 3. Verification Checklist

- [x] Coding standards guardrail passes (`python scripts/check_coding_standards.py` -> `0` violations).
- [x] `ruff check app tests alembic` and `mypy app scripts` pass with `0` errors.
- [x] `list_open_attendance_exceptions` argument order fixed and all new `GET /attendance/*`, `GET /leave/*` routes enforce ABAC + PG19 RLS.
- [x] Leave `> 3 days` direct approval by non-HR roles is blocked (`403` escalation to HR Admin), while `<= 3 days` recommendation + HR Admin approval work cleanly.
- [x] `POST /reports/exports` creates downloadable artifact linked via `result_document_id` (suppressing `group_size < 5` when masked; requiring MFA + purpose when unmasked).
- [x] Worker `--job all --once` runs idempotently on live PG19 (`0` duplicate exceptions or accruals on re-run) and handles `Flow #25` `UserDisabled` idempotently.
- [x] All unit and live PostgreSQL 19 tests pass cleanly with zero warnings.
