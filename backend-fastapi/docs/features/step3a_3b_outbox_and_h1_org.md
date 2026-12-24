# Feature Doc, Plan & Verification Checklist — Feature 3A (Outbox) & Feature 3B (`H1` Organisation Structure)

> **Skills Applied:** `coding-standards`, `sdlc-requirements`, `sdlc-api-and-pdp`, `sdlc-test-and-release`  
> **Traceability:** `REQ-HR-001`–`007`, `REQ-HR-041` · `HR-FSD-001`–`006` · `HR-SCR-01`–`03` · `Integration Principle 2` (`Flows #10, #21, #22`)  
> **Release Scope:** `HR R1` (`TG-03`)

---

## 1. Purpose & Requirements Traceability

| Requirement | Rule / Acceptance Criteria |
| --- | --- |
| `REQ-HR-001` (`HR-FSD-001`) | Legal companies (`hr_companies`) and HO/Branches (`hr_branches`) mapped 1:1 to shared `office_id`; max 1 `is_head_office = true` per company; block branch closure while active employees are assigned. |
| `REQ-HR-002` (`HR-FSD-002`) | Reusable department trees (`hr_departments`) with `depth <= 6`, cycle rejection, and closure blocked if active employees/positions remain; lean small branches require no empty placeholder departments/roles. |
| `REQ-HR-003` (`HR-FSD-003`) | `hr_designations` store organisational titles only (`23` v1 roles) and **never** grant system access permissions. |
| `REQ-HR-004` (`HR-FSD-003`) | Budgeted `hr_positions` (`VACANT`, `FILLED`, `FROZEN`, `CLOSED`); `FROZEN`/`CLOSED` positions cannot accept requisitions; `hr_grades` pay bands (`band_min`/`band_max`) are `RESTRICTED_PAYROLL`. |
| `REQ-HR-005` (`HR-FSD-004`) | Effective-dated `hr_reporting_lines`: 1 active `SOLID` manager (`employee_id <> manager_employee_id`, cycle-free, replacement required on removal); `DOTTED` lines require `purpose_code` (`FINANCE_POLICY`, `LEGAL_POLICY`, `INSPECTION_STANDARDS`, `OTHER`). |
| `REQ-HR-006` (`HR-FSD-005`) | Interactive org chart (`GET /api/v1/org/chart`) exposes directory fields only (name, designation, unit, manager), renders `SOLID` vs `DOTTED` edges distinctly, and filters by PDP scope. |
| `REQ-HR-007`, `041` (`HR-FSD-006`) | `hr_board_members` (`employee_id = NULL` allowed for non-employee directors), `hr_board_meetings`, and `hr_board_documents` (`sensitivity_class = BOARD`). |
| `Outbox` (`Integration Principle 2`) | Every domain mutation + `hr_outbox_events` record commits in one DB transaction; payloads contain IDs/status/timestamps only — never salary, medical, or statutory values. |

---

## 2. Implementation Plan

1. **PDP Multi-Action Dependency (`app/pdp/dependencies.py`):**
   - Add `require_any_pdp(actions, ...)` for read endpoints accessible to multiple role families (e.g., `/org/chart` for `org.performance.view`, `employee.directory.view`, `employee.view`, `org.configure`) without relaxing PDP evaluation or audit logging.
2. **Feature 3A — Transactional Outbox (`app/services/outbox.py`):**
   - Pure payload sanitizer (`sanitize_event_payload`) stripping restricted keys (`annual_ctc`, `salary`, `band_min`, `band_max`, `pan`, `uan`, `esic`, `medical`, `account_number`).
   - `enqueue_outbox_event(...)` appending `HrOutboxEvent` to the active `AsyncSession` before commit.
3. **Feature 3B — `H1` Organisation & Board (`app/schemas/org.py`, `app/services/org.py`, `app/api/v1/org.py`, `app/api/v1/board.py`):**
   - Keep pure validation/graph helpers (`validate_department_depth_and_cycle`, `validate_reporting_line_graph`, `build_org_chart`) decoupled from SQLAlchemy where possible so both pure unit tests and async DB tests run cleanly.
   - Register routers in `app/api/v1/__init__.py`.
4. **Tests (`tests/test_outbox_and_org.py`):**
   - Verify outbox payload sanitization, department depth/cycle guards, branch closure guard, solid/dotted reporting rules, frozen position guard, grade pay-band masking, and Board non-employee support.

---

## 3. Verification Checklist

### Code Quality (`coding-standards`)
- [x] Small single-purpose service functions with early returns and shallow nesting.
- [x] Pure graph validation helpers reused across create/update flows (zero duplicated cycle logic).
- [x] Strict Pydantic v2 validation (`Literal` enums, bounded lengths, `band_max >= band_min`).

### Functional & Security (`sdlc-requirements`, `sdlc-api-and-pdp`, `sdlc-test-and-release`)
- [x] Outbox sanitizer strips salary/statutory/medical fields before persisting `hr_outbox_events`.
- [x] Creating a second `is_head_office = true` branch in a company raises `ConflictError`.
- [x] Branch closure with active `hr_employee_assignments` raises `ConflictError`.
- [x] Department tree rejects `depth > 6` and cycles; small branch works with zero departments.
- [x] Designation creation writes zero `shared: user_roles` / `hr_role_mappings`.
- [x] `hr_grades` `band_min`/`band_max` omitted for callers without `RESTRICTED_PAYROLL` access.
- [x] `DOTTED` reporting line without `purpose_code` rejected; `SOLID` self-link, cycle, or removal without replacement rejected.
- [x] Non-employee Board members (`employee_id = None`) supported; Board documents fixed to `BOARD` class.
- [x] Static file/quality verification passed; `pytest` unit suite authored for local Python 3.11+ execution.
