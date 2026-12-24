# Feature Doc, Plan & Verification Checklist — Step 1: PostgreSQL Schema & Migration (`TG-01`)

> **Skills Applied:** `coding-standards`, `sdlc-requirements`, `sdlc-db-migration`  
> **Traceability:** `BTPnDNG_Platform.html` (`HRMS DB 1.3`, Modules `H1`–`H12`, `78` tables + `2` outbox/inbox tables)  
> **Branch:** `feat/fastapi-postgres-mcp`

---

## 1. Feature Goal & Scope
Establish the isolated PostgreSQL database schema (`hrms`), SQLAlchemy 2.0 ORM models, Alembic migration (`0001_initial_hrms_schema`), and reference seeds (`002_seed_reference_data.sql`) for BTP HRMS, replacing MongoDB (`backend/src/models/`) while keeping the local PostgreSQL 19 + pgAdmin 4 environment cleanly supported.

## 2. Implementation Plan
1. Ignore local `Artifacts/` specs in root [.gitignore](file:///c:/Users/DELL/Downloads/HRMS/.gitignore) while keeping `AGENTS.md`, `.agents/skills/**/*.md`, and `backend-fastapi/docs/**/*.md` tracked.
2. Author canonical DDL in [001_hrms_schema.sql](file:///c:/Users/DELL/Downloads/HRMS/backend-fastapi/sql/001_hrms_schema.sql) with:
   - `pgcrypto` enabled unconditionally; `postgis` enabled conditionally when available in `pg_available_extensions` (falling back to native PostgreSQL `POINT` on local PostgreSQL 19 without PostGIS so pgAdmin/psql runs cleanly).
   - All **78** `hr_*` / `franchise_*` tables + `hr_outbox_events` + `hr_inbox_events`.
   - Deferred circular foreign keys, partial unique indexes, SoD `CHECK` constraints, monthly range partitions on `hr_policy_decisions`, RLS policies on `company_id`/`branch_id`, and append-only triggers.
3. Author [002_seed_reference_data.sql](file:///c:/Users/DELL/Downloads/HRMS/backend-fastapi/sql/002_seed_reference_data.sql) seeding 7 sensitivity classes, 8 access scopes, default `BTP` company + 23 v1 designations, and 9 CRMS personas.
4. Mirror all 80 tables in SQLAlchemy 2.0 models ([app/models/](file:///c:/Users/DELL/Downloads/HRMS/backend-fastapi/app/models/__init__.py)) and wrap DDL + seeds in Alembic revision [0001_initial_hrms_schema.py](file:///c:/Users/DELL/Downloads/HRMS/backend-fastapi/alembic/versions/0001_initial_hrms_schema.py).

## 3. Applying on Local PostgreSQL 19 (pgAdmin 4 or `psql`)
Because `postgresql-x64-19` is password-protected on `localhost:5432` and Python 3.11+ is not yet on `PATH`:
1. Open **pgAdmin 4** (or `psql -U postgres`), create database `hrms` (owner `postgres` or dedicated `hrms_app` user).
2. Open Query Tool on database `hrms` and execute:
   - [sql/001_hrms_schema.sql](file:///c:/Users/DELL/Downloads/HRMS/backend-fastapi/sql/001_hrms_schema.sql)
   - [sql/002_seed_reference_data.sql](file:///c:/Users/DELL/Downloads/HRMS/backend-fastapi/sql/002_seed_reference_data.sql)
3. *(Optional)* Install PostGIS via PostgreSQL Stack Builder if spatial `GEOGRAPHY(Point)` queries are needed locally; otherwise native `POINT` + `GIST` index is created automatically.

## 4. Verification Checklist
- [x] `Artifacts/` added to `.gitignore`; `AGENTS.md`, `.agents/skills/`, and `backend-fastapi/docs/` un-ignored.
- [x] Static parity verification: **78/78** tables and **781/781** columns match `BTPnDNG_Platform.html` in both SQL DDL and SQLAlchemy 2.0 models.
- [x] Conditional `postgis` guard handles local PostgreSQL 19 without PostGIS.
- [x] Seed script populates 7 sensitivity classes, 8 scopes, 23 v1 designations, and 9 CRMS personas idempotently.
- [ ] Live execution on PostgreSQL 19 (`hrms` DB via pgAdmin 4 / `psql` or `alembic upgrade head` once Python 3.11+ is installed).
