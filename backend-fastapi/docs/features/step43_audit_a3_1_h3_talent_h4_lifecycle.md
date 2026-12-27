# Step 43 — Audit Module A3, Phase A3.1: H3 Talent/Onboarding & H4 Lifecycle/Separations Audit

**Scope:** Enterprise API, Authorization & Resilience Audit — Phase A3.1 (`H3` Requisitions, Candidates, Offers, Onboarding Checklists, Joiner Activation, Probation; `H4` Lifecycle Transfers/Promotions, Separations, <=1h Leaver Revocation, F&F Settlement & Connector Outage Resilience).

## TDD Verification Checklist

- [x] **H3 Tenant & ABAC Scope (`offer_queries.py`, `onboarding_queries.py`, `requisitions.py`):**
  - `GET /api/v1/talent/candidates` scopes candidates to caller's company (via applications in company or creator identity inside company), never leaking another tenant's candidates.
  - `GET /api/v1/onboarding/templates` isolates tenant-created global templates (`branch_id=None, designation_id=None`) per company.
  - `POST /api/v1/talent/requisitions` validates `department_id` belongs to `caller.company_id` and `branch_id`.
  - `list_requisitions`, `list_applications`, `list_interviews`, and `list_offers` fail closed (`[]`) for non-company-wide roles when `assigned_branch_ids` is empty.
- [x] **H4 Cross-Branch IDOR & Fail-Open Prevention (`separations.py`, `events.py`):**
  - `GET /api/v1/lifecycle/separations/{separation_id}` enforces branch ABAC (`403 OUT_OF_SCOPE` when `BRANCH_MANAGER` targets another branch in the same company).
  - `list_separations` and `list_lifecycle_events` fail closed (`[]`) for non-HR/COO roles with empty `assigned_branch_ids`.
  - `decide_lifecycle_step` rejects decisions when `event.event_status != "PENDING_APPROVAL"` (`409`).
- [x] **H4 Mover FK Validation, F&F State Machine & Outage Resilience (`transfers.py`, `separations.py`):**
  - `apply_lifecycle_event` validates `to_values` target `branch_id`, `designation_id`, `department_id`, and `manager_employee_id` belong to `caller.company_id` (`404` otherwise).
  - `update_fnf_status` blocks marking `PAID` before separation exit clearance (`ON_NOTICE`) and blocks downgrading from `PAID` (`409`).
  - RLS context applied consistently on H3/H4 writes; peer connector outage during `execute_leaver_exit` / `activate_joiner` commits DB & outbox cleanly without corruption.
- [x] **Full Verification Gates:**
  - `python scripts/check_coding_standards.py` (`0` violations), `ruff check .` (clean), `mypy app scripts` (`0` issues across `151` files), and full `uv run pytest -v` (`289 passed in 69.46s`) pass cleanly (`ADR-0016` recorded).
