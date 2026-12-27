"""Give role mappings a chosen access role, a status and a proposer (HR-FR-003, ADR-0027).

Revision ID: 0007_role_mapping_status
Revises: 0006_mock_shared_offices
Create Date: 2026-12-27 23:00:00
"""

from __future__ import annotations

from alembic import op

revision = "0007_role_mapping_status"
down_revision = "0006_mock_shared_offices"
branch_labels = None
depends_on = None

_NOBODY = "00000000-0000-0000-0000-000000000000"

# The role names that existed when this ran. Older mappings took their role from the title code.
_ROLE_CODES = (
    "BOARD_CHAIRPERSON", "BOARD_MEMBER", "CEO", "CTO", "CFO", "CMO", "COO", "OVERALL_ADMIN",
    "FINANCIAL_ADMIN", "HR_ADMIN", "LEGAL_ADMIN", "DEPARTMENT_HEAD", "DEPARTMENT_MANAGER",
    "TEAM_LEAD", "BRANCH_SUPERVISOR", "BRANCH_MANAGER", "ASSOCIATE_FINANCE_OFFICER",
    "ASSOCIATE_LEGAL_OFFICER", "SITE_INSPECTION_OFFICER", "EMPLOYEE", "DEPARTMENT_EMPLOYEE",
    "BRANCH_DEPT_MANAGER", "BRANCH_TEAM_LEAD",
)


def upgrade() -> None:
    """Add the columns, keep existing mappings working, then add the rules."""
    op.execute(
        """
        ALTER TABLE hr_role_mappings
            ADD COLUMN IF NOT EXISTS role_code VARCHAR(40),
            ADD COLUMN IF NOT EXISTS mapping_status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
            ADD COLUMN IF NOT EXISTS proposed_by_user_id UUID,
            ALTER COLUMN approved_by_user_id DROP NOT NULL,
            ALTER COLUMN valid_from DROP NOT NULL;
        """
    )
    op.execute(
        f"""
        UPDATE hr_role_mappings SET
            proposed_by_user_id = COALESCE(created_by_user_id, '{_NOBODY}'),
            mapping_status = CASE
                WHEN approved_by_user_id = '{_NOBODY}' THEN 'PENDING'
                WHEN valid_until IS NOT NULL AND valid_until <= now() THEN 'CLOSED'
                ELSE 'APPROVED'
            END,
            approved_by_user_id = NULLIF(approved_by_user_id, '{_NOBODY}');
        """
    )
    codes = ", ".join(f"'{code}'" for code in _ROLE_CODES)
    op.execute(
        f"""
        UPDATE hr_role_mappings m SET role_code = upper(d.designation_code)
        FROM hr_designations d
        WHERE d.designation_id = m.designation_id AND upper(d.designation_code) IN ({codes});
        """
    )
    op.execute(
        """
        ALTER TABLE hr_role_mappings
            ALTER COLUMN proposed_by_user_id SET NOT NULL,
            ADD CONSTRAINT ck_hr_role_mappings_status
                CHECK (mapping_status IN ('PENDING', 'APPROVED', 'REJECTED', 'CLOSED')),
            ADD CONSTRAINT ck_hr_role_mappings_approved
                CHECK (mapping_status <> 'APPROVED'
                       OR (approved_by_user_id IS NOT NULL AND valid_from IS NOT NULL)),
            ADD CONSTRAINT ck_hr_role_mappings_second_person
                CHECK (approved_by_user_id IS DISTINCT FROM proposed_by_user_id);
        """
    )


def downgrade() -> None:
    """Return to the sentinel form; rejected mappings become pending ones."""
    op.execute(
        f"""
        ALTER TABLE hr_role_mappings DROP CONSTRAINT IF EXISTS ck_hr_role_mappings_second_person;
        UPDATE hr_role_mappings SET
            approved_by_user_id = COALESCE(approved_by_user_id, '{_NOBODY}'),
            valid_from = COALESCE(valid_from, created_at);
        ALTER TABLE hr_role_mappings
            DROP CONSTRAINT IF EXISTS ck_hr_role_mappings_status,
            DROP CONSTRAINT IF EXISTS ck_hr_role_mappings_approved,
            DROP CONSTRAINT IF EXISTS ck_hr_role_mappings_second_person,
            DROP COLUMN IF EXISTS role_code,
            DROP COLUMN IF EXISTS mapping_status,
            DROP COLUMN IF EXISTS proposed_by_user_id,
            ALTER COLUMN approved_by_user_id SET NOT NULL,
            ALTER COLUMN valid_from SET NOT NULL;
        """
    )
