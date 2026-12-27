# Step 46 — Audit Module A4, Phase A4.2: H7 Payroll & BTP FMS Integration Contracts, ABAC, Concurrency & UI Gating Audit

**Scope:** Enterprise API, Authorization & Resilience Audit — Phase `A4.2` (`H7` Salary Components/Structures/Assignments, Statutory Rules, Payroll Periods, Run Execution/Submit/Finalisation SoD & MFA, Concurrent Finalisation/Execute Locking, PDF Payslip Authorization, `FMS` Event Ingestion & Projections, and Payroll/Compensation UI Role Gating).

## TDD Verification Checklist

- [x] **`FMS` Event Ingestion Tenant & Entity Validation (`payroll.py`, `fms_handoff.py`):**
  - `POST /api/v1/payroll/fms-events` passes authenticated `caller`, enforces `apply_caller_rls_context`, rejects cross-tenant `payload.company_id` (`403 OUT_OF_SCOPE`), validates `SalaryPaymentCompleted.payroll_run_id` belongs to `caller.company_id` (`404`), and validates `ExpenseApproved.employee_id` belongs to `caller.company_id` (`404` / `422`).
- [x] **`FMS` Projections Branch ABAC Fail-Closed (`fms_handoff.py`):**
  - Branch-scoped roles (`ASSOCIATE_FINANCE_OFFICER`, `BRANCH_MANAGER`) fail closed (`403 OUT_OF_SCOPE`) when `assigned_branch_ids` is empty or when querying another `?branch_id=`.
- [x] **Cross-Tenant Master Validation, SoD Locking & Schema Integrity (`structures.py`, `runs.py`, `calculator.py`, `schemas/payroll.py`):**
  - `create_salary_structure` validates all `component_id`s belong to `caller.company_id` (`404`).
  - `assign_employee_salary` validates `salary_structure_id` belongs to `caller.company_id` (`404`) and serializes concurrent active-salary closure cleanly (`FOR UPDATE` + flush).
  - `StatutoryRuleCreate` rejects `valid_until < valid_from` (`422`).
  - `execute_payroll_run`, `submit_payroll_run`, and `finalise_payroll_run` lock `HrPayrollPeriods` / `HrPayrollRuns` rows (`FOR UPDATE`), preventing duplicate `REGULAR` run `500`s and concurrent double-finalise `UniqueViolationError` (`409`).
  - `create_payroll_export` rejects cross-company blob references (`403`).
- [x] **Frontend Payroll & Compensation Permission Gating (`Payroll.tsx`, `Compensation.tsx`):**
  - `Payroll.tsx` (`canProcess`) and `Compensation.tsx` (`canConfigure`) gate strictly on explicit `payroll.*` permissions instead of broad `me.user.role === 'hr'`, preventing `HR_ADMIN`/`LEGAL_ADMIN` from firing unauthorized `403` payroll queries.
- [x] **Full Verification Gates:**
  - Backend: `check_coding_standards.py` (`0` violations), `ruff check .` (clean), `mypy app scripts` (`151` source files clean), `uv run pytest -v` (`297 passed in 74.88s`).
  - Frontend: `npm run lint` (`0` new violations), `npm run typecheck`, `npm run build`, `npm test` (`29` files / `71 passed in 27.79s`).
