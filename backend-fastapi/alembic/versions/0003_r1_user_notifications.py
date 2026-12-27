"""Add hr_user_notifications table with PG19 RLS policy for in-app inbox.

Revision ID: 0003_r1_user_notifications
Revises: 0002_r1_partitions_2027_12
Create Date: 2026-12-26 13:05:00
"""

from __future__ import annotations

from alembic import op

revision = "0003_r1_user_notifications"
down_revision = "0002_r1_partitions_2027_12"
branch_labels = None
depends_on = None


def upgrade() -> None:
    """Create hr_user_notifications table, inbox index, and company RLS policy."""
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS hr_user_notifications (
            notification_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            company_id UUID NOT NULL REFERENCES hr_companies(company_id),
            recipient_user_id UUID NOT NULL,
            notif_type VARCHAR(40) NOT NULL,
            title VARCHAR(200) NOT NULL,
            message TEXT NOT NULL,
            related_entity VARCHAR(60) NULL,
            related_id VARCHAR(64) NULL,
            action_url VARCHAR(300) NULL,
            metadata_json JSONB NULL,
            is_read BOOLEAN NOT NULL DEFAULT FALSE,
            read_at TIMESTAMPTZ NULL,
            dismissed_at TIMESTAMPTZ NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS ix_hr_user_notifications_inbox
            ON hr_user_notifications (company_id, recipient_user_id, dismissed_at, created_at DESC);
        ALTER TABLE hr_user_notifications ENABLE ROW LEVEL SECURITY;
        ALTER TABLE hr_user_notifications FORCE ROW LEVEL SECURITY;
        DROP POLICY IF EXISTS p_hr_user_notifications_company ON hr_user_notifications;
        CREATE POLICY p_hr_user_notifications_company ON hr_user_notifications
            USING (fn_hrms_rls_company_match(company_id));
        """
    )


def downgrade() -> None:
    """Drop hr_user_notifications policy, index, and table cleanly."""
    op.execute(
        """
        DROP POLICY IF EXISTS p_hr_user_notifications_company ON hr_user_notifications;
        DROP INDEX IF EXISTS ix_hr_user_notifications_inbox;
        DROP TABLE IF EXISTS hr_user_notifications;
        """
    )
