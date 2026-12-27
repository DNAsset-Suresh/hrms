# Feature Doc, Plan & Verification Checklist — Module `R1.3`: `H1` + `H10` + `H12` Reads, Role Mappings, Connectors & Governance

> **Skills Applied:** `coding-standards`, `error-handling`, `python-patterns`, `python-testing`, `fastapi-patterns`, `database-standards`, `modern-security-standards`, `sdlc-requirements`, `sdlc-api-and-pdp`, `sdlc-test-and-release`  
> **Traceability:** `HR-FR-001`–`007`, `HR-FR-039`–`046`, `HR-FR-056`–`062` · `HR-FSD-001`–`006`, `029`, `030`, `033`, `034`, `036` · `HR-SCR-01`–`03`, `14`  
> **Baseline / Release Scope:** Spec `v1.3` — **Stage B, Submodule `R1.3`** (`HR R1 — Foundation`)

---

## 1. Purpose & Module Plan

1. **Phase 1 — Design & Verification Doc:** Lock traceability, tenant/ABAC isolation boundaries, SoD rules, and PG19 verification checklist in this document.
2. **Phase 2 — `H1` & `H12` Read/Export APIs + Connector Wiring:**
   - Add missing `H1` read/export endpoints:
     - `GET /api/v1/org/teams` (company-isolated via `HrDepartments.company_id`, optional `department_id` filter, bounded pagination)
     - `GET /api/v1/org/positions` (company-isolated, optional `branch_id`/`department_id`/`position_status` filters, bounded pagination)
     - `GET /api/v1/org/chart/export` (`format=json|csv|svg`, reusing ABAC-filtered `get_org_chart()`, CSV formula-injection neutralization, `X-Content-Type-Options: nosniff`)
     - `GET /api/v1/board/members` and `GET /api/v1/board/meetings` (company-isolated, `CONSOLIDATED` / `COMPANY` / config-safe directory & board scopes)
   - Add `GET /api/v1/crms-access/grants` (company-isolated via `HrEmployees`, optional `employee_id`/`active_only` filters).
   - Wire `ConnectorBundle` (`CrmsPort` + `SharedCorePort`) into `H12` services:
     - `grant_crms_persona` & `revoke_crms_persona` dispatch `CrmsPort.publish_persona_delta` + `SharedCorePort.write_audit_event` post-commit (`MockCrmsAdapter` & `MockSharedCoreAdapter` in mock mode).
     - `upsert_worker_base_location` dispatches `CrmsPort.notify_officer_availability` + `SharedCorePort.write_audit_event` post-commit.
3. **Phase 3 — `H10` Governance CRUD & Live `hr_role_mappings` PDP Evaluation:**
   - Add `POST /api/v1/governance/role-mappings` (`201 Created` + `Location` header, versioned per `(designation_id, unit_type)`, optional immediate SoD approver or `PENDING_APPROVAL_USER_ID` pending state), `POST /api/v1/governance/role-mappings/{id}/approve` (enforcing `approver != creator` SoD and superseding active prior version in same transaction), and `GET /api/v1/governance/role-mappings` (company-scoped).
   - Enforce `OVERALL_ADMIN` invariant (`allowed_classes` limited to `PUBLIC_DIRECTORY`/`INTERNAL`, all `CONFIDENTIAL` and `RESTRICTED_*` denied unconditionally).
   - Add `POST /api/v1/governance/recertifications` (`201 Created` + `Location` header, SoD check `reviewer != subject`) and `GET /api/v1/governance/recertifications` (company-scoped).
   - Add `GET /api/v1/governance/policy-decisions` and `GET /api/v1/governance/restricted-access-logs` (company-scoped + bounded pagination + audit-only access for Governance & CTO `security.audit.view`).
   - Hydrate active approved `HrRoleMappings` (`RoleMappingOverride`) in `app/core/identity_hydration.py` + `governance.run_policy_test` and enforce them inside `app/pdp/engine.py`.
4. **Phase 4 — Verification & PG19 Integration:**
   - Unit tests for CSV formula safety, SVG/CSV/JSON chart exports, connector delta dispatches, role-mapping SoD & `OVERALL_ADMIN` guardrail, and PDP override evaluation.
   - Live PostgreSQL 19 tests covering role mapping create -> approve -> immediate PDP effect, quarterly recertification create -> list -> SoD decide (`KEEP`/`REVOKE`), policy decision & restricted access audit queries, CRMS grant list, and full `§4.4` 20-cell REST + MCP matrix against PG19.

---

## 2. Security & Quality Controls

- `@nist ac-3`, `@nist ac-6`: Company-level isolation across all new `GET` list endpoints; `OVERALL_ADMIN` cannot be granted `CONFIDENTIAL` or `RESTRICTED_*` via DB mappings.
- `@nist ac-5`: Strict SoD enforced on role-mapping creation/approval (`approved_by_user_id != created_by_user_id`) and recertification creation/decision (`reviewer_user_id != subject.user_id`).
- `@nist si-10`: CSV export sanitizes leading `=`, `+`, `-`, `@`, tab, and CR characters to neutralize spreadsheet formula injection.
- `@nist au-2`: Every approved role mapping revision emits a transactional outbox event (`RoleMappingUpdated`), and CRMS grants/revocations write shared audit events via `SharedCorePort`.

---

## 3. Verification Checklist

- [x] Coding standards guardrail passes (`python scripts/check_coding_standards.py` -> `0` violations).
- [x] `ruff check app tests alembic` and `mypy app scripts` pass with `0` errors.
- [x] `GET /org/teams`, `GET /org/positions`, `GET /org/chart/export` (`json`, `csv`, `svg`), `GET /board/members`, `GET /board/meetings`, `GET /crms-access/grants` enforce PDP, ABAC scope, and company isolation.
- [x] `grant_crms_persona`, `revoke_crms_persona`, and `upsert_worker_base_location` dispatch `CrmsPort` + `SharedCorePort` events after commit (`MockConnectorState` populated).
- [x] `POST /governance/role-mappings` + `POST /governance/role-mappings/{id}/approve` enforce SoD (`403 SOD_VIOLATION`), reject `RESTRICTED_*` for `OVERALL_ADMIN`, supersede prior active versions cleanly, and immediately change live PDP evaluation.
- [x] `POST/GET /governance/recertifications`, `GET /governance/policy-decisions`, `GET /governance/restricted-access-logs` work end-to-end against PostgreSQL 19.
- [x] Full `§4.4` 20-cell REST + MCP matrix and all unit + live PG19 integration tests pass.
