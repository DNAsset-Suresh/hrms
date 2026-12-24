# Feature Doc, Plan & Verification Checklist — Module `H11`: HR Reporting & Audited Exports (`TG-08`)

> **Baseline Reference:** [.agents/skills/coding-standards/SKILL.md](file:///c:/Users/DELL/Downloads/HRMS/.agents/skills/coding-standards/SKILL.md)  
> **Skills Applied:** `coding-standards`, `sdlc-requirements`, `sdlc-api-and-pdp`, `sdlc-mcp-tools`, `sdlc-test-and-release`  
> **Traceability:** `REQ-HR-050`–`052` · `HR-FSD-032` · `HR-SCR-16` · `Module H11 (2 tables)`  
> **Release Scope:** `HR R1` Baseline (completes `HR R1` Foundation) / `HR R3` Advanced

---

## 1. Submodule Breakdown & Traceability

| Submodule | Tables | Requirements & Acceptance Criteria |
| --- | --- | --- |
| **11.1 Scoped Dashboards & Small-Group Suppression** | `hr_reporting_projection` | `REQ-HR-050`, `051` (`HR-FSD-032`): Date range `<= 366 days`; allowlisted dimensions (`company`, `branch`, `department`, `designation`, `employment_type`); scope-filtered by role; consolidated views suppress slices with `group_size < 5`; payroll cost metrics gated to `CFO`/`FINANCIAL_ADMIN`. |
| **11.2 Purpose-Logged Exports** | `hr_export_jobs` | `REQ-HR-052` (`HR-FSD-032`): `CSV`/`XLSX` export jobs require stated `purpose`; masked by default (`is_unmasked = False`); unmasked export requires elevated permission + MFA; sets `expires_at` and emits `ExportCompleted` (IDs/status only). |
| **11.3 MCP Reporting Tool** | `app/mcp/tools_reporting.py` | Expose `reporting_get_workforce_metrics` via `execute_pdp_guarded_tool(..., channel='AI')` enforcing `<= 366 days` and `group_size >= 5`. |

---

## 2. Implementation Plan

1. **PDP Catalogue Update (`app/pdp/catalogue.py`):** Grant `HR_ADMIN` `hr.dashboard.view` and `report.export.unmasked` (still `RESTRICTED_PAYROLL` denied).
2. **Schemas (`app/schemas/reporting.py`):**
   - `ReportingQueryRequest` validating `to_date >= from_date` and `(to_date - from_date).days <= 366`, allowlisted `dimensions`, and metric codes (`HEADCOUNT`, `JOINERS`, `LEAVERS`, `ATTRITION`, `VACANCIES`, `ATTENDANCE_EXCEPTIONS`, `LEAVE_UTILISATION`, `OVERTIME`, `PAYROLL_COST`, `EXPENSE_TOTAL`).
   - `ReportingResponse` returning visible slices + `suppressed_slice_count`.
   - `ExportJobCreate` (`CSV`/`XLSX`, mandatory `purpose`, `is_unmasked`) & `ExportJobOut`.
3. **Service (`app/services/reporting.py`):**
   - Pure `filter_and_suppress_projections(rows, *, consolidated, branch_scope, allow_payroll_metrics)` returning visible projections and count of suppressed `< 5` rows.
   - `query_workforce_metrics` & `create_export_job` (enforces elevated PDP + MFA for `is_unmasked=True`, sets `expires_at`, emits `ExportCompleted`).
4. **Router (`app/api/v1/reports.py`), MCP (`app/mcp/tools_reporting.py`) & Tests (`tests/test_h11_reporting.py`).**

---

## 3. Verification Checklist

### Code Quality (`coding-standards`)
- [x] Pure suppression/filtering logic (`filter_and_suppress_projections`) isolated from DB I/O.
- [x] Allowlist constants (`AllowedDimension`, `PAYROLL_METRICS`) replace ad-hoc conditionals.

### Functional & Security (`sdlc-requirements`, `sdlc-api-and-pdp`, `sdlc-mcp-tools`)
- [x] Date range `> 366` days and unallowlisted dimensions are rejected (`422`).
- [x] Consolidated queries suppress every projection row with `group_size < 5`.
- [x] `PAYROLL_COST` metrics are hidden/denied for `COO`, `CTO`, `HR_ADMIN`, `BRANCH_MANAGER`, `AFO`.
- [x] Export jobs reject empty `purpose`; `is_unmasked=True` requires elevated permission + MFA; `expires_at` is set; `ExportCompleted` event carries IDs/status only.
- [x] Static verification passes and `tests/test_h11_reporting.py` authored for Python 3.11+ execution.
