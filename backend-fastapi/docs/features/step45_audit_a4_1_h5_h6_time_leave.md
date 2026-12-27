# Step 45 — Audit Module A4, Phase A4.1: H5 Attendance & H6 Leave Contracts, ABAC & Concurrency Audit

**Scope:** Enterprise API, Authorization & Resilience Audit — Phase `A4.1` (`H5` Shifts, Shift Assignments, Holiday Calendars, Attendance Periods/Locks, Punch Capture, Device Imports, Exceptions & Regularisations; `H6` Leave Types, Policies, Accruals, Overlap & Paid Balance Concurrency, Workflow Approvals, Reversals & Medical Docs).

## TDD Verification Checklist

- [x] **H5 Horizontal/Cross-Branch & Cross-Tenant Guards (`time_queries.py`, `shifts_holidays.py`, `capture_exceptions.py`):**
  - `list_shift_assignments` enforces fail-closed caller ABAC before `employee_id`/`branch_id` query filters (`403 OUT_OF_SCOPE` when an `EMPLOYEE` queries another employee or a `BRANCH_MANAGER` queries another branch).
  - `create_shift_assignment` validates `payload.team_id` belongs to `caller.company_id` (`404`).
  - `decide_regularisation` enforces target employee branch/department ABAC (`403 OUT_OF_SCOPE` cross-branch), self-decision SoD (`403 SOD_VIOLATION`), and locked-period `HR_ADMIN` override.
- [x] **H6 Leave Recommend/Decide ABAC & Double-Spend Prevention (`leave_ledger.py`):**
  - `recommend_leave` and `decide_leave` enforce target employee branch/department/team ABAC for scoped roles (`403 OUT_OF_SCOPE` when `BRANCH_MANAGER`/`DEPARTMENT_HEAD` targets another branch/dept).
  - Paid leave balance checks account for `PENDING`/`RECOMMENDED` non-LOP days in `apply_leave` AND re-verify available balance in `decide_leave` under `FOR UPDATE` locking (`409` on overdraw, zero negative paid balance).
  - `apply_caller_rls_context` applied consistently across H5/H6 mutation & query paths; append-only `hr_leave_balance_ledger` PG19 trigger verified (`UPDATE`/`DELETE` blocked).
- [x] **Full Verification Gates:**
  - `check_coding_standards.py` (`0` violations), `ruff check .` (clean), `mypy app scripts` (`151` source files clean), and full `uv run pytest -v` (`294 passed in 62.22s`).
