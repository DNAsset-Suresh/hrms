"""Add HR-FR-001 company/branch status CHECK constraints and lookup indexes.

Revision ID: 0005_hr_fr_001_constraints
Revises: 0004_r1_inbox_consumptions
Create Date: 2026-12-27 17:30:00
"""

from __future__ import annotations

from alembic import op

revision = "0005_hr_fr_001_constraints"
down_revision = "0004_r1_inbox_consumptions"
branch_labels = None
depends_on = None


def upgrade() -> None:
    """Apply safe company/branch status checks, date ordering checks, and query indexes."""
    op.execute(
        """
        DO $$
        BEGIN
            IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_hr_companies_status') THEN
                ALTER TABLE hr_companies
                    ADD CONSTRAINT ck_hr_companies_status
                    CHECK (company_status IN ('PLANNED', 'ACTIVE', 'INACTIVE'));
            END IF;
            IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_hr_branches_status') THEN
                ALTER TABLE hr_branches
                    ADD CONSTRAINT ck_hr_branches_status
                    CHECK (branch_status IN ('PLANNED', 'ACTIVE', 'CLOSED'));
            END IF;
            IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_hr_branches_pattern') THEN
                ALTER TABLE hr_branches
                    ADD CONSTRAINT ck_hr_branches_pattern
                    CHECK (reporting_pattern IN ('HEAD_OFFICE', 'LARGE_BRANCH', 'SMALL_BRANCH')) NOT VALID;
            END IF;
            IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_hr_branches_dates') THEN
                ALTER TABLE hr_branches
                    ADD CONSTRAINT ck_hr_branches_dates
                    CHECK (closed_on IS NULL OR opened_on IS NULL OR closed_on >= opened_on);
            END IF;
        END
        $$;
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_hr_companies_status
            ON hr_companies (company_status, company_code);
        CREATE INDEX IF NOT EXISTS ix_hr_branches_company_status
            ON hr_branches (company_id, branch_status, branch_code);
        """
    )


def downgrade() -> None:
    """Drop HR-FR-001 constraints and lookup indexes cleanly without touching table data."""
    op.execute("DROP INDEX IF EXISTS ix_hr_branches_company_status;")
    op.execute("DROP INDEX IF EXISTS ix_hr_companies_status;")
    op.execute("ALTER TABLE hr_branches DROP CONSTRAINT IF EXISTS ck_hr_branches_dates;")
    op.execute("ALTER TABLE hr_branches DROP CONSTRAINT IF EXISTS ck_hr_branches_pattern;")
    op.execute("ALTER TABLE hr_branches DROP CONSTRAINT IF EXISTS ck_hr_branches_status;")
    op.execute("ALTER TABLE hr_companies DROP CONSTRAINT IF EXISTS ck_hr_companies_status;")
