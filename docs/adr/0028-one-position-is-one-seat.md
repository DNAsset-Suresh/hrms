# ADR-0028: One position is one seat for one person

**Date**: 2026-12-28
**Status**: accepted
**Deciders**: DNAssets (approved the HR-FR-004 plan), HRMS Engineering
**Requirement**: HR-FR-004. Affects HR-FR-005, 008, 013, 014, 018, 050, 054

## Context

`HR-FR-004` asks for positions ("budgeted seats") that cannot be filled beyond their budget. Database Specification 1.3 and 1.4 give `hr_positions` no headcount column. Branch manager, department head and team lead each point to one position, and `HR-FR-054` needs exactly one district manager position.

## Decision

A position row is one seat for one person; ten caretakers need ten positions. The person's branch, department, team and designation must match the seat (grade may differ), and an empty department or team on the assignment is copied from the seat. HR Admin manages positions in their own company and Overall Admin in every company, through a new permission, `org.position.manage`.

## Alternatives Considered

### Alternative 1: A headcount column on the position
- **Pros**: fewer rows for repeated jobs.
- **Cons**: departs from the database spec; one status cannot describe a half-filled row; "reports to this position" becomes ambiguous.
- **Why not**: it breaks criterion 2 (one clear filled or vacant status) and the single-manager links.

### Alternative 2: Let the person differ from the seat
- **Pros**: easier data entry.
- **Cons**: an accountant could fill a Site Engineer seat, so vacancy counts by unit and title would mislead.
- **Why not**: loosening later costs nothing; tightening later needs data clean-up.

## Consequences

### Positive
- Capacity is simple to enforce and vacancy counts are exact.

### Negative
- A promotion or move that changes designation or unit releases the seat unless a new one is named.
- Employees may still hold no seat, because the spec allows it.

### Risks
- Reversing the one-seat rule needs a schema change and data migration. Raise it before real positions are loaded.

## Not covered here

- A position's "reports to" is the planned structure. It creates no person-to-person reporting line (`HR-FR-005`).
- Temporary cover should be recorded without a seat, so the vacancy stays visible.
