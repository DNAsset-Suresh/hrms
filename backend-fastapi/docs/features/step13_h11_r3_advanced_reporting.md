# Module H11 (R3 Advanced) — Executive Analytics, Rollup Suppression & Export Expiry (`step13_h11_r3_advanced_reporting`)

- **Release:** `HR R3 — Performance and AI` (`Issue #17`)
- **Source Traceability:** `HR-FR-050`, `HR-FR-051`, `HR-FR-052`; `HR-FSD-032` (Advanced); `HR-SCR-16`
- **DB Tables (`h11_reporting` + cross-module sources):** `hr_reporting_projection`, `hr_export_jobs`, `hr_employees`, `hr_employee_assignments`, `hr_separations`, `hr_positions`, `hr_attendance_exceptions`, `hr_leave_requests`, `hr_payroll_results`, `hr_inbox_events`, `hr_outbox_events`

## Submodule Breakdown

### Submodule 11.4 — Live Projection Materialisation (`refresh_reporting_projections`)
- Computes and stores branch/company slice metrics into `hr_reporting_projection` from live domain tables:
  - `HEADCOUNT`, `JOINERS`, `LEAVERS`, `VACANCIES`, `ATTENDANCE_EXCEPTIONS`, `LEAVE_UTILISATION`, `PAYROLL_COST`, and `EXPENSE_TOTAL` (`hr_inbox_events` `ExpenseApproved`).
- Records accurate `group_size` per slice so downstream executive & Fabric/Power BI queries enforce small-cell protection.

### Submodule 11.5 — Combined-Filter Suppression, Domain Dimensions & Executive Summary
- Enforces domain-permitted dimensions (`BOARD_*` cannot slice granular `department`/`designation` dimensions; `CTO` denied `PAYROLL_COST` & `EXPENSE_TOTAL`; `COO` denied `PAYROLL_COST`).
- `aggregate_executive_metrics`: aggregates filtered slices per metric; when combined `branch_id`/`department_id` filters narrow `sum(group_size) < 5`, sets `suppressed=True` and withholds `total_value` (`None`).
- Adds `POST /api/v1/reports/executive-summary` (Fabric/Power BI read-only summary contract).

### Submodule 11.6 — Export Job Completion, Expiry Sweeper & Executive MCP Tool
- Adds `GET /api/v1/reports/exports` and `POST /api/v1/reports/exports/expire-stale` (`job_status = 'EXPIRED'` when `expires_at <= now()`).
- Adds `reporting_get_executive_summary` to `app/mcp/tools_reporting.py` (`channel='AI'`, `group_size >= 5`).

## Verification Checklist
- [x] Submodule 11.4: `refresh_reporting_projections` materialises cross-module `HEADCOUNT`..`EXPENSE_TOTAL` slices into `hr_reporting_projection`.
- [x] Submodule 11.5: Combined filters resulting in `sum(group_size) < 5` suppress metric totals (`suppressed=True`, `total_value=None`); `BOARD_MEMBER` denied granular `designation` dimension; `CTO` denied `EXPENSE_TOTAL`; `COO` denied `PAYROLL_COST`.
- [x] Submodule 11.6: Export expiry sweeper identifies and marks stale exports `EXPIRED`; `reporting_get_executive_summary` registered in MCP.
- [x] Coding standards: zero `print()` or bare `except:`, shallow nesting, named constants, parameterized SQLAlchemy queries.
- [ ] Runtime `pytest` / `ruff` / `mypy` execution pending host Python/Docker availability.
