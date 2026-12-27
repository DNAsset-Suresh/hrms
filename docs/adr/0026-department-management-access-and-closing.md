# 0026: Who manages departments, and how they are moved and removed

- **Status:** accepted
- **Date:** 2026-12-27
- **Deciders:** DNAssets (approved the three recommendations in the HR-FR-002 plan) + HRMS Engineering
- **Amends:** [0024](0024-overall-admin-company-branch-setup-across-companies.md) (extends cross-company setup to departments and teams)

## Context

`HR-FR-002` needs departments, sub-departments and teams under the Head Office or a branch. Functional Spec `HR-FSD-002` names Overall Admin and HR Admin as actors, but only Overall Admin could create them. The spec also says department moves are effective-dated, and HRMS has nowhere to hold a move that has not happened yet.

## Decision

1. **HR Admin manages departments and teams in their own company.** A new permission, `org.department.manage`, is granted to HR Admin and Overall Admin. It does not allow company or branch changes, which still need `org.configure`.
2. **Overall Admin manages departments and teams in every company**, as for branches. All other roles stay inside their own company.
3. **A department move takes effect the same day.** Future-dated moves are not supported and are recorded as a gap.

Following from the approved plan:

4. Removing means closing. A department gets `valid_until`, a team becomes inactive, and nothing is deleted.
5. A department cannot close while it has an open sub-department, a current or future assignment (in it or one of its teams), or a position that is not closed. A team has the same rule for its own assignments and positions.
6. Employees and positions can use only an open department in the same branch, and an active team in that department.

## Consequences

- No database table change is needed.
- Tree changes and new assignments lock the branch row, so a close or two opposite moves cannot slip past each other.
- A transfer that changes branch no longer carries the old department or team across.
- A future-dated move needs a new table and a scheduled job if it is wanted later.

## Amendment 2026-12-27 (after security review)

HRMS had no way to close a position, so the open-position block could never be cleared.
`POST /org/positions/{id}/close` (permission `org.configure`) closes a position nobody holds.

## Known gaps (accepted for now, to fix later)

- **GAP-HRFR002-01, no future-dated moves or move history.** A department move takes effect the day it is made. HRMS cannot schedule a move for a later date and keeps no record of earlier parents. Dependency: any later feature that needs "where did this department sit on date X" (reporting over time, reporting-line history, audit of structure changes) cannot be built on this data. Fix: a dated parent history table, plus a scheduled job that applies the move on its date. Needs its own ADR.
- **GAP-HRFR002-02, open requisitions and sent offers are not withdrawn when their department closes.** The department check runs when an offer is created and when it is accepted. A requisition that is OPEN or an offer that is SENT stays valid after its department closes, and acceptance then fails with `DEPARTMENT_CLOSED`. The only cancel path for a requisition is an approver rejecting a step. HRMS has no way for the creator to withdraw an open requisition or a sent offer. Fix: a withdraw action for requisitions and offers, and blocking a department close while such records point at it. Needs its own ADR.
