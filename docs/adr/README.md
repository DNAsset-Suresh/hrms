# Architecture Decision Records

| ADR | Title | Status | Date |
|-----|-------|--------|------|
| [0001](0001-fastapi-postgresql-over-express-mongodb.md) | FastAPI, Async SQLAlchemy 2.0, and PostgreSQL Over Express/MongoDB | accepted | 2026-12-25 |
| [0002](0002-single-image-service-name-shared-hrms-db.md) | Single-Image Switchable Microservice Profile (`SERVICE_NAME`) Sharing 1 HRMS DB | accepted | 2026-12-25 |
| [0003](0003-db-less-ai-assistant-mcpserver-and-central-pdp.md) | DB-Less AI Assistant Profile, Co-Hosted `MCPServer`, and 6-Step Central PDP | accepted | 2026-12-25 |
| [0004](0004-uuid-xref-outbox-inbox-and-fms-boundary.md) | UUID XREF References, Transactional Outbox/Inbox, and H8 Expense Boundary | accepted | 2026-12-25 |
| [0005](0005-pluggable-protocol-connectors-mock-live.md) | Pluggable `Protocol` Connectors With `INTEGRATION_MODE=mock\|live` | accepted | 2026-12-25 |
| [0006](0006-vertical-slice-decomposition-and-quality-ratchets.md) | Vertical Slice Decomposition With Shrinking AST/TS Quality Ratchets | accepted | 2026-12-25 |
| [0007](0007-pg19-point-fallback-with-postgis-ci-and-compose.md) | Local PG 19 `POINT` Fallback With Linux PostGIS Compose and CI Validation | accepted | 2026-12-25 |
| [0008](0008-db-identity-hydration-dynamic-role-mappings-and-pg19-rls.md) | PostgreSQL Identity Hydration, Dynamic `hr_role_mappings`, and Forced RLS Scoping | accepted | 2026-12-26 |
| [0009](0009-uuid-file-bridge-export-artifacts-and-inapp-notifications.md) | FastAPI Document Bridge (`/files/*`), Report Export Artifacts, and PG19 Action Inbox (`/notifications/*`) | accepted | 2026-12-26 |
| [0010](0010-idempotent-r1-worker-jobs-and-flow25-inbox-consumer.md) | Idempotent Scheduled R1 Worker Modes (`--job`) and Flow #25 Inbox Deduplication | accepted | 2026-12-26 |
| [0011](0011-loop-bound-async-engine-and-single-payout-fms-ledger.md) | Loop-Bound Async Engine Registry and Single-Payout FMS Reimbursement Ledger | accepted | 2026-12-27 |
| [0012](0012-live-service-bus-cloudevents-dbless-ai-proxy-and-blob-payslips.md) | Live Connector Wiring, Service Bus CloudEvents v1, DB-Less AI Proxy, and Blob-Backed PDF Payslips | accepted | 2026-12-27 |
| [0013](0013-auth-jwks-rotation-csrf-hardening-and-ci-alignment.md) | Production Auth Hardening, Cookie CSRF Parity, Frontend Query Tuning, and CI Alignment | accepted | 2026-12-27 |
| [0014](0014-server-side-session-revocation-and-request-size-guards.md) | Server-Side Session Digest Revocation and Edge Request Body Size Limits | accepted | 2026-12-27 |
| [0015](0015-tenant-org-isolation-and-oracle-free-unmasking.md) | Strict Tenant/Organisation Isolation, Oracle-Free Statutory Unmasking & Proxy Decision Ownership | accepted | 2026-12-27 |
| [0016](0016-fail-closed-talent-and-lifecycle-abac.md) | Fail-Closed Talent/Lifecycle ABAC, Candidate/Template Tenant Scoping & F&F State Guards | accepted | 2026-12-27 |
| [0017](0017-file-magic-signature-sha256-and-upload-csrf-parity.md) | Magic-Byte Signature Verification, Download SHA-256 Integrity, Storage Fault Mapping & Upload CSRF Parity | accepted | 2026-12-27 |
| [0018](0018-time-leave-abac-and-paid-balance-reservation.md) | H5/H6 Time & Leave ABAC Scoping, Shift Team Ownership & Paid Leave Balance Reservation | accepted | 2026-12-27 |
| [0019](0019-payroll-fms-tenant-abac-locking-and-ui-gating.md) | Payroll & FMS Tenant Validation, Row-Locking Concurrency, Branch ABAC & UI Permission Gating | accepted | 2026-12-27 |
| [0020](0020-performance-sop-tenant-abac-and-reporting-anonymity.md) | Performance SOP Tenant Isolation, Goals/KPI ABAC, Reporting Consolidation & CSV Safety | accepted | 2026-12-27 |
| [0021](0021-ai-proxy-fallback-guardrails-and-worker-skip-locked-isolation.md) | AI Proxy Fallback Resilience, Extended Guardrails & Worker Skip-Locked Batch Isolation | accepted | 2026-12-27 |
| [0022](0022-db-503-fault-containment-and-frontend-chaos-recovery.md) | DB 503 Fault Containment, Typed Network Errors & Chaos Recovery Guarantees | accepted | 2026-12-27 |
| [0023](0023-hr-fr-001-company-ho-shared-office-boundaries.md) | Company-Head Office Lifecycle, Shared Office Verification & Tenant Boundaries (`HR-FR-001`) | accepted | 2026-12-27 |
| [0024](0024-overall-admin-company-branch-setup-across-companies.md) | Overall Admin Sets Up Head Office & Branches for Every Company (amends 0015/0023) | accepted | 2026-12-27 |
| [0025](0025-database-backed-mock-shared-offices.md) | Mock Mode Checks Shared Offices Against Database Records (amends 0023) | accepted | 2026-12-27 |
| [0026](0026-department-management-access-and-closing.md) | Who Manages Departments, and How They Are Moved and Removed (amends 0024) | accepted | 2026-12-27 |
| [0027](0027-designations-kept-separate-from-access-roles.md) | Job Titles Kept Separate From Access Roles; Two-Person Role Mappings (`HR-FR-003`) | accepted | 2026-12-27 |
| [0028](0028-one-position-is-one-seat.md) | One Position Is One Seat for One Person (`HR-FR-004`) | accepted | 2026-12-28 |
| [0029](0029-seat-status-is-set-by-the-system.md) | The System Sets Seat Status; an Accepted Offer Reserves the Seat (`HR-FR-004`) | accepted | 2026-12-28 |
| [0030](0030-how-seat-rules-are-enforced.md) | Seat Rules in One Service, Backed by a Database Index and Daily Refresh (`HR-FR-004`) | accepted | 2026-12-28 |
| [0031](0031-three-tier-branching.md) | Three-Tier Git Branching, One Feature Branch per Requirement | accepted | 2026-12-28 |
