# Module H4 — Lifecycle Movers, Offboarding & <=1h Leaver Automation (`step8_h4_lifecycle_and_offboarding`)

- **Release:** `HR R2 — Pay and Exit`
- **Source Traceability:** `HR-FR-018`, `HR-FR-019`, `HR-FR-020`, `HR-FR-021`, `HR-FR-063`; `HR-FSD-015`, `HR-FSD-016`; `HR-SCR-07`, `HR-SCR-08`; Integration Flows `#5`, `#10`, `#21`, `#22`, `#24`
- **DB Tables (`h4_lifecycle` + cross-module links):** `hr_lifecycle_events`, `hr_separations`, `hr_access_provisioning_requests`, `hr_employee_assignments`, `hr_reporting_lines`, `hr_checklists`, `hr_checklist_items`, `hr_approvals`, `hr_access_grants`, `hr_payroll_periods`, `hr_outbox_events`

## Submodule Breakdown

### Submodule 4.1 — Effective-Dated Lifecycle Movers & Mover Access (`HR-FSD-015`)
- Records `TRANSFER`, `PROMOTION`, `DESIGNATION_CHANGE`, `GRADE_CHANGE`, `MANAGER_CHANGE`, `CONFIRMATION`, and `PROBATION_EXTENSION` in `hr_lifecycle_events`.
- Snapshots existing `HrEmployeeAssignments` and `SOLID` `HrReportingLines` into `from_values` rather than overwriting history.
- Checks `HrPayrollPeriods` (`FINALISED` / `LOCKED`): back-dated `effective_date` <= latest locked `period_end` is rejected unless an `HR_ADMIN` sets `hr_override=True` and flags `arrears_required=True` (`HR-FR-018`).
- Enforces Segregation of Duties (`approver_user_id != created_by_user_id`) via `HrApprovals`.
- On `apply_lifecycle_event`: closes prior primary assignment / solid reporting line (`valid_until`), inserts new effective-dated rows linked to `lifecycle_event_id`, rotates `DISTRICT`-scoped CRMS `HrAccessGrants`, creates `MOVER` `HrAccessProvisioningRequests` (`roles_to_remove` old branch/scope, `roles_to_add` new branch/scope), and emits `EmployeeAssignmentChanged` + `AccessProvisioningRequested` (+ `RoleRevoked`/`RoleGranted` if CRMS scope changed) in the same transaction.

### Submodule 4.2 — Separation, Offboarding Checklist & <=1h Leaver Automation (`HR-FSD-016`)
- `initiate_separation` validates notice/LWD dates (`last_working_day >= notice_date` except `DEATH`), writes `SEPARATION` `HrLifecycleEvents`, creates `HrSeparations` (`ON_NOTICE`, `fnf_status="PENDING"`), moves `HrEmployees.employee_status` to `ON_NOTICE`, and instantiates `OFFBOARDING` checklists from `HrChecklistTemplates` using the shared checklist helper.
- `execute_leaver_exit` checks offboarding clearance completion (unless overridden by `HR_ADMIN` or immediate `TERMINATION`/`DEATH`), computes the **<= 1 hour (`3600s`)** leaver revocation SLA against `exit_time`, transitions employee to `SEPARATED`, closes active assignments and reporting lines (`valid_until = last_working_day`), revokes all active `HrAccessGrants`, creates a `LEAVER` `HrAccessProvisioningRequests` (`disable_shared_user=True`), and emits sanitized IDs-only outbox events (`AccessProvisioningRequested`, `RoleRevoked`, and `EmployeeSeparated` with `crms_return_open_sourcing_records_to_district_manager=True`).
- `update_fnf_status` transitions `fnf_status` (`PENDING` -> `CALCULATED` -> `PAID`) and closes cleared separations (`CLEARED` -> `CLOSED`).

### Submodule 4.3 — Lifecycle APIs & Guardrailed MCP Tools
- REST endpoints mounted under `/api/v1/lifecycle` (`reports`/`lifecycle` PDP-enforced).
- MCP tools in `app/mcp/tools_lifecycle.py`:
  - `lifecycle_list_events`: ABAC-scoped lifecycle event inspection (`CONFIDENTIAL`).
  - `lifecycle_terminate_employee`: Always blocked via `HIGH_IMPACT_ACTION` (`employee.terminate`), directing caller to `HR-SCR-08`.

## Verification Checklist
- [x] Submodule 4.1: Back-dated event past locked payroll period blocked without `HR_ADMIN` `hr_override` and flags `arrears_required=True` when overridden.
- [x] Submodule 4.1: Self-approval blocked (`SOD_VIOLATION`); applying transfer closes old assignment/reporting line without mutating history and raises `MOVER` provisioning + `EmployeeAssignmentChanged`.
- [x] Submodule 4.2: Separation initiates `ON_NOTICE` state and `OFFBOARDING` checklist; `execute_leaver_exit` validates `<= 3600s` SLA, revokes active grants, emits `LEAVER` provisioning + `EmployeeSeparated` for CRMS record return.
- [x] Submodule 4.3: MCP `lifecycle_terminate_employee` returns `DENY` (`HIGH_IMPACT_ACTION`); REST routes registered in `api/v1/__init__.py`.
- [x] Coding standards: zero `print()` or bare `except:`, shallow nesting, named constants, parameterized SQLAlchemy queries, and PII-stripped outbox payloads.
- [ ] Runtime `pytest` / `ruff` / `mypy` execution pending host Python/Docker availability.
