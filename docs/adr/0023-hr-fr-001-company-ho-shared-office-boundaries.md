# 0023 — Company-Head Office Lifecycle, Shared Office Verification & Tenant Boundaries (`HR-FR-001`)

- **Status:** accepted
- **Date:** 2026-12-27
- **Deciders:** Stakeholder + HRMS Engineering SDLC (`HR-FR-001`)
- **Feature Scope:** `HR-FR-001` (`Module H1`, `HR R1`, `SRS 1.3 §4.1`, `HR-FSD-001`)

## Context

Repository discovery ([00-repository-analysis.md](../features/HR-FR-001/00-repository-analysis.md)) and requirement engineering ([01-requirements.md](../features/HR-FR-001/01-requirements.md)) identified four architectural boundaries requiring explicit resolution to satisfy `HR-FR-001` without duplicating Shared Core entities or breaking existing tenant isolation (`ADR-0015`):

1. **Multi-Company Provisioning vs Tenant Isolation (`CR-01`):** `POST /api/v1/org/companies` permits creating multiple legal companies, while existing tenant scoping (`enforce_caller_company_scope` and `test_audit_a2_2`) enforces strict `403 TENANT_MISMATCH` on cross-company branch operations.
2. **Company-to-Head-Office Completeness (`CR-02`):** Previously `create_company` inserted a company with zero Head Office branches, creating an ambiguous 0-HO state conflicting with `BR-002` ("each with one Head Office").
3. **Head Office Closure & 1:1 Office Mapping (`CR-03`):** `close_branch` only checked active assignments without protecting an active Head Office, while `uq_hr_branches_head_office` blocks creating a second HO per company.
4. **Shared Office Master Authority (`CR-04`):** `HR-FSD-001` and `HRMS DB §3` mandate that `hr_branches.office_id` references an active shared office owned by Shared Platform Core (Sales DB Module 1) and that HRMS subscribes to office change events.

## Decision

1. **Preserve Strict Per-Company Tenant Isolation (`CR-01`):** Keep `enforce_caller_company_scope` enforcing `403 TENANT_MISMATCH` across company tenants. Support provisioning new legal companies (`Company A`, `Company B`, ...) via `POST /api/v1/org/companies` (optionally including initial `head_office`), with each company's ongoing operations authenticated in its own tenant `company_id` scope.
2. **Atomic Optional Head Office + `PLANNED` Activation Gate (`CR-02`):** Extend `POST /api/v1/org/companies` to accept an optional `head_office` object creating the company (`company_status='ACTIVE'`) and its Head Office (`is_head_office=true`, `reporting_pattern='HEAD_OFFICE'`) plus outbox events in a single DB transaction. When omitted, the company persists as `company_status='PLANNED'` and promotes atomically to `ACTIVE` once its single Head Office is assigned via `POST /api/v1/org/branches`.
3. **Head Office Protection & Concurrency Locking (`CR-03`):** Reject `close_branch` on any Head Office (`is_head_office=true`) with `409 HEAD_OFFICE_CLOSURE_FORBIDDEN`. Serialize Head Office / branch creation using `SELECT ... FOR UPDATE` on parent `hr_companies` backed by PostgreSQL partial unique index `uq_hr_branches_head_office` and explicit constraint-to-409 error mapping. Keep `hr_branches.office_id` strictly `NOT NULL UNIQUE`.
4. **Synchronous Shared Office Validation + Flow `#25` Deactivation Sync (`CR-04`):** Extend `SharedCorePort` with `get_office`, `list_offices`, and `request_office`. Validate `office_id` status (`ACTIVE`) before persisting a branch (`422 INVALID_SHARED_OFFICE` or `503 UPSTREAM_SHARED_CORE_UNAVAILABLE` in live mode; backward-compatible configurable registry in `MockSharedCoreAdapter`). Handle inbound `OfficeUpdated`/`OfficeDeactivated` events idempotently via `hr_inbox_events`, transitioning affected branches to `PLANNED`, blocking new staff assignments, emitting enriched `BranchChanged` (`office_id`), and alerting `OVERALL_ADMIN`/`HR_ADMIN`.

## Consequences

### Positive
- Satisfies `BR-001`–`BR-007` with zero duplicate office/company models and full compliance with `ADR-0015` cross-tenant `403` boundaries.
- Guarantees safe concurrency (`1` Head Office maximum at DB + row-lock level) and eliminates unverified arbitrary `office_id` writes in production.
- Keeps `office_id` identical in REST responses, CRMS `/districts/offices`, and CloudEvents payloads (`BranchCreated`, `BranchChanged`).

### Trade-offs & Risks
- Live multi-system verification across Sales, CRMS, and FMS remains dependent on external staging URLs (`BLOCKED` locally in mock mode, isolated cleanly behind `SharedCorePort` + `httpx.MockTransport` contract tests).
- Existing tests creating `HrBranches` without calling Shared Core rely on `MockSharedCoreAdapter`'s backward-compatible default unless strict registry mode or explicit inactive/unknown fixtures are active.
