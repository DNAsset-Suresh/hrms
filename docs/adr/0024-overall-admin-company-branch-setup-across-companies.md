# 0024 — Overall Admin sets up Head Office and branches for every company

- **Status:** accepted
- **Date:** 2026-12-27
- **Deciders:** HRMS thread, on the owner's instruction to decide from Functional Specification v1.3
- **Feature Scope:** `HR-FR-001`, `HR-FSD-001`, `HR-SCR-01`
- **Amends:** ADR-0023 decision 1 (`CR-01`) and, for company and branch setup only, ADR-0015

## Context

`HR-FSD-001` names Overall Admin as the actor who creates companies and branches and marks each Head Office. Every organisation route was locked to the caller's own company, and a newly created company has no users, so its branches could not be added from the product. `HR-FR-043` says every query is scoped by `company_id = user.company_id`; the two only agree if company and branch setup is treated as configuration rather than business data.

## Decision

An active `OVERALL_ADMIN` whose `org.configure` right is not denied may, for any company:

- list (`GET /org/companies?all_companies=true`), read and update the company;
- list, create, read, update and close its branches, including the Head Office;
- list and request its shared offices.

Everything else stays company-scoped: departments, teams, designations, grades, positions, employees, payroll, the organisation chart, board records and MCP tools. All other roles are unchanged. The rule lives in `app/services/organisation/setup_scope.py`.

Closing a branch rebinds the row-level security context to the branch's company, because employee assignments are otherwise invisible across companies and a staffed branch would close. The close check also counts assignments that end today or later.

## Consequences

- Every holder of `OVERALL_ADMIN` is now a group-wide administrator for company and branch setup. Review who holds the role.
- `hr_policy_decisions` records the caller's company, not the company acted on. The target is visible only through the changed record and its outbox event.
- A new company still needs its first user provisioned outside HRMS before anyone can manage its departments and employees.
