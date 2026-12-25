# ADR-0002: Single-Image Switchable Microservice Profile (`SERVICE_NAME`) Sharing 1 HRMS DB

**Date**: 2026-12-25
**Status**: accepted
**Deciders**: BTP HRMS Engineering Owner, Dev-Team Review

## Context

`BTPnDNG_Platform.html` models HRMS logically as `10` services (`Organisation`, `Employee`, `Talent`, `Lifecycle`, `Time`, `Payroll`, `Performance`, `Access Governance`, `AI Assistant`, `HR Reporting`) plus background workers, all backed by a single `hrms` PostgreSQL database (`HRMS SRS §9`, `T.pg`). Deploying `10` separate repositories and cloud containers on Day 1 would multiply Azure spend and operational overhead while peer systems are not yet live.

## Decision

We package all `10` HRMS services and the background worker inside one codebase and one hardened multi-stage container image (`backend-fastapi/Dockerfile`), controlled by `SERVICE_NAME` (`app/services/service_registry.py`): `all` for local development, `3` lean MVP containers (`api`, DB-less `ai_assistant`, `worker` in `docker-compose.yml`), or any individual service container when scaling demands it.

## Alternatives Considered

### Alternative 1: Ten Separate Repositories and Ten Databases
- **Pros**: Hard physical isolation per domain service.
- **Cons**: Violates `HRMS SRS §9` single-DB design, breaks transactional consistency across leave/attendance/payroll/outbox, and inflates FinOps cost.
- **Why not**: Premature operational complexity before measurable per-service scaling triggers exist.

### Alternative 2: Unsplit Permanent Monolith
- **Pros**: Zero deployment configuration.
- **Cons**: Fails `HRMS SRS §9` rule isolating AI Assistant from direct database access and blocks independent scaling of Payroll or Time check-in.
- **Why not**: `SERVICE_NAME` routing gives monolith ergonomics now and microservice extraction via config later.

## Consequences

### Positive
- Zero code rewrite when promoting from `all` or `3`-container MVP to individual Azure Container Apps.
- Shared SQLAlchemy transactions allow domain mutations and `hr_outbox_events` inserts to commit atomically.

### Negative
- Services share one PostgreSQL schema and can accidentally join across module tables if boundary discipline slips.

### Risks
- Cross-module ORM imports creating hidden coupling; mitigated by per-module table ownership specs and automated AST boundary checks (`scripts/check_coding_standards.py`).
