# Module H7 — Payroll, Statutory Calculation, SoD Finalisation & BTP FMS Boundary (`step9_h7_payroll_and_fms_boundary`)

- **Release:** `HR R2 — Pay and Exit`
- **Source Traceability:** `HR-FR-030`, `HR-FR-031`, `HR-FR-032`, `HR-FR-033`, `HR-FR-034`, `HR-FR-035` *(boundary)*, `HR-FR-036` *(boundary)*; `HR-FSD-023`, `HR-FSD-024`, `HR-FSD-025`, `HR-FSD-026` *(FMS stub)*, `HR-FSD-027` *(FMS stub)*; `HR-SCR-11`, `HR-SCR-12 (FMS-SCR-09)`; Integration Flows `#19`, `#20`, `#21`, `#23`
- **DB Tables (`h7_payroll` + `outbox`):** `hr_salary_components`, `hr_salary_structures`, `hr_salary_structure_components`, `hr_employee_salaries`, `hr_statutory_rules`, `hr_payroll_periods`, `hr_payroll_runs`, `hr_payroll_results`, `hr_payroll_result_lines`, `hr_payslips`, `hr_payroll_exports`, `hr_outbox_events`, `hr_inbox_events`

## Submodule Breakdown

### Submodule 7.1 — Salary Structures, Compensation & Effective-Dated Statutory Rules (`HR-FSD-023`, `HR-FR-032`)
- Configures earnings, deductions, employer contributions, and reimbursements (`HrSalaryComponents`), effective-dated structures (`HrSalaryStructures` + `HrSalaryStructureComponents`), and non-negative `NUMERIC(18,2)` `HrEmployeeSalaries` (`RESTRICTED_PAYROLL`) with SoD (`approved_by_user_id != created_by_user_id`).
- Closes prior `HrEmployeeSalaries` via `valid_until` and emits `SalaryAssigned` (IDs/status only — zero salary amounts).
- Configures `HrStatutoryRules` (`PF`, `ESI`, `PT`, `TDS`, `LWF`) with `reviewed_by` adviser reference and implements pure Decimal statutory calculators in `app/services/statutory.py` returning `(amount, calculation_basis)`.

### Submodule 7.2 — Payroll Periods, Run Calculation & Variance Review (`HR-FSD-024`)
- Creates company payroll periods (`HrPayrollPeriods`).
- `execute_payroll_run`: enforces 1 non-cancelled `REGULAR` run per period (`OFF_CYCLE` and `FNF` allowed alongside), collects locked attendance, approved LOP leave (`hr_leave_requests`), active compensation (`hr_employee_salaries`), arrears flags (`hr_lifecycle_events`), and queued FMS `ExpenseApproved` reimbursements (`hr_inbox_events`), computes gross-to-net + statutory deductions, stores `HrPayrollResultLines.calculation_basis`, and flags variance (`>= 10%` default threshold) requiring `variance_note`.
- `submit_payroll_run`: blocks submission on calculation errors or unexplained variance; emits `PayrollSubmitted`.

### Submodule 7.3 — SoD Finalisation, Payslips, Manual Export & BTP FMS Boundary (`HR-FSD-025`, `Flows #19–#20`, `HR-FR-035–036`)
- `finalise_payroll_run`: requires `payroll.finalize` (`FINANCIAL_ADMIN` or `CFO`), verified step-up MFA, and `finalised_by_user_id != prepared_by_user_id` (`SOD_VIOLATION`); explicitly blocks `HR_ADMIN`, `BRANCH_MANAGER`, `ASSOCIATE_FINANCE_OFFICER`; generates `HrPayslips`, locks `REGULAR` period (`LOCKED`), updates `FNF` separations `fnf_status="CALCULATED"`, and emits `PayrollFinalised` + `PayslipPublished` (IDs/status only).
- `get_run_results_for_fms` (`GET /api/v1/payroll/runs/{id}/results`): returns net-pay lines + tokenised bank references (`account_token`, `account_last4`, `ifsc_code`) for BTP FMS salary batching (zero raw bank numbers or corporate credentials).
- `create_payroll_export`: persists SHA-256 checksum manual fallback (`BANK_FILE`, `JOURNAL`, `STATUTORY_RETURN`).
- `ingest_fms_event` (`POST /api/v1/payroll/fms-events`): idempotently handles `SalaryPaymentCompleted` (marks `FNF` separation `PAID`/`CLOSED`, emits payslip-paid notification trigger) and `ExpenseApproved` (`HR-FR-035` boundary — never persists expense claims in HRMS DB).
- `get_fms_boundary_projections` (`GET /api/v1/payroll/fms-projections`): supplies employee/manager/bank-token and AFO branch-scope projections for BTP FMS (`HR-FR-035–036`, `HR-SCR-12` -> `FMS-SCR-09`).

### Submodule 7.4 — Guardrailed Payroll MCP Tools
- Populates `payroll_list_branch_salaries` (`payroll.view`, `RESTRICTED_PAYROLL`, branch-scoped) and adds `payroll_get_my_payslips` (`payslip.self`, self-scoped) and `payroll_get_run_summary` (`payroll.view`, `RESTRICTED_PAYROLL`) in `app/mcp/tools_payroll.py`, while `payroll_finalize_run` stays blocked (`HIGH_IMPACT_ACTION`).

## Verification Checklist
- [x] Submodule 7.1: `HrEmployeeSalaries` rejects negative CTC & self-approval (`SOD_VIOLATION`); `statutory.py` computes PF, ESI, PT, TDS, LWF with `Decimal` and returns `calculation_basis`.
- [x] Submodule 7.2: Duplicate non-cancelled `REGULAR` run blocked; missing `variance_note` above threshold blocks submission; `calculation_basis` saved on lines.
- [x] Submodule 7.3: Self-finalisation blocked (`SOD_VIOLATION`); `HR_ADMIN`, `BRANCH_MANAGER`, `ASSOCIATE_FINANCE_OFFICER` denied finalisation; missing MFA denied; `PayrollFinalised` & `PayslipPublished` contain IDs/status only; FMS boundary events deduplicated in `hr_inbox_events` with zero HRMS expense tables.
- [x] Submodule 7.4: Payroll MCP tools enforce PDP (`channel='AI'`), `RESTRICTED_PAYROLL`, and `HIGH_IMPACT_ACTION` block on `payroll.finalize`.
- [x] Coding standards: zero `print()` or bare `except:`, shallow nesting, named constants, parameterized queries, and PII-stripped outbox payloads.
- [ ] Runtime `pytest` / `ruff` / `mypy` execution pending host Python/Docker availability.
