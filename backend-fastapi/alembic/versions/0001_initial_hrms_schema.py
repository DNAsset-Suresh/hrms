"""Initial BTP HRMS PostgreSQL schema (78 tables + outbox/inbox + RLS + partitions).

Revision ID: 0001_initial_hrms_schema
Revises:
Create Date: 2026-12-24 13:45:00
"""

from pathlib import Path

from alembic import op

revision = "0001_initial_hrms_schema"
down_revision = None
branch_labels = None
depends_on = None

SQL_DIR = Path(__file__).resolve().parents[2] / "sql"


def upgrade() -> None:
    """Create all 78 HRMS tables, outbox/inbox, partitions, triggers, RLS, and reference seeds."""
    schema_sql = (SQL_DIR / "001_hrms_schema.sql").read_text(encoding="utf-8")
    seed_sql = (SQL_DIR / "002_seed_reference_data.sql").read_text(encoding="utf-8")
    op.execute(schema_sql)
    op.execute(seed_sql)


def downgrade() -> None:
    """Drop all BTP HRMS tables, functions, and triggers in reverse dependency order."""
    tables = [
        "hr_inbox_events",
        "hr_outbox_events",
        "hr_access_grants",
        "hr_persona_catalogue",
        "franchise_territories",
        "franchise_agreements",
        "hr_franchises",
        "hr_worker_locations",
        "hr_branch_districts",
        "hr_export_jobs",
        "hr_reporting_projection",
        "hr_ai_interactions",
        "hr_restricted_access_log",
        "hr_policy_decisions",
        "hr_access_recertifications",
        "hr_role_mappings",
        "hr_reviews",
        "hr_goals",
        "hr_sop_acknowledgements",
        "hr_sop_publications",
        "hr_kpi_results",
        "hr_kpis",
        "hr_payroll_exports",
        "hr_payslips",
        "hr_payroll_result_lines",
        "hr_payroll_results",
        "hr_payroll_runs",
        "hr_payroll_periods",
        "hr_statutory_rules",
        "hr_employee_salaries",
        "hr_salary_structure_components",
        "hr_salary_structures",
        "hr_salary_components",
        "hr_leave_documents",
        "hr_leave_approvals",
        "hr_leave_balance_ledger",
        "hr_leave_requests",
        "hr_leave_policies",
        "hr_leave_types",
        "hr_attendance_regularisations",
        "hr_attendance_exceptions",
        "hr_attendance_imports",
        "hr_attendance_records",
        "hr_attendance_periods",
        "hr_holidays",
        "hr_holiday_calendars",
        "hr_shift_assignments",
        "hr_shifts",
        "hr_access_provisioning_requests",
        "hr_separations",
        "hr_lifecycle_events",
        "hr_checklist_items",
        "hr_checklists",
        "hr_checklist_templates",
        "hr_offers",
        "hr_interviews",
        "hr_applications",
        "hr_candidates",
        "hr_approvals",
        "hr_requisitions",
        "hr_employee_change_requests",
        "hr_employee_documents",
        "hr_employee_bank_accounts",
        "hr_employee_statutory_ids",
        "hr_employee_contacts",
        "hr_employee_assignments",
        "hr_board_documents",
        "hr_board_meetings",
        "hr_board_members",
        "hr_reporting_lines",
        "hr_employees",
        "hr_positions",
        "hr_teams",
        "hr_departments",
        "hr_branches",
        "hr_designations",
        "hr_grades",
        "hr_companies",
        "hr_access_scopes",
        "hr_sensitivity_classes",
    ]
    for table in tables:
        op.execute(f"DROP TABLE IF EXISTS {table} CASCADE;")
    op.execute("DROP FUNCTION IF EXISTS fn_hrms_prevent_mutation() CASCADE;")
    op.execute("DROP FUNCTION IF EXISTS fn_hrms_rls_company_match(UUID) CASCADE;")
    op.execute("DROP FUNCTION IF EXISTS fn_hrms_rls_branch_match(UUID) CASCADE;")
