# ADR-0007: Local PG 19 `POINT` Fallback With Linux PostGIS Compose and CI Validation

**Date**: 2026-12-25
**Status**: accepted
**Deciders**: BTP HRMS Engineering Owner, QA & DevOps Review

## Context

`BTPnDNG_Platform.html` specifies `GEOGRAPHY(Point)` (`PostGIS`) for `hr_worker_locations.base_location` (`HRMS DB H12`) to support field-officer proximity routing (`Flow #10`), while the developer's local Windows PostgreSQL 19 installation lacks the PostGIS extension and initializes `hr_worker_locations.base_location` with a native PostgreSQL `POINT` fallback (`backend-fastapi/sql/001_hrms_schema.sql`).

## Decision

We retain the conditional `POINT` fallback in `sql/001_hrms_schema.sql` for zero-friction Windows onboarding, while standardizing `postgis/postgis:16-3.4-alpine` in `docker-compose.yml` and `.github/workflows/ci.yml` as the mandatory runtime oracle for schema initialization, container Trivy scanning, and integration tests.

## Alternatives Considered

### Alternative 1: Require Manual PostGIS Windows Source/StackBuilder Installation Before Dev Work
- **Pros**: Identical local spatial type on Windows.
- **Cons**: Blocks Windows contributors and breaks PostgreSQL 19 setups lacking binary PostGIS builds.
- **Why not**: Unnecessary local friction when Linux containers solve parity cleanly.

### Alternative 2: Drop PostGIS Permanently and Use Native `POINT` Everywhere
- **Pros**: Identical schema locally without containers.
- **Cons**: Loses geodetic `GEOGRAPHY` distance accuracy and spatial indexing expected by CRMS/Production Azure PostgreSQL Flexible Server.
- **Why not**: Conflicts with Azure production specification and `HRMS DB H12`.

## Consequences

### Positive
- Local PostgreSQL 19 (`85` tables + seeds) and `140` automated pytest tests run immediately on Windows in `~5` seconds.
- CI pipelines validate full PostGIS DDL and Trivy `CRITICAL,HIGH` container security gates on every push/PR.

### Negative
- Local Windows host without Docker CLI cannot execute real `GEOGRAPHY` PostGIS queries or container builds locally.

### Risks
- Geodetic SRID/radius regressions slipping past native `POINT` tests; mitigated by gating merges on the PostGIS job in `.github/workflows/ci.yml` and adding dedicated PostGIS spatial queries in Phase 3 (`Module P3`).
