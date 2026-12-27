# 0018 — H5/H6 Time & Leave ABAC Scoping, Shift Team Ownership & Paid Leave Balance Reservation

- **Status:** accepted
- **Date:** 2026-12-27
- **Deciders:** HRMS Platform Architecture & Security Audit Team
- **Audit Scope:** Audit Module `A4`, Phase `A4.1` (`H5` Attendance & `H6` Leave)

## Context

Enterprise security, ABAC, and concurrency auditing of `H5` Attendance (`time_queries.py`, `shifts_holidays.py`, `capture_exceptions.py`) and `H6` Leave (`leave_ledger.py`) identified four enforcement gaps:

1. **Unscoped Shift Assignment Queries:** `list_shift_assignments` applied optional `employee_id` / `branch_id` filters without fail-closed caller ABAC checks, enabling cross-employee and cross-branch schedule inspection.
2. **Cross-Tenant Shift Team Reference & Missing RLS Context:** `create_shift_assignment` did not validate that `payload.team_id` belonged to `caller.company_id` or call `apply_caller_rls_context`.
3. **Regularisation Decision SoD & Branch/Department ABAC:** `decide_regularisation` did not enforce target employee branch/department ABAC, self-decision Segregation of Duties (`SOD_VIOLATION`), or `apply_caller_rls_context`.
4. **Leave Recommend/Decide ABAC & Paid Balance Double-Spend:** `recommend_leave` and `decide_leave` lacked scoped target-employee ABAC checks, and overlapping `PENDING`/`RECOMMENDED` paid leave requests could overdraw available balance upon concurrent or sequential approval.

## Decision

1. Add `_assert_shift_query_scope` and fail-closed ABAC filtering in `list_shift_assignments` (`403 OUT_OF_SCOPE`), and validate company-scoped `team_id` ownership (`_validate_shift_assignment_refs`, `404`) plus `apply_caller_rls_context` in `create_shift_assignment`.
2. Enforce `apply_caller_rls_context`, self-decision `SOD_VIOLATION` (`403`), and target employee branch/department ABAC (`_assert_can_view_employee_balances`, `403 OUT_OF_SCOPE`) in `decide_regularisation`.
3. Enforce `_assert_leave_actor_abac` on `recommend_leave` and `decide_leave`, apply `apply_caller_rls_context`, reserve `PENDING`/`RECOMMENDED` non-LOP leave days in `_resolve_requested_days_and_lop`, and re-verify paid leave balance under `FOR UPDATE` locking (`409` conflict) in `decide_leave`.

## Consequences

- Horizontal/cross-branch/cross-tenant H5 shift and H6 leave reads and workflow mutations fail closed (`403` / `404`), self-approved regularisations are rejected (`403 SOD_VIOLATION`), and paid leave balances cannot be overdrawn via queued or concurrent approvals.
- Verified via [`test_audit_a4_1_h5_h6_time_leave.py`](../../backend-fastapi/tests/test_audit_a4_1_h5_h6_time_leave.py) (`294 passed` across the backend test suite, `0` coding-standards violations, `ruff check .` clean, and `mypy app scripts` `151` source files clean).
