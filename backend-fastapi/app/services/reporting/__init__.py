"""HR Reporting Projections, Small-Cell Suppression & Purpose-Logged Exports package (Module H11)."""

from app.services.reporting.projections import (
    BOARD_GRANULAR_DIMENSIONS,
    CTO_DENIED_METRICS,
    DEFAULT_EXPORT_TTL_HOURS,
    MIN_CONSOLIDATED_GROUP_SIZE,
    PAYROLL_METRICS,
    _assert_metric_allowed,
    aggregate_executive_metrics,
    assert_dimensions_permitted_for_caller,
    assert_metric_allowed,
    filter_and_suppress_projections,
    get_executive_summary,
    query_workforce_metrics,
)
from app.services.reporting.refresh_exports import (
    create_export_job,
    expire_stale_export_jobs,
    list_export_jobs,
    refresh_reporting_projections,
)

__all__ = [
    "BOARD_GRANULAR_DIMENSIONS",
    "CTO_DENIED_METRICS",
    "DEFAULT_EXPORT_TTL_HOURS",
    "MIN_CONSOLIDATED_GROUP_SIZE",
    "PAYROLL_METRICS",
    "_assert_metric_allowed",
    "aggregate_executive_metrics",
    "assert_dimensions_permitted_for_caller",
    "assert_metric_allowed",
    "create_export_job",
    "expire_stale_export_jobs",
    "filter_and_suppress_projections",
    "get_executive_summary",
    "list_export_jobs",
    "query_workforce_metrics",
    "refresh_reporting_projections",
]
