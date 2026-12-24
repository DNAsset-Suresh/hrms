# Module H9 — Performance, KPIs, SOP Publications & Multi-Line Appraisals (`step11_h9_performance_kpis_and_sops`)

- **Release:** `HR R3 — Performance and AI`
- **Source Traceability:** `HR-FR-037`, `HR-FR-038`; `HR-FSD-028`; `HR-SCR-13`
- **DB Tables (`h9_performance` + `outbox`):** `hr_kpis`, `hr_kpi_results`, `hr_sop_publications`, `hr_sop_acknowledgements`, `hr_goals`, `hr_reviews`, `hr_reporting_lines`, `hr_outbox_events`

## Submodule Breakdown

### Submodule 9.1 — Scoped KPIs, Results & SOP Acknowledgements (`HR-FR-037`)
- COO and scoped Department Heads (`DEPARTMENT_HEAD` restricted to `department_subtree_ids`) define `HrKpis` and record `HrKpiResults` (`MANUAL`, `SALES_PLATFORM`, `CRMS`).
- Publishes `HrSopPublications` with `audience_json` scoping; employees record timestamped `HrSopAcknowledgements` enforcing unique `(sop_publication_id, employee_id)`.
- Computes overdue / upcoming SOP acknowledgement reminders (`acknowledge_by`) and emits IDs-only notification events.

### Submodule 9.2 — 100%-Weight Goals & Dual-Reporting Review Cycle (`HR-FR-038`)
- `replace_employee_cycle_goals` enforces `SUM(weight_pct) == 100.00` (`GOAL_TOTAL_WEIGHT_PCT`).
- `initiate_review_cycle_for_employee` automatically generates `SELF`, `SOLID_MANAGER`, `DOTTED_MANAGER` (for dual-reporting officers from active `HrReportingLines`), and `HR` calibration review entries.
- Strictly enforces review visibility/editability so only the employee (for own shared/self review), assigned solid/dotted reviewers, and `HR_ADMIN` access review content; emits IDs-only `ReviewCompleted` outbox event on `CALIBRATED` / `SHARED`.

### Submodule 9.3 — Performance APIs & Guardrailed MCP Tools
- REST endpoints mounted under `/api/v1/performance` (`HR-SCR-13`).
- MCP tools in `app/mcp/tools_performance.py`: `performance_list_kpis` and `performance_get_my_reviews` (`channel='AI'` PDP enforced).

## Verification Checklist
- [x] Submodule 9.1: Department Head KPI outside `department_subtree_ids` denied (`OUT_OF_SCOPE`); duplicate SOP acknowledgement raises `ConflictError`.
- [x] Submodule 9.2: Goal weights not summing to `100.00` rejected; dual-reporting officer automatically receives `DOTTED_MANAGER` review step; unrelated managers denied access to review content.
- [x] Submodule 9.3: `ReviewCompleted` outbox event emits IDs/status only; REST router and MCP tools registered cleanly.
- [x] Coding standards: zero `print()` or bare `except:`, shallow nesting, named constants (`GOAL_TOTAL_WEIGHT_PCT`), parameterized SQLAlchemy queries.
- [ ] Runtime `pytest` / `ruff` / `mypy` execution pending host Python/Docker availability.
