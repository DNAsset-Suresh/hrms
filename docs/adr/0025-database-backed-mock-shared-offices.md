# 0025: Mock mode checks shared offices against database records

- **Status:** accepted
- **Date:** 2026-12-27
- **Deciders:** DNAssets (asked for database mock records) + HRMS Engineering
- **Amends:** [0023](0023-hr-fr-001-company-ho-shared-office-boundaries.md), decision 4 ("backward-compatible configurable registry")

## Context

`HR-FR-001` says a branch cannot be saved without a link to one shared office record. Shared Platform Core owns those records and is not available locally. In mock mode the adapter answered every unknown `office_id` with a made-up active office, so the rule was only exercised by tests that switched on a strict flag. Requested offices were also lost on restart.

## Decision

1. Alembic `0006` adds `mock_shared_offices`. It has no `hr_` prefix because HRMS does not own offices, and no foreign key to `hr_branches`. It has no RLS because the check must see another organisation's office in order to refuse it.
2. The migration creates the table empty. Sample rows are in `sql/004_dev_seed_mock_offices.sql`, applied by `init_local_postgres.ps1 -WithDevSeed`.
3. `get_connectors()` gives the mock Shared Core adapter a PostgreSQL store (`app/services/mock_shared_offices.py`) that uses its own unpooled connection and transaction, as a separate system would. Live mode never builds it. Tests may still pass an in-memory `MockConnectorState`.
4. An office that is not on record is never accepted. The strict flag and the made-up office are removed. A profile without a database knows no offices.
5. Moving a PLANNED branch to ACTIVE now also checks that the office belongs to the company's organisation, in both modes.

## Consequences

- The rule is now tested through the app's default mock wiring (`tests/test_hr_fr_001_mock_offices.py`).
- In mock mode an office must be seeded or requested (`POST /api/v1/org/shared-offices`) before a branch can use it. Docker Compose loads no sample offices.
- Older local branches linked to made-up offices still exist, but cannot move from PLANNED to ACTIVE. They were not backfilled, because that would approve links nobody checked.
- `0006` must be applied before office calls work.
- This proves the rule against mock records only. The check against live Shared Platform Core stays `BLOCKED`.
