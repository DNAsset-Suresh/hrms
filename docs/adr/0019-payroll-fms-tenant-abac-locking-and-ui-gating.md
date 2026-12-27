# 0019 — Payroll & FMS Tenant Validation, Row-Locking Concurrency, Branch ABAC & UI Permission Gating

- **Status:** accepted
- **Date:** 2026-12-27
- **Deciders:** HRMS Platform Architecture & Security Audit Team
- **Audit Scope:** Audit Module `A4`, Phase `A4.2` (`H7` Payroll & `BTP FMS` Boundary)

## Context

Enterprise security, ABAC, concurrency, and UI auditing of `H7` Payroll and `FMS` integration (`payroll.py`, `fms_handoff.py`, `structures.py`, `runs.py`, `calculator.py`, `queries.py`, `schemas/payroll.py`, `Payroll.tsx`, `Compensation.tsx`) identified six gaps:

1. **Unauthenticated/Cross-Tenant FMS Event Ingestion:** `POST /api/v1/payroll/fms-events` did not pass the authenticated `CallerIdentity` to `ingest_fms_event`, allowing cross-company `SalaryPaymentCompleted.payroll_run_id` updates or foreign `ExpenseApproved.employee_id`/`company_id` injections.
2. **Broken & Fail-Open Branch ABAC on `GET /api/v1/payroll/fms-projections`:** The route omitted `scope_from_caller=True` (blocking valid `ASSOCIATE_FINANCE_OFFICER` calls without `?branch_id=`), while the service fell open for empty `assigned_branch_ids` and silently ignored unauthorized `?branch_id=` query parameters instead of raising `403 OUT_OF_SCOPE`.
3. **Cross-Tenant Master & Export References:** `create_salary_structure` did not verify company ownership of `component_id`s, `assign_employee_salary` did not validate `salary_structure_id` company ownership or lock the employee row against concurrent active-salary updates, `StatutoryRuleCreate` lacked `valid_until >= valid_from`, and `create_payroll_export` did not verify blob metadata company ownership.
4. **Concurrent Run Execution & Double-Finalisation Races:** `execute_payroll_run`, `submit_payroll_run`, and `finalise_payroll_run` lacked `FOR UPDATE` locking on `HrPayrollPeriods`/`HrPayrollRuns`, risking raw `UniqueViolationError` `500`s instead of deterministic `409 ConflictError`s.
5. **Payslip Company Join & Missing RLS Contexts:** `list_my_payslips` did not join `HrPayrollRuns`/`HrPayrollPeriods` for `company_id`, and `H7` query/mutation services omitted `apply_caller_rls_context`.
6. **Frontend Payroll Role Fallback:** `Payroll.tsx` (`canProcess`) and `Compensation.tsx` (`canConfigure`) checked `me.user.role === 'hr'`, exposing payroll tabs and triggering `403` calls for `HR_ADMIN`/`LEGAL_ADMIN` users lacking `payroll.*` permissions.

## Decision

1. Inject `caller` into `ingest_fms_event_route`, bind PG19 RLS, reject mismatched `payload.company_id` (`403 OUT_OF_SCOPE`), and verify company ownership of `SalaryPaymentCompleted.payroll_run_id` and `ExpenseApproved.employee_id` (`404`).
2. Add `scope_from_caller=True` to `get_fms_boundary_projections_route` and enforce fail-closed `_resolve_fms_projection_branches` (`403 OUT_OF_SCOPE` for empty `assigned_branch_ids` or out-of-scope `?branch_id=`).
3. Validate company ownership of referenced salary components/structures (`404`), lock `HrEmployees`/`HrPayrollPeriods`/`HrPayrollRuns` via `FOR UPDATE` during concurrent salary/run/finalise writes (`409 ConflictError`), enforce `StatutoryRuleCreate` date ordering (`422`), and verify export blob company metadata (`403`).
4. Gate `Payroll.tsx` (`canProcess`) and `Compensation.tsx` (`canConfigure`) strictly on explicit `payroll.*` permissions.

## Consequences

- Cross-tenant payroll master/FMS tampering, fail-open projection queries, and double-finalise/duplicate-run `500` race conditions are eliminated; scoped `ASSOCIATE_FINANCE_OFFICER` access to `/expenses` works end-to-end while `HR_ADMIN` is cleanly prevented from firing forbidden payroll UI requests.
- Verified via [`test_audit_a4_2_h7_payroll_fms.py`](../../backend-fastapi/tests/test_audit_a4_2_h7_payroll_fms.py) (`297 passed` backend, `0` coding-standards violations, `ruff` clean, `mypy` `151` files clean) and [`a4Phase2PayrollUiGatingAudit.test.tsx`](../../frontend/src/test/a4Phase2PayrollUiGatingAudit.test.tsx) (`29` Vitest files / `71 passed`, `lint`/`typecheck`/`build` clean).
