"""Submodule B3.2b — Organisation chart projection and export serializers (Module H1)."""

from __future__ import annotations

import csv
import html
import io
from collections.abc import Sequence
from typing import Any, Literal

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.models.h1_org import HrBranches, HrDepartments, HrDesignations, HrReportingLines
from app.models.h2_employees import HrEmployeeAssignments, HrEmployees
from app.schemas.org import OrgChartEdge, OrgChartNode, OrgChartResponse


async def _fetch_org_chart_rows(session: AsyncSession, caller: CallerIdentity) -> Sequence[Any]:
    stmt = (
        select(
            HrEmployees.employee_id,
            HrEmployees.employee_number,
            HrEmployees.first_name,
            HrEmployees.last_name,
            HrDesignations.title,
            HrBranches.branch_id,
            HrBranches.branch_name,
            HrDepartments.department_name,
        )
        .join(
            HrEmployeeAssignments,
            (HrEmployeeAssignments.employee_id == HrEmployees.employee_id)
            & (HrEmployeeAssignments.is_primary.is_(True))
            & (HrEmployeeAssignments.valid_until.is_(None)),
        )
        .join(HrDesignations, HrDesignations.designation_id == HrEmployeeAssignments.designation_id)
        .join(HrBranches, HrBranches.branch_id == HrEmployeeAssignments.branch_id)
        .outerjoin(HrDepartments, HrDepartments.department_id == HrEmployeeAssignments.department_id)
        .where(HrEmployees.company_id == caller.company_id, HrEmployees.employee_status != "SEPARATED")
        .order_by(HrEmployees.employee_number.asc())
    )
    if "BRANCH_MANAGER" in caller.roles and caller.assigned_branch_ids and "HR_ADMIN" not in caller.roles:
        stmt = stmt.where(HrBranches.branch_id.in_(caller.assigned_branch_ids))
    return (await session.execute(stmt)).all()


# @nist ac-3 "Enforce caller branch ABAC scope on directory org-chart projection"
async def get_org_chart(session: AsyncSession, caller: CallerIdentity) -> OrgChartResponse:
    """Build directory-only org chart filtered by caller ABAC scope (HR-FSD-005)."""
    rows = await _fetch_org_chart_rows(session, caller)
    visible_ids = {r.employee_id for r in rows}
    nodes = [
        OrgChartNode(
            employee_id=r.employee_id,
            employee_number=r.employee_number,
            display_name=f"{r.first_name} {r.last_name}".strip(),
            designation_title=r.title,
            branch_id=r.branch_id,
            branch_name=r.branch_name,
            department_name=r.department_name,
        )
        for r in rows
    ]
    if not visible_ids:
        return OrgChartResponse(nodes=nodes, edges=[])

    edges_raw = (
        await session.execute(
            select(HrReportingLines).where(
                HrReportingLines.valid_until.is_(None),
                HrReportingLines.employee_id.in_(visible_ids),
                HrReportingLines.manager_employee_id.in_(visible_ids),
            )
        )
    ).scalars().all()
    edges = [
        OrgChartEdge(
            employee_id=e.employee_id,
            manager_employee_id=e.manager_employee_id,
            line_type=e.line_type,  # type: ignore[arg-type]
            purpose_code=e.purpose_code,
        )
        for e in edges_raw
    ]
    return OrgChartResponse(nodes=nodes, edges=edges)


def _safe_csv_cell(value: str | None) -> str:
    """Neutralize spreadsheet formula triggers before emitting CSV fields (@nist si-10)."""
    text_val = value or ""
    if text_val and text_val[0] in ("=", "+", "-", "@", "\t", "\r"):
        return f"'{text_val}"
    return text_val


def _render_org_chart_csv(chart: OrgChartResponse) -> bytes:
    manager_map = {
        edge.employee_id: str(edge.manager_employee_id)
        for edge in chart.edges
        if edge.line_type == "SOLID"
    }
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(
        [
            "employee_id",
            "employee_number",
            "display_name",
            "designation_title",
            "branch_name",
            "department_name",
            "solid_manager_employee_id",
        ]
    )
    for node in chart.nodes:
        writer.writerow([
            str(node.employee_id),
            _safe_csv_cell(node.employee_number),
            _safe_csv_cell(node.display_name),
            _safe_csv_cell(node.designation_title),
            _safe_csv_cell(node.branch_name),
            _safe_csv_cell(node.department_name),
            manager_map.get(node.employee_id, ""),
        ])
    return buf.getvalue().encode("utf-8")


def _render_org_chart_svg(chart: OrgChartResponse) -> bytes:
    row_h = 44
    height = max(120, 60 + len(chart.nodes) * row_h)
    lines = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="760" height="{height}" viewBox="0 0 760 {height}">',
        '<rect width="100%" height="100%" fill="#f8fafc" />',
        '<text x="20" y="32" font-family="sans-serif" font-size="16" font-weight="bold" fill="#0f172a">BTP Organisation Chart</text>',
    ]
    for idx, node in enumerate(chart.nodes):
        y = 52 + idx * row_h
        label = html.escape(f"{node.employee_number} — {node.display_name} ({node.designation_title} | {node.branch_name})")
        lines.append(f'<rect x="20" y="{y}" width="720" height="34" rx="6" fill="#ffffff" stroke="#cbd5e1" />')
        lines.append(f'<text x="32" y="{y + 22}" font-family="sans-serif" font-size="12" fill="#1e293b">{label}</text>')
    lines.append("</svg>")
    return "\n".join(lines).encode("utf-8")


async def export_org_chart(
    session: AsyncSession, caller: CallerIdentity, *, export_format: Literal["json", "csv", "svg"] = "json"
) -> tuple[bytes, str, str]:
    """Export ABAC-filtered org chart in JSON, formula-safe CSV, or SVG format (HR-FSD-005)."""
    chart = await get_org_chart(session, caller)
    if export_format == "csv":
        return _render_org_chart_csv(chart), "text/csv; charset=utf-8", "org-chart.csv"
    if export_format == "svg":
        return _render_org_chart_svg(chart), "image/svg+xml; charset=utf-8", "org-chart.svg"
    return chart.model_dump_json(indent=2).encode("utf-8"), "application/json", "org-chart.json"
