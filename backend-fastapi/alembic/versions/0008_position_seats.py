"""Make a position one seat whose status follows its holder (HR-FR-004, ADR-0028 to 0030).

Revision ID: 0008_position_seats
Revises: 0007_role_mapping_status
Create Date: 2026-12-28 09:00:00
"""

from __future__ import annotations

from alembic import op

revision = "0008_position_seats"
down_revision = "0007_role_mapping_status"
branch_labels = None
depends_on = None


def upgrade() -> None:
    """Repair stored rows, then add the two database rules."""
    # A separated employee must not keep a seat (older disabled-login events left them open).
    op.execute(
        """
        UPDATE hr_employee_assignments a
        SET valid_until = GREATEST(COALESCE(e.separation_date, CURRENT_DATE), a.valid_from)
        FROM hr_employees e
        WHERE e.employee_id = a.employee_id AND e.employee_status = 'SEPARATED'
          AND a.valid_until IS NULL AND a.position_id IS NOT NULL;
        """
    )
    # Choosing which person keeps a shared seat is an HR decision, so stop and list them.
    op.execute(
        """
        DO $$
        DECLARE shared TEXT;
        BEGIN
            SELECT string_agg(p.position_code, ', ') INTO shared FROM hr_positions p
            WHERE (SELECT count(*) FROM hr_employee_assignments a
                   WHERE a.position_id = p.position_id AND a.valid_until IS NULL) > 1;
            IF shared IS NOT NULL THEN
                RAISE EXCEPTION 'These positions have more than one open assignment: %', shared;
            END IF;
        END $$;
        """
    )
    op.execute(
        """
        CREATE UNIQUE INDEX IF NOT EXISTS uq_hr_assignments_open_position
        ON hr_employee_assignments (position_id)
        WHERE position_id IS NOT NULL AND valid_until IS NULL;
        """
    )
    op.execute(
        """
        UPDATE hr_positions p SET position_status = CASE
            WHEN upper(p.position_status) IN ('FROZEN', 'CLOSED') THEN upper(p.position_status)
            WHEN EXISTS (
                SELECT 1 FROM hr_employee_assignments a
                JOIN hr_employees e ON e.employee_id = a.employee_id
                WHERE a.position_id = p.position_id
                  AND e.employee_status NOT IN ('PRE_JOINING', 'SEPARATED')
                  AND a.valid_from <= CURRENT_DATE
                  AND (a.valid_until IS NULL OR a.valid_until >= CURRENT_DATE)
            ) THEN 'FILLED'
            ELSE 'VACANT'
        END;
        ALTER TABLE hr_positions DROP CONSTRAINT IF EXISTS ck_hr_positions_status;
        ALTER TABLE hr_positions ADD CONSTRAINT ck_hr_positions_status
            CHECK (position_status IN ('VACANT', 'FILLED', 'FROZEN', 'CLOSED'));
        """
    )


def downgrade() -> None:
    """Remove the rules; repaired rows stay as they are."""
    op.execute("ALTER TABLE hr_positions DROP CONSTRAINT IF EXISTS ck_hr_positions_status;")
    op.execute("DROP INDEX IF EXISTS uq_hr_assignments_open_position;")
