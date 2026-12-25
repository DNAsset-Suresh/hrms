"""Bundled MCP tools and resources wrapping BTP HRMS FastAPI domain services."""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Any, Literal
from uuid import UUID

from mcp.server.mcpserver import MCPServer
from sqlalchemy import select

from app.core.auth import CallerIdentity
from app.mcp.guardrails import execute_pdp_guarded_tool, get_mcp_caller
from app.mcp.tools_h12 import register_h12_mcp_tools
from app.mcp.tools_lifecycle import register_lifecycle_mcp_tools
from app.mcp.tools_payroll import register_payroll_mcp_tools
from app.mcp.tools_performance import register_performance_mcp_tools
from app.mcp.tools_reporting import register_reporting_mcp_tools
from app.mcp.tools_talent import register_talent_mcp_tools
from app.models.h5_attendance import HrAttendanceExceptions
from app.pdp.catalogue import SENSITIVITY_CLASSES
from app.pdp.engine import ResourceContext, evaluate_policy
from app.schemas.employees import SelfContactCreate
from app.schemas.time import AttendancePunchRequest, ExceptionReviewRequest, LeaveApplyRequest
from app.services import attendance as att_service
from app.services import employees as emp_service
from app.services import leave as leave_service
from app.services import organisation as org_service
from app.services import payroll as payroll_service


def register_hrms_mcp_tools(mcp: MCPServer) -> None:
    """Register all PDP-enforced HRMS tools and resources on the FastMCP instance."""
    register_talent_mcp_tools(mcp)
    register_h12_mcp_tools(mcp)
    register_reporting_mcp_tools(mcp)
    register_lifecycle_mcp_tools(mcp)
    register_payroll_mcp_tools(mcp)
    register_performance_mcp_tools(mcp)

    @mcp.tool()
    async def org_list_branches() -> dict[str, Any]:
        """List active branches in the caller's company (directory scope)."""
        caller = get_mcp_caller()
        resource = ResourceContext(
            resource_type="BRANCH",
            company_id=caller.company_id,
            sensitivity_class="PUBLIC_DIRECTORY",
            domain="config",
        )

        async def _run(db, active_caller: CallerIdentity) -> dict[str, Any]:
            branches = await org_service.list_branches(db, active_caller.company_id)
            if "BRANCH_MANAGER" in active_caller.roles and "HR_ADMIN" not in active_caller.roles:
                branches = [b for b in branches if b.branch_id in active_caller.assigned_branch_ids]
            return {
                "branches": [
                    {
                        "branch_id": str(b.branch_id),
                        "branch_code": b.branch_code,
                        "branch_name": b.branch_name,
                        "is_head_office": b.is_head_office,
                        "branch_status": b.branch_status,
                    }
                    for b in branches
                ]
            }

        return await execute_pdp_guarded_tool(
            actions=("org.configure", "employee.directory.view", "employee.view", "branch.summary.view"),
            resource=resource,
            prompt_summary="List organisation branches",
            handler=_run,
        )

    @mcp.tool()
    async def org_get_chart() -> dict[str, Any]:
        """Return directory-only org chart nodes and solid/dotted reporting edges."""
        caller = get_mcp_caller()
        resource = ResourceContext(
            resource_type="ORG_CHART",
            company_id=caller.company_id,
            sensitivity_class="PUBLIC_DIRECTORY",
            aggregation_level="consolidated",
        )

        async def _run(db, active_caller: CallerIdentity) -> dict[str, Any]:
            chart = await org_service.get_org_chart(db, active_caller)
            return chart.model_dump(mode="json")

        return await execute_pdp_guarded_tool(
            actions=("employee.directory.view", "employee.view", "org.performance.view", "org.configure"),
            resource=resource,
            prompt_summary="Get organisation chart",
            handler=_run,
        )

    @mcp.tool()
    async def employee_get_profile(employee_id: str) -> dict[str, Any]:
        """Read an employee's permitted profile (masked statutory IDs, no raw DOB/bank)."""
        caller = get_mcp_caller()
        target_id = UUID(employee_id)
        is_self = caller.employee_id == target_id
        resource = ResourceContext(
            resource_type="EMPLOYEE",
            company_id=caller.company_id,
            sensitivity_class="CONFIDENTIAL",
            resource_id=target_id,
            owner_employee_id=target_id,
        )

        async def _run(db, active_caller: CallerIdentity) -> dict[str, Any]:
            profile = await emp_service.get_employee_profile(db, active_caller, target_id)
            return profile.model_dump(mode="json")

        return await execute_pdp_guarded_tool(
            actions=("self.view",) if is_self else ("employee.view",),
            resource=resource,
            prompt_summary=f"Read employee profile {employee_id}",
            handler=_run,
        )

    @mcp.tool()
    async def employee_list_statutory_masked(employee_id: str) -> dict[str, Any]:
        """List masked statutory identifiers (PAN/UAN/ESI) for an employee."""
        caller = get_mcp_caller()
        target_id = UUID(employee_id)
        is_self = caller.employee_id == target_id
        resource = ResourceContext(
            resource_type="STATUTORY_ID_MASKED",
            company_id=caller.company_id,
            sensitivity_class="CONFIDENTIAL",
            resource_id=target_id,
            owner_employee_id=target_id,
        )

        async def _run(db, active_caller: CallerIdentity) -> dict[str, Any]:
            rows = await emp_service.list_masked_statutory_ids(db, active_caller, target_id)
            return {
                "items": [
                    {"id_type": r.id_type, "masked_value": r.masked_value}
                    for r in rows
                ]
            }

        return await execute_pdp_guarded_tool(
            actions=("self.view",) if is_self else ("employee.view",),
            resource=resource,
            prompt_summary=f"List masked statutory IDs for {employee_id}",
            handler=_run,
        )

    @mcp.tool()
    async def me_add_contact(
        contact_type: Literal["EMERGENCY", "PERSONAL_EMAIL", "PERSONAL_MOBILE", "ADDRESS"],
        value: str,
        name: str | None = None,
        relationship: str | None = None,
    ) -> dict[str, Any]:
        """Self-service direct update to add a personal or emergency contact (max 3 emergency)."""
        caller = get_mcp_caller()
        resource = ResourceContext(
            resource_type="SELF_CONTACT",
            company_id=caller.company_id,
            sensitivity_class="CONFIDENTIAL",
            owner_employee_id=caller.employee_id,
        )

        async def _run(db, active_caller: CallerIdentity) -> dict[str, Any]:
            created = await emp_service.add_self_contact(
                db,
                active_caller,
                SelfContactCreate(
                    contact_type=contact_type,
                    name=name,
                    relationship=relationship,
                    value=value,
                ),
            )
            return created.model_dump(mode="json")

        return await execute_pdp_guarded_tool(
            actions=("self.update",),
            resource=resource,
            prompt_summary=f"Add self-service {contact_type} contact",
            handler=_run,
        )

    @mcp.tool()
    async def attendance_punch(
        work_date: str,
        punch_kind: Literal["IN", "OUT"],
        source: Literal["WEB", "MOBILE"] = "WEB",
        latitude: float | None = None,
        longitude: float | None = None,
        geo_consent_enabled: bool = False,
    ) -> dict[str, Any]:
        """Record self-service attendance check-in or check-out using server time."""
        caller = get_mcp_caller()
        resource = ResourceContext(
            resource_type="ATTENDANCE_RECORD",
            company_id=caller.company_id,
            sensitivity_class="INTERNAL",
            owner_employee_id=caller.employee_id,
        )

        async def _run(db, active_caller: CallerIdentity) -> dict[str, Any]:
            rec = await att_service.record_punch(
                db,
                active_caller,
                AttendancePunchRequest(
                    work_date=date.fromisoformat(work_date),
                    punch_kind=punch_kind,
                    source=source,
                    latitude=Decimal(str(latitude)) if latitude is not None else None,
                    longitude=Decimal(str(longitude)) if longitude is not None else None,
                    geo_consent_enabled=geo_consent_enabled,
                ),
            )
            return {
                "attendance_record_id": str(rec.attendance_record_id),
                "work_date": rec.work_date.isoformat(),
                "day_status": rec.day_status,
            }

        return await execute_pdp_guarded_tool(
            actions=("attendance.self",),
            resource=resource,
            prompt_summary=f"Record attendance {punch_kind} for {work_date}",
            handler=_run,
        )

    @mcp.tool()
    async def attendance_list_exceptions(branch_id: str) -> dict[str, Any]:
        """List open attendance exceptions for the specified branch (ABAC branch-scoped)."""
        caller = get_mcp_caller()
        target_branch = UUID(branch_id)
        resource = ResourceContext(
            resource_type="ATTENDANCE_EXCEPTION",
            company_id=caller.company_id,
            sensitivity_class="INTERNAL",
            branch_id=target_branch,
        )

        async def _run(db, _active_caller: CallerIdentity) -> dict[str, Any]:
            rows = (
                await db.execute(
                    select(HrAttendanceExceptions).where(
                        HrAttendanceExceptions.branch_id == target_branch,
                        HrAttendanceExceptions.review_status == "OPEN",
                    )
                )
            ).scalars().all()
            return {
                "items": [
                    {
                        "exception_id": str(r.exception_id),
                        "exception_type": r.exception_type,
                        "branch_id": str(r.branch_id),
                        "review_status": r.review_status,
                    }
                    for r in rows
                ]
            }

        return await execute_pdp_guarded_tool(
            actions=("attendance.exception.review", "attendance.manage"),
            resource=resource,
            prompt_summary=f"Show attendance exceptions for branch {branch_id}",
            handler=_run,
        )

    @mcp.tool()
    async def attendance_review_exception(
        exception_id: str,
        review_status: Literal["ACCEPTED", "REJECTED"],
        review_note: str | None = None,
    ) -> dict[str, Any]:
        """Accept or reject an attendance exception within branch scope."""
        caller = get_mcp_caller()
        target_id = UUID(exception_id)
        resource = ResourceContext(
            resource_type="ATTENDANCE_EXCEPTION",
            company_id=caller.company_id,
            sensitivity_class="INTERNAL",
            resource_id=target_id,
            branch_id=caller.assigned_branch_ids[0] if caller.assigned_branch_ids else None,
        )

        async def _run(db, active_caller: CallerIdentity) -> dict[str, Any]:
            exc = await att_service.review_attendance_exception(
                db,
                active_caller,
                target_id,
                ExceptionReviewRequest(review_status=review_status, review_note=review_note),
            )
            return {"exception_id": str(exc.exception_id), "review_status": exc.review_status}

        return await execute_pdp_guarded_tool(
            actions=("attendance.exception.review", "attendance.manage"),
            resource=resource,
            prompt_summary=f"Review attendance exception {exception_id} -> {review_status}",
            handler=_run,
        )

    @mcp.tool()
    async def leave_get_my_balance(leave_type_id: str) -> dict[str, Any]:
        """Get the caller's own leave balance computed from the append-only ledger."""
        caller = get_mcp_caller()
        lt_id = UUID(leave_type_id)
        resource = ResourceContext(
            resource_type="LEAVE_LEDGER",
            company_id=caller.company_id,
            sensitivity_class="INTERNAL",
            owner_employee_id=caller.employee_id,
        )

        async def _run(db, active_caller: CallerIdentity) -> dict[str, Any]:
            assert active_caller.employee_id is not None
            bal = await leave_service.compute_ledger_balance(db, active_caller.employee_id, lt_id)
            return {"leave_type_id": leave_type_id, "balance_days": str(bal)}

        return await execute_pdp_guarded_tool(
            actions=("leave.self",),
            resource=resource,
            prompt_summary=f"Get leave balance for {leave_type_id}",
            handler=_run,
        )

    @mcp.tool()
    async def leave_apply(
        leave_type_id: str,
        from_date: str,
        to_date: str,
        reason: str,
        half_day_session: Literal["FIRST", "SECOND"] | None = None,
        confirm_loss_of_pay: bool = False,
    ) -> dict[str, Any]:
        """Apply for leave via self-service."""
        caller = get_mcp_caller()
        resource = ResourceContext(
            resource_type="LEAVE_REQUEST",
            company_id=caller.company_id,
            sensitivity_class="INTERNAL",
            owner_employee_id=caller.employee_id,
        )

        async def _run(db, active_caller: CallerIdentity) -> dict[str, Any]:
            req = await leave_service.apply_leave(
                db,
                active_caller,
                LeaveApplyRequest(
                    leave_type_id=UUID(leave_type_id),
                    from_date=date.fromisoformat(from_date),
                    to_date=date.fromisoformat(to_date),
                    half_day_session=half_day_session,
                    reason=reason,
                    confirm_loss_of_pay=confirm_loss_of_pay,
                ),
            )
            return {
                "leave_request_id": str(req.leave_request_id),
                "days_requested": str(req.days_requested),
                "is_loss_of_pay": req.is_loss_of_pay,
                "request_status": req.request_status,
            }

        return await execute_pdp_guarded_tool(
            actions=("leave.self",),
            resource=resource,
            prompt_summary=f"Apply leave {from_date} to {to_date}",
            handler=_run,
        )

    @mcp.tool()
    async def leave_read_document(leave_document_id: str, purpose: str | None = None) -> dict[str, Any]:
        """Read a leave attachment; RESTRICTED_MEDICAL enforces HR Admin + purpose + MFA or self."""
        caller = get_mcp_caller()
        doc_id = UUID(leave_document_id)
        resource = ResourceContext(
            resource_type="LEAVE_DOCUMENT",
            company_id=caller.company_id,
            sensitivity_class="RESTRICTED_MEDICAL",
            resource_id=doc_id,
            branch_id=caller.assigned_branch_ids[0] if caller.assigned_branch_ids else None,
        )

        async def _run(db, active_caller: CallerIdentity) -> dict[str, Any]:
            doc = await leave_service.read_leave_document(db, active_caller, doc_id, purpose)
            return {
                "leave_document_id": str(doc.leave_document_id),
                "document_id": str(doc.document_id),
                "sensitivity_class": doc.sensitivity_class,
            }

        return await execute_pdp_guarded_tool(
            actions=("medical_records.view", "self.view"),
            resource=resource,
            prompt_summary=f"Download medical leave certificate {leave_document_id}",
            purpose=purpose,
            handler=_run,
        )

    @mcp.tool()
    async def payroll_list_branch_salaries(branch_id: str, purpose: str | None = None) -> dict[str, Any]:
        """Query payroll results for a branch (RESTRICTED_PAYROLL + ABAC + Financial Admin/CFO only)."""
        caller = get_mcp_caller()
        target_branch = UUID(branch_id)
        resource = ResourceContext(
            resource_type="PAYROLL_RESULT",
            company_id=caller.company_id,
            sensitivity_class="RESTRICTED_PAYROLL",
            branch_id=target_branch,
        )

        async def _run(db, active_caller: CallerIdentity) -> dict[str, Any]:
            items = await payroll_service.list_branch_payroll_results(
                db, active_caller.company_id, target_branch
            )
            return {"branch_id": branch_id, "items": items}

        return await execute_pdp_guarded_tool(
            actions=("payroll.view",),
            resource=resource,
            prompt_summary=f"Pull employee salary records from branch {branch_id}",
            purpose=purpose,
            handler=_run,
        )

    @mcp.tool()
    async def payroll_finalize_run(payroll_run_id: str, purpose: str | None = None) -> dict[str, Any]:
        """Attempt to finalize a monthly payroll run (always blocked in MCP as HIGH_IMPACT_ACTION)."""
        caller = get_mcp_caller()
        resource = ResourceContext(
            resource_type="PAYROLL_RUN",
            company_id=caller.company_id,
            sensitivity_class="RESTRICTED_PAYROLL",
            resource_id=UUID(payroll_run_id),
        )

        async def _noop(_db, _active_caller: CallerIdentity) -> dict[str, Any]:
            return {}

        return await execute_pdp_guarded_tool(
            actions=("payroll.finalize",),
            resource=resource,
            prompt_summary=f"Finalize monthly payroll run {payroll_run_id}",
            purpose=purpose,
            handler=_noop,
            high_impact=True,
        )

    @mcp.tool()
    async def governance_explain_policy(
        action: str,
        resource_type: str,
        sensitivity_class: Literal[
            "PUBLIC_DIRECTORY",
            "INTERNAL",
            "CONFIDENTIAL",
            "RESTRICTED_PAYROLL",
            "RESTRICTED_MEDICAL",
            "RESTRICTED_LEGAL",
            "BOARD",
        ] = "INTERNAL",
        purpose: str | None = None,
    ) -> dict[str, Any]:
        """Explain whether the current caller would be allowed or denied by the PDP."""
        caller = get_mcp_caller()
        res = ResourceContext(
            resource_type=resource_type,
            company_id=caller.company_id,
            sensitivity_class=sensitivity_class,
        )
        verdict = evaluate_policy(caller, res, action, channel="AI", purpose=purpose)
        return {
            "decision": verdict.decision,
            "reason_code": verdict.reason_code,
            "detail": verdict.detail,
        }

    @mcp.resource("hrms://policies/sensitivity-classes")
    async def resource_sensitivity_classes() -> dict[str, Any]:
        """Read-only sensitivity class catalogue."""
        return {
            code: {
                "requires_purpose": rule.requires_purpose,
                "requires_mfa_step_up": rule.requires_mfa_step_up,
            }
            for code, rule in SENSITIVITY_CLASSES.items()
        }
