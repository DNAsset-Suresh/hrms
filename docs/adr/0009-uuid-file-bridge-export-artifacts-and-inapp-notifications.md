# ADR-0009: FastAPI Document Bridge (`/files/*`), Report Export Artifacts, and PG19 Action Inbox (`/notifications/*`)

**Date**: 2026-12-26
**Status**: accepted
**Deciders**: BTP HRMS Engineering Owner, Product & Security Review

## Context

Cutting the React frontend (`frontend/`) over from the legacy Express/MongoDB backend and Socket.IO requires signed upload/download file URLs (`HR-FR-012`, `HR-FR-029`), downloadable report export artifacts linked by `result_document_id` (`HR-FR-052`), and in-app actionable notifications (`NotificationBell.tsx`, `HRMS SRS §7` in-app notice fallback) backed by PostgreSQL 19 instead of MongoDB.

## Decision

We implement signed UUID document slots (`POST /api/v1/files/upload-url`, `PUT .../content`, `POST .../complete`, `GET .../download`) in `app/api/v1/files.py` and `app/services/files.py`, materialise formula-neutralized CSV export artifacts (`group_size < 5` suppressed when masked; MFA + purpose enforced when unmasked) during `create_export_job()`, and add `hr_user_notifications` via Alembic migration `0003_r1_user_notifications` with `FORCE ROW LEVEL SECURITY`, recipient ownership enforcement, reference-only PII/secret scrubbing (`redact_text`, `scrub_mapping`), and HTTP polling routes under `/api/v1/notifications`.

## Alternatives Considered

### Alternative 1: Keep Socket.IO & Files on Legacy Express Server During R1
- **Pros**: No new FastAPI routes needed for notifications or files.
- **Cons**: Keeps MongoDB and two auth/session backends alive during Stage C (`Frontend R1`) and bypasses FastAPI PDP `RESTRICTED_MEDICAL` audit logging.
- **Why not**: Violates the migration goal and `HR-FR-029` audited medical document controls.

### Alternative 2: Compute Notifications Dynamically Without Persistent Table
- **Pros**: No Alembic `0003` migration needed.
- **Cons**: Cannot persist per-user `read` or soft-dismiss (`dismissed_at`) state expected by `NotificationBell.tsx`.
- **Why not**: Users need durable inbox state persisted in PG19.

## Consequences

### Positive
- Frontend `uploadFile`, `openFile`, report downloads, and `NotificationBell` can target FastAPI directly with zero Socket.IO or Express dependency.
- Export downloads verify company match, non-expired `job_status`, and MFA/purpose for unmasked artifacts; notifications scrub PAN/UAN/Bearer tokens/sensitive metadata automatically.

### Negative
- Local development stores document blobs on disk (`LOCAL_UPLOAD_DIR` / `.dev_uploads`) until Azure Blob Shared Document adapter is enabled in live mode.

### Risks
- Polling interval load at high concurrency; mitigated by the composite PG19 index `ix_hr_user_notifications_inbox` on `(company_id, recipient_user_id, dismissed_at, created_at DESC)`.
