-- ============================================================================
-- Local PostgreSQL 19 Bootstrap for BTP HRMS
-- Run as 'postgres' superuser in pgAdmin 4 Query Tool or psql.
-- Note: Run Part 1 first, then Part 2 (CREATE DATABASE cannot run inside a DO block).
-- ============================================================================

-- Part 1: Create application role
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hrms_app') THEN
        CREATE ROLE hrms_app LOGIN PASSWORD 'hrms_local_dev_password';
    END IF;
END
$$;

-- Part 2 (pgAdmin 4): Run the CREATE DATABASE statement below if database 'hrms' does not exist:
-- CREATE DATABASE hrms OWNER hrms_app ENCODING 'UTF8';
-- Then connect pgAdmin 4 Query Tool to database 'hrms' and execute:
--   1. backend-fastapi/sql/001_hrms_schema.sql
--   2. backend-fastapi/sql/002_seed_reference_data.sql
