# ADR-0029: The system sets a seat's status, and an accepted offer reserves it

**Date**: 2026-12-28
**Status**: accepted
**Deciders**: DNAssets (approved the HR-FR-004 plan), HRMS Engineering
**Requirement**: HR-FR-004. Affects HR-FR-013, 014, 015, 016, 020, 050

## Context

Position status was typed in at creation and never updated by hiring, transfers or exits, so stored values were wrong. The spec allows four values: `VACANT`, `FILLED`, `FROZEN`, `CLOSED`. Offers and direct hires can be dated in the future.

## Decision

People only freeze, unfreeze or close; the system sets `VACANT` and `FILLED`. A seat is `FILLED` when a joined, not-separated employee holds it today. A promised but unstarted holder leaves it `VACANT` and **reserved**, so nobody else can take it. Only a vacant, unreserved seat can be frozen or recruited against, and a requisition for an existing seat is for one person. Nobody can take a seat before its start date, take it for dates when someone else held it, or take it after leaving the company. An offer for a seat must be for the seat's designation.

## Alternatives Considered

### Alternative 1: People edit the status
- **Pros**: HR can override anything.
- **Cons**: this is how the data became wrong.
- **Why not**: criterion 2 requires the status to follow assignments.

### Alternative 2: Count an accepted offer as `FILLED`
- **Pros**: one state fewer.
- **Cons**: someone who never joins is counted as staff.
- **Why not**: reservation protects the seat without inflating headcount.

### Alternative 3: Allow freezing a filled seat
- **Pros**: blocks a replacement hire early.
- **Cons**: one status column would hide that someone is in the seat.
- **Why not**: freeze the seat after the holder leaves.

### Alternative 4: Allow recruiting while the holder serves notice
- **Pros**: shorter vacancy gap.
- **Cons**: needs a second "reserved" flag and index; `HR-FR-013` says "vacant or new position".
- **Why not**: it can be added later without changing existing data.

## Consequences

### Positive
- Dashboards and requisitions can trust `VACANT`.

### Negative
- A replacement cannot be recruited against the same seat during notice.

### Risks
- Nothing cancels a joiner who never turns up, so their seat stays reserved (`HR-FR-015`/`016`).
- Freezing a seat does not withdraw an open requisition or sent offer; accepting that offer is refused.
- A requisition for a **new** position creates no seat on approval (`HR-FR-013`).
