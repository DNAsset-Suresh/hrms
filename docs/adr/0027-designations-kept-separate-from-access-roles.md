# 0027: Job titles are kept separate from access roles

- **Status:** accepted
- **Date:** 2026-12-27
- **Deciders:** DNAssets (approved the HR-FR-003 plan) + HRMS Engineering
- **Amends:** [0008](0008-db-identity-hydration-dynamic-role-mappings-and-pg19-rls.md) (which role a mapping applies to, and when it applies), [0026](0026-department-management-access-and-closing.md) (HR Admin also opens job titles in Settings)

## Context

`HR-FR-003` says designations are maintained separately from system access roles and never grant permissions by themselves. Three things broke that:

- A role mapping applied to the role whose code equalled the job title's code, so naming a title `HR_ADMIN` or renaming a code could change access.
- The local test sign-in used the title code as the person's role.
- The approver of a mapping was typed in by the proposer, and "pending" was a made-up all-zero user ID.

## Decision

1. **HR Admin manages job titles in their own company, Overall Admin in every company**, through a new permission, `org.designation.manage`. Role mappings stay with Overall Admin (`role.mapping.manage`).
2. **A mapping has a status**, as Database Specification 1.4 describes: `PENDING`, `APPROVED`, `REJECTED` or `CLOSED`, with `proposed_by_user_id`. The approver and start date stay empty until approval. The approver must be a different person from the proposer. Only `APPROVED` rows affect access. A database check enforces the two-person rule.
3. **A title code never changes.** Names, category and default grade can. A retired title stays on the people who hold it and is refused to anyone new.
4. **A mapping uses the role chosen on it** (`shared_role_id`, name kept in `role_code`). A mapping never adds a role. It only limits or re-scopes a role the person already has. It can take data classes away, never add one, and its denied classes apply only to people who hold that role. It can re-scope the role, including to a wider scope. A mapping for Head Office or branch wins over an `ANY` one. A new approval replaces an earlier one only for the same title, unit type and role.
5. **Specification 1.3 stays the baseline.** Only the role mapping change above is taken from 1.4. The other 1.4 changes are decided with their own requirements. CTO approval of mappings is marked "[To confirm]" in 1.4 and is left out; the approval rule sits in one function so it can change.

6. **A mapping starts when it is approved.** A later start date is refused.

## Consequences

- Alembic `0007_role_mapping_status` adds the columns and checks. Existing rows are backfilled; a row whose title code is not a known role gets no `role_code`, so it grants no override, and its denied classes still apply.
- A company needs two Overall Admins before any mapping can be approved.
- The local test sign-in takes roles from approved mappings, and otherwise gives `EMPLOYEE`.
- Later requirements that hand out roles (`HR-FR-016`, `019`, `045`) can take them from mappings. A shared approval workflow is still to be built.

## Known gaps (accepted for now, to fix later)

- **GAP-HRFR003-01, HRMS does not assign access roles to people.** Roles come from the shared sign-in system, and real test endpoints are not available yet.
- **GAP-HRFR003-02, office deactivation alerts pick recipients by title code.** `_notify_office_deactivation` in `app/worker/r1_inbound.py` notifies holders of the `HR_ADMIN` and `OVERALL_ADMIN` titles. It sends a notification only and grants no access.
- **GAP-HRFR003-03, the policy tester cannot be given a job title.** When one role is mapped under several titles, the tester applies none of those mappings, so its answer can differ from a real person's.
- Vacancy tracking on positions belongs to `HR-FR-004`.
