---
name: sdlc-db-migration
description: >-
  Design, update, and verify PostgreSQL + PostGIS schemas, SQLAlchemy 2.0 ORM
  models, and Alembic migrations in backend-fastapi/. Use whenever adding or
  changing tables, columns, indexes, RLS policies, partitions, or seed data.
---

# SDLC Stage 2: PostgreSQL & Alembic Database Migration

Use this skill for all database schema, ORM model, and migration changes in `backend-fastapi/`.

## Reference Files

- Canonical DDL: [001_hrms_schema.sql](../../backend-fastapi/sql/001_hrms_schema.sql)
- Reference seed: [002_seed_reference_data.sql](../../backend-fastapi/sql/002_seed_reference_data.sql)
- SQLAlchemy models: [app/models/](../../backend-fastapi/app/models/__init__.py)
- Alembic environment: [env.py](../../backend-fastapi/alembic/env.py)
- Design notes: [database_design.md](../../backend-fastapi/docs/database_design.md)

## Rules & Conventions (`HRMS DB 1.3`)

1. **Types & Audit Columns:** Use `UUID` primary keys (`gen_random_uuid()`), `NUMERIC(18,2)` + `CHAR(3)` for money, `TIMESTAMPTZ` for events, and `AuditColumnsMixin` (`created_at`, `created_by_user_id`, `updated_at`) where specified.
2. **XREF Isolation:** Never add physical `FOREIGN KEY` constraints to tables in Shared Core, Sales, CRMS, or FMS—store UUID `XREF` columns only.
3. **Security & Immutability:**
   - Encrypt DOB, contact values, statutory IDs, and sensitive change proposals into `BYTEA` (`*_encrypted`) with `CHAR(64)` SHA-256 `value_hash` for duplicate checks.
   - Keep `hr_leave_balance_ledger`, `hr_policy_decisions`, `hr_restricted_access_log`, and `hr_ai_interactions` append-only (no `UPDATE`/`DELETE`).
   - Maintain PostgreSQL RLS policies on `company_id` and `branch_id` and monthly `RANGE (decided_at)` partitions on `hr_policy_decisions`.
4. **Deferred Circular FKs:** Declare cross-module/circular foreign keys as `DEFERRABLE INITIALLY DEFERRED`.

## Steps

1. Update the corresponding module file in `backend-fastapi/app/models/h*_*.py` and export new classes in `app/models/__init__.py`.
2. Create a new forward-only Alembic revision in `backend-fastapi/alembic/versions/` (or update `sql/` for baseline changes) with matching `upgrade()` and `downgrade()`.
3. Verify against PostgreSQL/PostGIS:
   - Start DB if needed: `docker compose -f backend-fastapi/docker-compose.yml up -d`
   - Run migration: `alembic -c backend-fastapi/alembic.ini upgrade head`
   - Confirm zero drift against `Artifacts/BTPnDNG_Platform.html` table/column definitions.
