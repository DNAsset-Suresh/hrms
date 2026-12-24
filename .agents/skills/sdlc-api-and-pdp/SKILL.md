---
name: sdlc-api-and-pdp
description: >-
  Implement FastAPI v1 endpoints, Pydantic v2 schemas, transactional outbox
  events, and 6-step RBAC+ABAC Policy Decision Point (PDP) enforcement in
  backend-fastapi/. Use when migrating Express routes or building new APIs.
---

# SDLC Stage 3: FastAPI Implementation & PDP Governance

Use this skill when building or migrating API endpoints and domain services in `backend-fastapi/`.

## Mandatory Architecture Rules

1. **6-Step Central PDP (`HRMS FSD §4.2`):** Every endpoint must enforce the server-side PDP in exact order—never rely on UI hiding alone:
   1. Account active (`shared: users` active and employee not `SEPARATED`)
   2. Explicit `DENY` check (user override or `hr_role_mappings.denied_classes`)
   3. Role permission present (`shared: module_permissions`)
   4. ABAC scope match (`company_id`, `assigned_branch_ids`, `department_subtree_ids`, `team_ids`, `aggregation_level`, `self`)
   5. Sensitivity class allowed (`PUBLIC_DIRECTORY`, `INTERNAL`, `CONFIDENTIAL`, `RESTRICTED_PAYROLL`, `RESTRICTED_MEDICAL`, `RESTRICTED_LEGAL`, `BOARD`)
   6. Purpose recorded & MFA step-up verified when required; any failure or PDP outage returns **Default DENY**.
2. **PostgreSQL RLS Binding:** Call `apply_rls_context(...)` from [session.py](../../backend-fastapi/app/db/session.py) inside the request transaction after resolving the caller's scope.
3. **Segregation of Duties (SoD):**
   - Payroll preparer ≠ payroll finaliser (`payroll.finalize` for Financial Admin or CFO + MFA only; HR Admin, Branch Manager, and AFO denied).
   - Access/requisition requester ≠ approver; recertification reviewer ≠ subject.
   - `Overall Admin` has configuration permissions only—zero default access to `RESTRICTED_*` classes.
4. **Transactional Outbox (`hr_outbox_events`):** Commit every domain mutation and its integration event (`EmployeeJoined`, `EmployeeAssignmentChanged`, `EmployeeSeparated`, `LeaveApproved`, `AttendanceLocked`, `PayrollFinalised`, `AccessProvisioningRequested`, `RoleGranted`, `RoleRevoked`) in the **same DB transaction**. Never include salary, medical, or statutory values in events or notifications.
5. **Audit & Restricted Reads:** Write every `RESTRICTED_*` read (including `hr.statutory.unmask` and `medical_records.view`) to `hr_policy_decisions` and `hr_restricted_access_log` with stated `purpose`.

## Verification

- Validate OpenAPI 3.1 schema generation (`/openapi.json`) and Pydantic v2 strict input validation (`dates`, `NUMERIC(18,2)`, sanitised text lengths per `HRMS FSD §5`).
- Run `pytest` API authorization tests covering happy path, cross-branch ABAC denial, and SoD blocks.
