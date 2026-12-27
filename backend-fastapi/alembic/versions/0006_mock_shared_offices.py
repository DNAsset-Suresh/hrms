"""Create mock_shared_offices, the stand-in for Shared Core's office master in mock mode.

Revision ID: 0006_mock_shared_offices
Revises: 0005_hr_fr_001_constraints
Create Date: 2026-12-27 21:00:00
"""

from __future__ import annotations

from alembic import op

revision = "0006_mock_shared_offices"
down_revision = "0005_hr_fr_001_constraints"
branch_labels = None
depends_on = None


def upgrade() -> None:
    """Create the table empty; sample rows belong to sql/004_dev_seed_mock_offices.sql."""
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS mock_shared_offices (
            office_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            organisation_id UUID NOT NULL,
            office_code VARCHAR(30) NOT NULL,
            office_name VARCHAR(160) NOT NULL,
            office_status VARCHAR(10) NOT NULL DEFAULT 'ACTIVE',
            parent_office_id UUID,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            CONSTRAINT uq_mock_shared_offices_org_code UNIQUE (organisation_id, office_code),
            CONSTRAINT ck_mock_shared_offices_status CHECK (office_status IN ('ACTIVE', 'INACTIVE')),
            CONSTRAINT ck_mock_shared_offices_org
                CHECK (organisation_id <> '00000000-0000-0000-0000-000000000000')
        );
        """
    )


def downgrade() -> None:
    """Drop the mock-only table; no HRMS table refers to it."""
    op.execute("DROP TABLE IF EXISTS mock_shared_offices;")
