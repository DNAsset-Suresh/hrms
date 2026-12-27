# Step 41 (`Audit A2.1`): Complete 23-Role RBAC, ABAC Scope & Privilege Escalation Matrix

## Audit Findings & Scope (`2026-12-27`)
- **Backend PDP Coverage (`23` Roles x `8` Scopes):**
  - Audited all `23` roles in `app/pdp/catalogue.py`: `BOARD_CHAIRPERSON`, `BOARD_MEMBER`, `CEO`, `CTO`, `CFO`, `CMO`, `COO`, `OVERALL_ADMIN`, `FINANCIAL_ADMIN`, `HR_ADMIN`, `LEGAL_ADMIN`, `DEPARTMENT_HEAD`, `DEPARTMENT_MANAGER`, `TEAM_LEAD`, `BRANCH_SUPERVISOR`, `BRANCH_MANAGER`, `ASSOCIATE_FINANCE_OFFICER`, `ASSOCIATE_LEGAL_OFFICER`, `SITE_INSPECTION_OFFICER`, `EMPLOYEE`, `DEPARTMENT_EMPLOYEE`, `BRANCH_DEPT_MANAGER`, `BRANCH_TEAM_LEAD`.
  - Verified disjoint `allowed_classes` vs `denied_classes`, cross-company denial, horizontal scope isolation (`BRANCH`, `DEPARTMENT_SUBTREE`, `TEAM`, `SELF`, `CONSOLIDATED` k-anonymity `>= 5`, `TECHNOLOGY`, `CONFIG_ONLY`), and vertical escalation denial (`ASSOCIATE_FINANCE_OFFICER`, `BRANCH_SUPERVISOR`, `SITE_INSPECTION_OFFICER`, `OVERALL_ADMIN`).
- **Frontend UI `Gate` / `canViewNav` Over-Privilege Findings Fixed (`High/Medium`):**
  1. `authAdapter.ts`: Removed `OVERALL_ADMIN` from `FULL_ACCESS_HR_ROLES` (`isSuperAdmin`) because backend PDP restricts `OVERALL_ADMIN` to `CONFIG_ONLY` and denies `CONFIDENTIAL` / `RESTRICTED_*` classes.
  2. `navConfig.ts`: Gated `/approvals` on real approval permissions in `ROUTE_PERMISSIONS_ANY` (blocking `CTO`, `CEO`, `CFO`, `BOARD_*`, `LEGAL_ADMIN`, `OVERALL_ADMIN` from seeing `/approvals`), and gated `/compliance` away from callers lacking payroll access or holding `RESTRICTED_PAYROLL` denials (e.g., `HR_ADMIN`, `OVERALL_ADMIN`).

## Verification Checklist
- [x] All `23` backend roles pass structural disjointness and allow/deny RBAC+ABAC matrix assertions.
- [x] Cross-branch, cross-department, cross-team, cross-tenant, small-group (`< 5`) consolidated, and vertical escalation API probes return `403`.
- [x] Frontend UI `canViewNav` & `normalizeAuthMe` deny `/employees`, `/compliance`, and `/approvals` to `OVERALL_ADMIN`, `/compliance` to `HR_ADMIN`, and `/approvals` to `CTO`/`BOARD_*` while keeping existing `F2` 12-role expectations green.
- [x] Full backend & frontend verification gates pass + `docs/PROJECT_CONTEXT.md` updated.
