"""MCP tools for Modules H5 & H6 — Attendance, Exceptions & Leave Management."""

from __future__ import annotations

from decimal import Decimal
from typing import Any, Literal

from mcp.server.mcpserver import MCPServer

from app.core.auth import CallerIdentity
from app.core.errors import ValidationAppError
from app.mcp.guardrails import (
    execute_pdp_guarded_tool,
    get_mcp_caller,
    parse_mcp_date,
    parse_mcp_uuid,
    register_domain_mcp_tools,
)
from app.pdp.engine import ResourceContext
from app.schemas.time import AttendancePunchRequest, ExceptionReviewRequest, LeaveApplyRequest
from app.services import time as time_service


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
        rec = await time_service.record_punch(
            db,
            active_caller,
            AttendancePunchRequest(
                work_date=parse_mcp_date(work_date, "work_date"),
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


async def attendance_list_exceptions(branch_id: str) -> dict[str, Any]:
    """List open attendance exceptions for the specified branch (ABAC branch-scoped)."""
    caller = get_mcp_caller()
    target_branch = parse_mcp_uuid(branch_id, "branch_id")
    resource = ResourceContext(
        resource_type="ATTENDANCE_EXCEPTION",
        company_id=caller.company_id,
        sensitivity_class="INTERNAL",
        branch_id=target_branch,
    )

    async def _run(db, active_caller: CallerIdentity) -> dict[str, Any]:
        rows = await time_service.list_open_attendance_exceptions(
            db, active_caller.company_id, target_branch
        )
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


async def attendance_review_exception(
    exception_id: str,
    review_status: Literal["ACCEPTED", "REJECTED"],
    review_note: str | None = None,
) -> dict[str, Any]:
    """Accept or reject an attendance exception within branch scope."""
    caller = get_mcp_caller()
    target_id = parse_mcp_uuid(exception_id, "exception_id")
    resource = ResourceContext(
        resource_type="ATTENDANCE_EXCEPTION",
        company_id=caller.company_id,
        sensitivity_class="INTERNAL",
        resource_id=target_id,
        branch_id=caller.assigned_branch_ids[0] if caller.assigned_branch_ids else None,
    )

    async def _run(db, active_caller: CallerIdentity) -> dict[str, Any]:
        exc = await time_service.review_attendance_exception(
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


async def leave_get_my_balance(leave_type_id: str) -> dict[str, Any]:
    """Get the caller's own leave balance computed from the append-only ledger."""
    caller = get_mcp_caller()
    lt_id = parse_mcp_uuid(leave_type_id, "leave_type_id")
    resource = ResourceContext(
        resource_type="LEAVE_LEDGER",
        company_id=caller.company_id,
        sensitivity_class="INTERNAL",
        owner_employee_id=caller.employee_id,
    )

    async def _run(db, active_caller: CallerIdentity) -> dict[str, Any]:
        assert active_caller.employee_id is not None
        bal = await time_service.compute_ledger_balance(db, active_caller.employee_id, lt_id)
        return {"leave_type_id": leave_type_id, "balance_days": str(bal)}

    return await execute_pdp_guarded_tool(
        actions=("leave.self",),
        resource=resource,
        prompt_summary=f"Get leave balance for {leave_type_id}",
        handler=_run,
    )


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
        req = await time_service.apply_leave(
            db,
            active_caller,
            LeaveApplyRequest(
                leave_type_id=parse_mcp_uuid(leave_type_id, "leave_type_id"),
                from_date=parse_mcp_date(from_date, "from_date"),
                to_date=parse_mcp_date(to_date, "to_date"),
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


async def leave_read_document(leave_document_id: str, purpose: str | None = None) -> dict[str, Any]:
    """Read a leave attachment; RESTRICTED_MEDICAL enforces HR Admin + purpose + MFA or self."""
    caller = get_mcp_caller()
    doc_id = parse_mcp_uuid(leave_document_id, "leave_document_id")
    resource = ResourceContext(
        resource_type="LEAVE_DOCUMENT",
        company_id=caller.company_id,
        sensitivity_class="RESTRICTED_MEDICAL",
        resource_id=doc_id,
        branch_id=caller.assigned_branch_ids[0] if caller.assigned_branch_ids else None,
    )

    async def _run(db, active_caller: CallerIdentity) -> dict[str, Any]:
        doc = await time_service.read_leave_document(db, active_caller, doc_id, purpose)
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


async def leave_list_my_balances() -> dict[str, Any]:
    """List aggregated leave balances across all company leave types for the caller."""
    caller = get_mcp_caller()
    resource = ResourceContext(
        resource_type="LEAVE_LEDGER",
        company_id=caller.company_id,
        sensitivity_class="INTERNAL",
        owner_employee_id=caller.employee_id,
    )

    async def _run(db, active_caller: CallerIdentity) -> dict[str, Any]:
        rows = await time_service.list_leave_balances(db, active_caller)
        return {"items": [r.model_dump(mode="json") for r in rows]}

    return await execute_pdp_guarded_tool(
        actions=("leave.self",),
        resource=resource,
        prompt_summary="List all self-service leave balances",
        handler=_run,
    )


async def leave_list_requests(request_status: str | None = None, limit: int = 50) -> dict[str, Any]:
    """List ABAC-scoped leave requests visible to the signed-in caller."""
    caller = get_mcp_caller()
    normalized = request_status.strip().upper() if request_status else None
    if normalized is not None and normalized not in ("PENDING", "RECOMMENDED", "APPROVED", "REJECTED", "CANCELLED"):
        raise ValidationAppError("Invalid leave request_status filter.")
    bounded_limit = min(max(limit, 1), 100)
    resource = ResourceContext(
        resource_type="LEAVE_REQUEST",
        company_id=caller.company_id,
        sensitivity_class="CONFIDENTIAL",
        owner_employee_id=caller.employee_id,
        branch_id=caller.assigned_branch_ids[0] if caller.assigned_branch_ids else None,
        department_id=caller.department_subtree_ids[0] if caller.department_subtree_ids else None,
        team_id=caller.team_ids[0] if caller.team_ids else None,
    )

    async def _run(db, active_caller: CallerIdentity) -> dict[str, Any]:
        rows = await time_service.list_leave_requests(
            db, active_caller, request_status=normalized, limit=bounded_limit, offset=0
        )
        return {
            "items": [
                {
                    "leave_request_id": str(r.leave_request_id),
                    "employee_id": str(r.employee_id),
                    "from_date": r.from_date.isoformat(),
                    "to_date": r.to_date.isoformat(),
                    "days_requested": str(r.days_requested),
                    "request_status": r.request_status,
                }
                for r in rows
            ]
        }

    return await execute_pdp_guarded_tool(
        actions=("leave.self", "leave.view", "leave.recommend", "leave.approve", "leave.manage"),
        resource=resource,
        prompt_summary="List ABAC-scoped leave requests",
        handler=_run,
    )


def register_time_mcp_tools(mcp: MCPServer) -> None:
    """Register PDP-enforced Module H5 & H6 MCP tools."""
    register_domain_mcp_tools(
        mcp,
        (
            attendance_punch,
            attendance_list_exceptions,
            attendance_review_exception,
            leave_get_my_balance,
            leave_list_my_balances,
            leave_list_requests,
            leave_apply,
            leave_read_document,
        ),
    )
