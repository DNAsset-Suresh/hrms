# 0020 — Performance SOP Tenant Isolation, Goals/KPI ABAC, Reporting Consolidation & CSV Safety

- **Status:** accepted
- **Date:** 2026-12-27
- **Deciders:** HRMS Platform Architecture & Security Audit Team
- **Audit Scope:** Audit Module `A5`, Phase `A5.1` (`H9` Performance & `H11` Reporting)

## Context

Enterprise security, ABAC, and anonymity auditing of `H9` Performance (`kpis_sops.py`, `goals_reviews.py`) and `H11` Reporting (`reports.py`, `tools_reporting.py`, `projections.py`, `refresh_exports.py`, `format.ts`, `Analytics.tsx`, `TeamReports.tsx`, `Performance.tsx`) surfaced six gaps:

1. **Cross-Tenant SOP Leakage (`HrSopPublications`):** `publish_sop`, `acknowledge_sop`, and `list_pending_sops_for_employee` lacked company ownership enforcement, allowing employees in Company B to see and acknowledge Company A's SOP publications.
2. **Goal IDOR & Subtree ABAC Gaps:** `set_employee_cycle_goals` allowed `review.self`-only employees to overwrite other employees' goals, `initiate_review_cycle` and `set_employee_cycle_goals` skipped manager branch/department checks, `list_kpis` failed open when `DEPARTMENT_HEAD.department_subtree_ids` was empty, and `record_kpi_result` omitted KPI department subtree checks.
3. **Board Consolidated Reporting Sensitivity & Granular Export Bypass:** `/reports/executive-summary`, `/reports/metrics`, `/reports/exports` (and matching MCP tools) used `sensitivity_class="INTERNAL"`—blocking `BOARD_CHAIRPERSON`/`BOARD_MEMBER` (`PUBLIC_DIRECTORY`/`BOARD`) from consolidated reporting—while `executive-summary` (`department_id`) and `create_export_job` (`dimensions`) bypassed `assert_dimensions_permitted_for_caller`, and `BRANCH_MANAGER` failed open on empty `assigned_branch_ids`.
4. **Cross-Tenant Export Listing & Expiry:** `create_export_job` omitted `"company_id"` in `filters_json`, and `POST /reports/exports/expire-stale` expired stale export jobs across all tenants.
5. **Client-Side CSV Formula Injection:** `exportBreakdownCsv` (`Analytics.tsx`) and `exportTeamCsv` (`TeamReports.tsx`) quoted cells without neutralizing leading `=`, `+`, `-`, `@`, `\t`, or `\r`.
6. **Over-Broad Performance UI Gate:** `Performance.tsx` granted `canManage` via `me.user.role === 'hr'`, exposing KPI/SOP/calibration controls to non-HR executives such as `CFO`.

## Decision

1. Embed `"company_id"` into SOP `audience_json` on `publish_sop`, isolate `acknowledge_sop` (`404`) and `list_pending_sops_for_employee` by company, enforce `_assert_goal_review_target_abac`, fail closed on empty `DEPARTMENT_HEAD` subtrees, and bind PG19 RLS across H9 services.
2. Align non-payroll consolidated reporting routes and MCP tools on `PUBLIC_DIRECTORY` + `aggregation_level="consolidated"` (while retaining `RESTRICTED_PAYROLL` checks for `PAYROLL_COST`), block Board `department_id`/`dimensions` granular slices (`403 OUT_OF_SCOPE`), share `_resolve_reporting_branch_scope` across `query_workforce_metrics` and `get_executive_summary`, stamp `"company_id"` in `HrExportJobs.filters_json`, and scope API `/exports/expire-stale` to `caller.company_id`.
3. Extract `sanitizeCsvCell` in `frontend/src/services/format.ts` for client CSV exports and restrict `Performance.tsx` `canManage` to explicit `performance.*`/`kpi.*`/`review.manage`/`operational.kpi.manage`/`sop.publish` permissions.

## Consequences

- Cross-tenant SOP/export exposure, goal IDOR, Board granular export bypasses, client CSV formula injection, and unauthorized Performance management UI controls are eliminated.
- Verified via [`test_audit_a5_1_h9_h11_perf_reporting.py`](../../backend-fastapi/tests/test_audit_a5_1_h9_h11_perf_reporting.py) (`299 passed` backend, `0` coding-standards violations, `ruff` clean, `mypy` `151` files clean) and [`a5Phase1ReportingCsvAndPerfUiAudit.test.tsx`](../../frontend/src/test/a5Phase1ReportingCsvAndPerfUiAudit.test.tsx) (`30` Vitest files / `73 passed`, `lint`/`typecheck`/`build` clean).
