# 0016 — Fail-Closed Talent/Lifecycle ABAC, Candidate/Template Tenant Scoping & F&F State Guards

- **Status:** accepted
- **Date:** 2026-12-27
- **Deciders:** HRMS Platform Architecture & Security Audit Team
- **Audit Scope:** Audit Module `A3`, Phase `A3.1` (`H3` Talent/Onboarding & `H4` Lifecycle/Separations)

## Context

The `Phase A3.1` audit of Modules `H3` and `H4` identified five authorization, tenant-isolation, and state-machine defects:

1. **Cross-Tenant Candidate & Template Leakage (`offer_queries.py`, `onboarding_queries.py`, `requisitions.py`):** `GET /api/v1/talent/candidates` returned candidates globally across all companies; `GET /api/v1/onboarding/templates` exposed tenant-created global templates across companies; and `create_requisition` did not verify `payload.department_id` inside `caller.company_id` + `payload.branch_id`.
2. **Fail-Open Empty/Subtree ABAC Filters (`requisitions.py`, `offer_queries.py`, `events.py`, `separations.py`):** `list_requisitions`, `list_applications`, `list_lifecycle_events`, and `list_separations` conditioned branch filtering on `if caller.assigned_branch_ids`, failing **open** to all company records when `assigned_branch_ids` was empty or when a `DEPARTMENT_HEAD` / `DEPARTMENT_MANAGER` held `department_subtree_ids` without branch IDs. `list_interviews` and `list_offers` lacked requisition-level branch/department ABAC altogether.
3. **Separation Get & Lifecycle Step Scope Alignment (`api/v1/lifecycle.py`, `separations.py`):** `get_separation` lacked employee-branch ABAC, while `GET /lifecycle/separations/{separation_id}` and `POST /lifecycle/events/{id}/approvals/{step_no}` had router PDP guards that rejected valid `BRANCH_MANAGER` and `DEPARTMENT_HEAD` callers with `OUT_OF_SCOPE` because target scope IDs weren't forwarded.
4. **Cross-Tenant Mover Reference Injection (`transfers.py`):** `apply_lifecycle_event` did not validate `to_values` `branch_id`, `designation_id`, `department_id`, or `manager_employee_id` against `caller.company_id`.
5. **Lifecycle & F&F Transition Gaps (`events.py`, `separations.py`):** `decide_lifecycle_step` did not verify `event_status == "PENDING_APPROVAL"`, and `update_fnf_status` allowed marking F&F `PAID` before leaver exit clearance or reverting `PAID` back to `CALCULATED`.

## Decision

1. **Centralized Fail-Closed ABAC Helpers (`requisitions.py`, `events.py`):** Standardize `apply_requisition_abac_scope` and `apply_lifecycle_employee_abac` using explicit company-wide role sets (`HR_ADMIN`, `COO`, `CEO`, etc.) and SQLAlchemy `false()` fallback whenever scoped caller attributes (`assigned_branch_ids`, `department_subtree_ids`, `team_ids`) are empty.
2. **Candidate & Global Template Company Scoping:** Restrict `list_candidates` to candidates with applications in `caller.company_id` or created by a company/caller user ID, and scope tenant-created global `HrChecklistTemplates` while preserving unowned seeded system templates (`created_by_user_id IS NULL`).
3. **Service-Layer Separation ABAC & Scoped Step Approval:** Delegate `GET /lifecycle/separations/{separation_id}` ABAC to `separations.get_separation` (`assert_any_role_permission` + `enforce_employee_access` with primary assignment), and enable `scope_from_caller=True` on `GET /lifecycle/events` and `POST /lifecycle/events/{id}/approvals/{step_no}`.
4. **Strict FK & State Guards + Caller RLS:** Enforce `_validate_mover_target_refs`, `_validate_requisition_refs`, `PENDING_APPROVAL` check on `decide_lifecycle_step`, `ON_NOTICE`/`PAID` state guards on `update_fnf_status`, and `apply_caller_rls_context` across all H3/H4 service entry points.

## Consequences

- `DEPARTMENT_HEAD` and `BRANCH_MANAGER` callers see and act strictly within their assigned subtree/branch boundaries while failing closed when unscoped (`[]` / `403`).
- Connector failures (`SharedCore`, `CRMS`) remain isolated post-commit without corrupting lifecycle DB state or `hr_outbox_events`.
- Verified via [`test_audit_a3_1_h3_talent_h4_lifecycle.py`](../../backend-fastapi/tests/test_audit_a3_1_h3_talent_h4_lifecycle.py) and full backend regression (`289 passed`, `151` mypy files clean, `0` coding-standard violations).
