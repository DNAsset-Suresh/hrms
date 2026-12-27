"""Extend hr_policy_decisions monthly partitions through 2027-12 for HR R1.

Revision ID: 0002_r1_partitions_2027_12
Revises: 0001_initial_hrms_schema
Create Date: 2026-12-26 11:40:00
"""

from __future__ import annotations

from alembic import op

revision = "0002_r1_partitions_2027_12"
down_revision = "0001_initial_hrms_schema"
branch_labels = None
depends_on = None

_MONTH_WINDOWS: tuple[tuple[str, str, str], ...] = (
    ("hr_policy_decisions_2027_04", "2027-04-01T00:00:00Z", "2027-05-01T00:00:00Z"),
    ("hr_policy_decisions_2027_05", "2027-05-01T00:00:00Z", "2027-06-01T00:00:00Z"),
    ("hr_policy_decisions_2027_06", "2027-06-01T00:00:00Z", "2027-07-01T00:00:00Z"),
    ("hr_policy_decisions_2027_07", "2027-07-01T00:00:00Z", "2027-08-01T00:00:00Z"),
    ("hr_policy_decisions_2027_08", "2027-08-01T00:00:00Z", "2027-09-01T00:00:00Z"),
    ("hr_policy_decisions_2027_09", "2027-09-01T00:00:00Z", "2027-10-01T00:00:00Z"),
    ("hr_policy_decisions_2027_10", "2027-10-01T00:00:00Z", "2027-11-01T00:00:00Z"),
    ("hr_policy_decisions_2027_11", "2027-11-01T00:00:00Z", "2027-12-01T00:00:00Z"),
    ("hr_policy_decisions_2027_12", "2027-12-01T00:00:00Z", "2028-01-01T00:00:00Z"),
)


def upgrade() -> None:
    """Create 2027-04..2027-12 audit partitions and enforce tenant company check in branch RLS."""
    for table_name, start_iso, end_iso in _MONTH_WINDOWS:
        op.execute(
            f"CREATE TABLE IF NOT EXISTS {table_name} "
            f"PARTITION OF hr_policy_decisions "
            f"FOR VALUES FROM ('{start_iso}') TO ('{end_iso}');"
        )
    op.execute(
        """
        CREATE OR REPLACE FUNCTION fn_hrms_rls_branch_match(row_branch_id UUID)
        RETURNS BOOLEAN AS $$
        DECLARE
            branches TEXT;
            cid TEXT;
        BEGIN
            IF current_setting('app.bypass_rls', true) = 'true' THEN
                RETURN TRUE;
            END IF;
            cid := NULLIF(current_setting('app.current_company_id', true), '');
            IF cid IS NULL THEN
                RETURN FALSE;
            END IF;
            branches := NULLIF(current_setting('app.current_branch_ids', true), '');
            IF branches IS NULL THEN
                RETURN FALSE;
            END IF;
            IF branches = '*' THEN
                RETURN EXISTS (
                    SELECT 1 FROM hr_branches b
                    WHERE b.branch_id = row_branch_id
                      AND b.company_id = cid::UUID
                );
            END IF;
            RETURN row_branch_id = ANY(string_to_array(branches, ',')::UUID[])
               AND EXISTS (
                    SELECT 1 FROM hr_branches b
                    WHERE b.branch_id = row_branch_id
                      AND b.company_id = cid::UUID
               );
        END;
        $$ LANGUAGE plpgsql STABLE;
        """
    )


def downgrade() -> None:
    """Drop the 2027-04..2027-12 audit partitions."""
    for table_name, _, _ in reversed(_MONTH_WINDOWS):
        op.execute(f"DROP TABLE IF EXISTS {table_name};")
