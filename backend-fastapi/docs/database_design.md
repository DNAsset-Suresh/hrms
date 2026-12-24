# BTP HRMS Database Design Reference (PostgreSQL 16 + PostGIS)

> **Source of Truth:** [BTPnDNG_Platform.html](file:///c:/Users/DELL/Downloads/HRMS/Artifacts/BTPnDNG_Platform.html) (`HRMS DB 1.3`, `HRMS FSD 1.3`, `HRMS SRS 1.3`).

## 1. Schema Summary
- **Domain Tables:** **78 tables** across `H1`–`H12` (`H8` moved to BTP FMS `F5`).
- **Messaging Tables:** `hr_outbox_events` & `hr_inbox_events` for transactional outbox and idempotent Azure Service Bus consumption.
- **SQL DDL:** [001_hrms_schema.sql](file:///c:/Users/DELL/Downloads/HRMS/backend-fastapi/sql/001_hrms_schema.sql)
- **Reference Seed:** [002_seed_reference_data.sql](file:///c:/Users/DELL/Downloads/HRMS/backend-fastapi/sql/002_seed_reference_data.sql)
- **Alembic Migration:** [0001_initial_hrms_schema.py](file:///c:/Users/DELL/Downloads/HRMS/backend-fastapi/alembic/versions/0001_initial_hrms_schema.py)
- **SQLAlchemy 2.0 Models:** [app/models/](file:///c:/Users/DELL/Downloads/HRMS/backend-fastapi/app/models)

## 2. Integrity, Security & Performance Controls Implemented
1. **Cross-System XREF Isolation:** No physical cross-database FKs (`user_id`, `office_id`, `organisation_id`, `document_id`, `address_id`, `shared_role_id`, `shared_access_request_id` are UUID XREFs).
2. **Deferred Circular Foreign Keys:** Cross-module / bidirectional FKs (`hr_branches.branch_manager_position_id`, `hr_branches.holiday_calendar_id`, `hr_departments.head_position_id`, `hr_teams.lead_position_id`, `hr_reporting_lines.lifecycle_event_id`, `hr_employee_assignments.lifecycle_event_id`) are declared `DEFERRABLE INITIALLY DEFERRED`.
3. **Partial Unique & SoD Constraints:**
   - 1 Head Office per company (`uq_hr_branches_head_office`)
   - 1 current `SOLID` reporting line per employee (`uq_hr_reporting_lines_solid_active`), `employee_id <> manager_employee_id`, `DOTTED` requires `purpose_code`
   - 1 primary active assignment (`uq_hr_employee_assignments_primary_active`), 1 active `user_id` per company (`uq_hr_employees_company_user_active`)
   - Duplicate statutory ID hash prevention (`uq_hr_employee_statutory_ids_hash`)
   - Payroll SoD (`finalised_by_user_id <> prepared_by_user_id`) and 1 active `REGULAR` run per period (`uq_hr_payroll_runs_regular_period`)
   - 1 active district office per `district_code` (`uq_hr_branch_districts_active`) and exclusive territory uniqueness (`uq_franchise_territories_exclusive`)
4. **Partitioning & Immutability:**
   - `hr_policy_decisions` uses `PARTITION BY RANGE (decided_at)` with monthly partitions + `DEFAULT` partition.
   - `trg_*_immutable` triggers enforce append-only guarantees on `hr_leave_balance_ledger`, `hr_policy_decisions`, `hr_restricted_access_log`, and `hr_ai_interactions`.
5. **Row-Level Security (RLS):**
   - Enabled on `hr_employees`, `hr_employee_assignments`, `hr_attendance_exceptions`, `hr_payroll_periods`, and `hr_reporting_projection` using session-local GUCs (`app.current_company_id`, `app.current_branch_ids`, `app.bypass_rls`) set by [session.py](file:///c:/Users/DELL/Downloads/HRMS/backend-fastapi/app/db/session.py).
6. **Field-Level Encryption & Tokenisation:**
   - `BYTEA` columns (`date_of_birth_encrypted`, `value_encrypted`, `proposed_values_encrypted`), `CHAR(64)` SHA-256 `value_hash`, and tokenised `hr_employee_bank_accounts` (`account_token`, `account_last4`, `ifsc_code`).

## 3. Running Locally (Once PostgreSQL / Docker & Python 3.11+ Are Available)
```bash
cd backend-fastapi
docker compose up -d
python -m venv .venv
# Activate .venv, then:
pip install -e ".[dev]"
alembic upgrade head
```
