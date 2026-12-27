"""Module H7 — Payroll Engine, SoD Finalisation, Payslips & BTP FMS Boundary Services."""

from app.services.payroll.calculator import (
    BASIC_SHARE_OF_CTC,
    MONTHS_PER_YEAR,
    VARIANCE_NOTE_THRESHOLD_PCT,
    compute_prorated_gross,
    compute_variance_pct,
)
from app.services.payroll.fms_handoff import (
    create_payroll_export,
    get_company_payroll_run,
    get_fms_boundary_projections,
    get_run_results_for_fms,
    ingest_fms_event,
    list_branch_payroll_results,
    list_my_payslips,
)
from app.services.payroll.queries import (
    list_employee_salaries,
    list_payroll_periods,
    list_payroll_runs,
    list_salary_components,
    list_salary_structures,
    list_statutory_rules,
)
from app.services.payroll.runs import (
    FINALISE_ALLOWED_ROLES,
    FINALISE_DISALLOWED_ROLES,
    assert_finaliser_allowed,
    execute_payroll_run,
    finalise_payroll_run,
    submit_payroll_run,
)
from app.services.payroll.structures import (
    assign_employee_salary,
    create_payroll_period,
    create_salary_component,
    create_salary_structure,
    create_statutory_rule,
)

__all__ = [
    "BASIC_SHARE_OF_CTC",
    "FINALISE_ALLOWED_ROLES",
    "FINALISE_DISALLOWED_ROLES",
    "MONTHS_PER_YEAR",
    "VARIANCE_NOTE_THRESHOLD_PCT",
    "assert_finaliser_allowed",
    "assign_employee_salary",
    "compute_prorated_gross",
    "compute_variance_pct",
    "create_payroll_export",
    "create_payroll_period",
    "create_salary_component",
    "create_salary_structure",
    "create_statutory_rule",
    "execute_payroll_run",
    "finalise_payroll_run",
    "get_company_payroll_run",
    "get_fms_boundary_projections",
    "get_run_results_for_fms",
    "ingest_fms_event",
    "list_branch_payroll_results",
    "list_employee_salaries",
    "list_my_payslips",
    "list_payroll_periods",
    "list_payroll_runs",
    "list_salary_components",
    "list_salary_structures",
    "list_statutory_rules",
    "submit_payroll_run",
]
