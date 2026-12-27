# ADR-0030: Seat rules live in one service, backed by a database index and a daily refresh

**Date**: 2026-12-28
**Status**: accepted
**Deciders**: DNAssets (approved the HR-FR-004 plan), HRMS Engineering
**Requirement**: HR-FR-004

## Context

People enter and leave seats by several routes: new employee, assignment, lifecycle transfer, offer acceptance, joining, exit and a disabled login. A check in only some routes, or only in application code, lets two requests fill one seat.

## Decision

Every route uses `app/services/organisation/seats.py`, which locks the position row, checks it, and stores the new status. Migration `0008` adds a partial unique index allowing one open-ended assignment per position, plus a check on the four status values. The worker refreshes stored statuses once per Indian calendar day, for future-dated starts and last days. Seats are locked in ID order when a move touches two, and the daily pass locks and saves one seat at a time, so they cannot deadlock. Reporting-position changes are serialised per company.

## Alternatives Considered

### Alternative 1: A date-range exclusion constraint
- **Pros**: the database rejects any overlap.
- **Cons**: same-day changes leave overlapping history rows; it cannot see an early exit; needs `btree_gist`.
- **Why not**: it would reject valid changes.

### Alternative 2: Compute status on every read
- **Pros**: never stale.
- **Cons**: assignments are branch-scoped by row-level security, so a branch user would see other branches' seats as vacant.
- **Why not**: a stored status is the same for every reader.

## Consequences

### Positive
- One place to change the rules. A concurrent double fill fails in the database.

### Negative
- A new route that assigns people must call the seat service.

### Risks
- A future-dated change shows from the day the worker next runs; the worker must be running.
- Migration `0008` stops and lists the seats if two open assignments already share one.
