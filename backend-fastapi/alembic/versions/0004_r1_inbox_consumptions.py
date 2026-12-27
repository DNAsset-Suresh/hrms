"""Create hr_inbox_event_consumptions ledger table for idempotent inbox payouts.

Revision ID: 0004_r1_inbox_consumptions
Revises: 0003_r1_user_notifications
Create Date: 2026-12-27 02:00:00
"""

from __future__ import annotations

from alembic import op

revision = "0004_r1_inbox_consumptions"
down_revision = "0003_r1_user_notifications"
branch_labels = None
depends_on = None


def upgrade() -> None:
    """Create RLS-protected hr_inbox_event_consumptions table and indexes."""
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS hr_inbox_event_consumptions (
            consumption_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            message_id VARCHAR(120) NOT NULL REFERENCES hr_inbox_events(message_id),
            consumer_name VARCHAR(40) NOT NULL,
            company_id UUID NOT NULL REFERENCES hr_companies(company_id),
            payroll_run_id UUID NOT NULL REFERENCES hr_payroll_runs(payroll_run_id),
            consumed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            CONSTRAINT uq_hr_inbox_event_consumptions_msg_consumer
                UNIQUE (message_id, consumer_name)
        );
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_hr_inbox_event_consumptions_run
            ON hr_inbox_event_consumptions (payroll_run_id);
        CREATE INDEX IF NOT EXISTS ix_hr_inbox_event_consumptions_company
            ON hr_inbox_event_consumptions (company_id, consumed_at DESC);
        """
    )
    op.execute(
        """
        ALTER TABLE hr_inbox_event_consumptions ENABLE ROW LEVEL SECURITY;
        ALTER TABLE hr_inbox_event_consumptions FORCE ROW LEVEL SECURITY;
        DROP POLICY IF EXISTS p_hr_inbox_event_consumptions_company ON hr_inbox_event_consumptions;
        CREATE POLICY p_hr_inbox_event_consumptions_company ON hr_inbox_event_consumptions
            USING (fn_hrms_rls_company_match(company_id))
            WITH CHECK (fn_hrms_rls_company_match(company_id));
        """
    )


def downgrade() -> None:
    """Drop hr_inbox_event_consumptions table."""
    op.execute("DROP TABLE IF EXISTS hr_inbox_event_consumptions CASCADE;")
