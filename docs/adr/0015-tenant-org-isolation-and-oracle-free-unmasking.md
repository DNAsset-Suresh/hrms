# 0015 — Strict Tenant/Organisation Isolation, Oracle-Free Statutory Unmasking & Proxy Decision Ownership

- **Status:** accepted
- **Date:** 2026-12-27
- **Deciders:** HRMS Platform Architecture & Security Audit Team
- **Audit Scope:** Audit Module `A2`, Phase `A2.2` (`H1` Organisation & Board, `H2` Employees/Sensitive/Self-Service, `H10` Governance & AI Proxy, `H12` Districts/Franchises/CRMS)

## Context

End-to-end negative authorization and cross-tenant IDOR testing across Modules `H1`, `H2`, `H10`, and `H12` identified four cross-cutting security gaps:

1. **H1 Read/Write Tenant Override (`org.py`, `entities.py`, `positions.py`, `board.py`):** `GET /api/v1/org/companies` returned all tenants without company scoping; `GET /org/branches|designations|grades?company_id=...` honored arbitrary caller-supplied `company_id` query parameters; `POST` mutations across `entities.py`, `positions.py`, and `board.py` accepted cross-tenant `payload.company_id`, and `create_reporting_line` / `create_position` did not verify target references inside `caller.company_id`.
2. **H12 Franchise Organisation Isolation & Worker Location Branch ABAC (`districts.py`, `franchises.py`, `personas.py`):** `HrFranchises`, `FranchiseAgreements`, and `FranchiseTerritories` omitted resolution of `HrCompanies.organisation_id` from `caller.company_id`, enabling cross-organisation enumeration and state mutations. `PUT /districts/field-officers/{employee_id}/base-location` combined a router-level `require_any_pdp` without `branch_id` (blocking valid `BRANCH_MANAGER` callers) with missing employee-branch ABAC inside `upsert_worker_base_location`, and `_grant_employee_persona` lacked employee ABAC validation for non-admin callers on non-`DISTRICT` personas.
3. **H10 Governance AI Proxy Integrity (`governance.py`):** `POST /api/v1/governance/ai-interactions` accepted writes from inactive or roleless identities and allowed binding another user's `decision_id`.
4. **H2 Statutory Unmask Existence Oracle (`sensitive.py`):** `unmask_statutory_id` queried `hr_employee_statutory_ids` and raised `404` before verifying `hr.statutory.unmask` (`MFA + purpose`), leaking record presence (`404` vs `403`) and bypassing `hr_policy_decisions` `DENY` logging when absent. Write paths (`upsert_statutory_id`, `add_bank_account`, `register_employee_document`) also omitted `apply_caller_rls_context`.

## Decision

1. **Shared Company Scope Helper (`H1`):** Standardize `enforce_caller_company_scope(caller, target_company_id)` across `org.py`, `entities.py`, `positions.py`, and `board.py` (`403 TENANT_MISMATCH` on cross-company overrides), scope `GET /org/companies` strictly to `caller.company_id`, and assert company ownership for all reporting-line and position FK references.
2. **Organisation-Scoped Franchises & Service-Layer Worker Location ABAC (`H12`):** Resolve `caller_org_id` from `HrCompanies` in `franchises.py` across all franchise reads, status transitions, agreements, territories, and staff queries. Delegate `PUT /districts/field-officers/{employee_id}/base-location` authorization cleanly to `_authorize_worker_location_write` (`assert_any_role_permission` pre-query + `enforce_employee_access` with primary assignment branch), and enforce `enforce_employee_access` in `_grant_employee_persona` for non-admin callers.
3. **Active Role & Decision Ownership on AI Proxy Logs (`H10`):** Validate `caller.is_active`, active `ROLE_POLICIES` membership, and `HrPolicyDecisions.subject_user_id == caller.user_id` via `_assert_ai_interaction_caller_and_decision` in `governance.py`.
4. **Oracle-Free Pre-Check & Write RLS Context (`H2`):** Evaluate `hr.statutory.unmask` (`_assert_unmask_precheck`) and commit immutable `DENY` logs before querying `hr_employee_statutory_ids`, and enforce `apply_caller_rls_context` on all H2 sensitive write handlers.

## Consequences

- Cross-tenant organisation, board, franchise, agreement, territory, reporting-line, and AI audit-log tampering fail closed with `403` / `404` while keeping seeded reference datasets isolated.
- `BRANCH_MANAGER` callers can update GPS base locations for Field Officers within their assigned branches and are denied (`403 OUT_OF_SCOPE`) across branches.
- Statutory unmasking never reveals whether an unverified record exists to callers lacking MFA or `hr.statutory.unmask`.
- Verified via [test_audit_a2_2_h1_h2_h10_h12_isolation.py](../../backend-fastapi/tests/test_audit_a2_2_h1_h2_h10_h12_isolation.py) alongside the full backend regression suite (`287 passed`, `151` mypy files clean, `0` coding-standard violations).
