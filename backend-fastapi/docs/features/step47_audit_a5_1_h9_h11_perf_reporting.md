# Step 47 — Audit Module A5, Phase A5.1: H9 Performance & H11 Reporting Anonymity, Export Safety & ABAC Audit

**Scope:** Enterprise API, Authorization & Resilience Audit — Phase `A5.1` (`H9` KPIs, SOP Publications/Acknowledgements, Cycle Goals & Dual-Reporting Reviews; `H11` Reporting Projections, `group_size >= 5` Small-Cell Suppression, Board Granular Export/Dimension Guards, Branch Fail-Closed ABAC, Multi-Tenant Export Expiry, and Frontend CSV Formula Neutralization / Performance Permission Gating).

## TDD Verification Checklist

- [x] **H9 SOP Multi-Tenant Isolation & Goals/KPI ABAC (`kpis_sops.py`, `goals_reviews.py`):**
  - `publish_sop` tags `company_id` in `audience_json`; `acknowledge_sop` and `list_pending_sops_for_employee` isolate SOPs by `caller.company_id` (`404` cross-company acknowledge, `[]` cross-company pending list).
  - `set_employee_cycle_goals` rejects `EMPLOYEE` (`review.self` only) modifying another employee's goals (`403 OUT_OF_SCOPE`), and both `set_employee_cycle_goals` and `initiate_review_cycle` enforce department/branch ABAC for scoped managers.
  - `list_kpis` fails closed (`[]`) when `DEPARTMENT_HEAD` has empty `department_subtree_ids`, and `record_kpi_result` validates `kpi.owner_department_id` subtree ownership (`403 OUT_OF_SCOPE`).
- [x] **H11 Consolidation Anonymity, Fail-Closed Branch ABAC & Export Tenant Isolation (`reports.py`, `projections.py`, `refresh_exports.py`):**
  - `get_executive_summary` blocks Board `department_id` granular queries (`403 OUT_OF_SCOPE`) and fails closed (`403 OUT_OF_SCOPE`) for branch-scoped managers with empty or mismatched `branch_id`; `query_workforce_metrics` rejects out-of-scope explicit `branch_id`.
  - `create_export_job` enforces `assert_dimensions_permitted_for_caller`, stamps `"company_id"` in `filters_json`, and `list_export_jobs` prevents cross-tenant leakage.
  - `expire_stale_export_jobs_route` scopes API expiry requests to `caller.company_id` so one tenant cannot mutate another tenant's export jobs.
- [x] **Frontend CSV Formula Injection Neutralization & Performance UI Gating (`format.ts`, `Analytics.tsx`, `TeamReports.tsx`, `Performance.tsx`):**
  - Shared `sanitizeCsvCell` neutralizes `=`, `+`, `-`, `@`, `\t`, `\r` prefixes in `Analytics.tsx` and `TeamReports.tsx` exports.
  - `Performance.tsx` (`canManage`) derives strictly from explicit permissions (`performance.manage`, `kpi.manage`, `review.manage`, `employee.lifecycle.manage`, `operational.kpi.manage`, `sop.publish`) without over-broad `me.user.role === 'hr'`.
- [x] **Full Verification Gates:**
  - Backend: `check_coding_standards.py` (`0` violations), `ruff check .` (clean), `mypy app scripts` (`151` source files clean), `uv run pytest -v` (`299 passed in 84.88s`).
  - Frontend: `npm run lint` (`0` new violations), `npm run typecheck`, `npm run build`, `npm test` (`30` files / `73 passed in 39.95s`).
