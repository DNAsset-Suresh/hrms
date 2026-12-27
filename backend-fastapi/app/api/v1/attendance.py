"""Attendance, shifts, holiday calendars, exceptions & period lock routes (HR-SCR-09)."""

from __future__ import annotations

from datetime import date
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity, get_caller_identity
from app.db.session import get_db
from app.pdp.dependencies import require_any_pdp, require_pdp
from app.pdp.engine import PdpDecisionResult
from app.schemas.time import (
    AttendanceExceptionOut,
    AttendancePeriodCreate,
    AttendancePeriodOut,
    AttendancePunchRequest,
    AttendanceRecordOut,
    DevicePunchImportOut,
    DevicePunchImportRequest,
    ExceptionCreateRequest,
    ExceptionReviewRequest,
    ExceptionReviewStatus,
    HolidayCalendarCreate,
    HolidayCalendarOut,
    HolidayCreate,
    HolidayOut,
    RegularisationCreate,
    RegularisationDecide,
    RegularisationOut,
    RegularisationStatus,
    ShiftAssignmentCreate,
    ShiftAssignmentOut,
    ShiftCreate,
    ShiftOut,
)
from app.services import time as att_service

router = APIRouter(prefix="/attendance", tags=["attendance"])


@router.post("/shifts", response_model=ShiftOut, status_code=status.HTTP_201_CREATED)
async def create_shift_route(
    payload: ShiftCreate,
    response: Response,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(("attendance.manage", "org.configure"), resource_type="SHIFT", domain="config")
    ),
) -> ShiftOut:
    created = await att_service.create_shift(session, caller, payload)
    response.headers["Location"] = f"/api/v1/attendance/shifts/{created.shift_id}"
    return created  # type: ignore[return-value]


@router.get("/shifts", response_model=list[ShiftOut])
async def list_shifts_route(
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("attendance.manage", "attendance.view", "attendance.self", "org.configure"),
            resource_type="SHIFT",
            sensitivity_class="INTERNAL",
            self_scoped=True,
            scope_from_caller=True,
        )
    ),
) -> list[ShiftOut]:
    return await att_service.list_shifts(session, caller.company_id, limit=limit, offset=offset)  # type: ignore[return-value]


@router.post("/shift-assignments", response_model=ShiftAssignmentOut, status_code=status.HTTP_201_CREATED)
async def create_shift_assignment_route(
    payload: ShiftAssignmentCreate,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("attendance.manage", resource_type="SHIFT_ASSIGNMENT")
    ),
) -> ShiftAssignmentOut:
    return await att_service.create_shift_assignment(session, caller, payload)  # type: ignore[return-value]


@router.get("/shift-assignments", response_model=list[ShiftAssignmentOut])
async def list_shift_assignments_route(
    branch_id: UUID | None = None,
    employee_id: UUID | None = None,
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("attendance.manage", "attendance.view", "attendance.self"),
            resource_type="SHIFT_ASSIGNMENT",
            sensitivity_class="INTERNAL",
            self_scoped=True,
            scope_from_caller=True,
        )
    ),
) -> list[ShiftAssignmentOut]:
    return await att_service.list_shift_assignments(  # type: ignore[return-value]
        session, caller, branch_id=branch_id, employee_id=employee_id, limit=limit, offset=offset
    )


@router.post("/holiday-calendars", status_code=status.HTTP_201_CREATED)
async def create_holiday_calendar_route(
    payload: HolidayCalendarCreate,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(("attendance.manage", "org.configure"), resource_type="HOLIDAY_CALENDAR", domain="config")
    ),
) -> dict[str, str]:
    cal = await att_service.create_holiday_calendar(session, caller, payload)
    return {"holiday_calendar_id": str(cal.holiday_calendar_id), "calendar_name": cal.calendar_name}


@router.get("/holiday-calendars", response_model=list[HolidayCalendarOut])
async def list_holiday_calendars_route(
    year: int | None = Query(default=None, ge=2020, le=2100),
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("attendance.manage", "attendance.view", "attendance.self", "leave.self", "org.configure"),
            resource_type="HOLIDAY_CALENDAR",
            sensitivity_class="INTERNAL",
            self_scoped=True,
            scope_from_caller=True,
        )
    ),
) -> list[HolidayCalendarOut]:
    return await att_service.list_holiday_calendars(  # type: ignore[return-value]
        session, caller.company_id, year=year, limit=limit, offset=offset
    )


@router.get("/holiday-calendars/{holiday_calendar_id}/holidays", response_model=list[HolidayOut])
async def list_calendar_holidays_route(
    holiday_calendar_id: UUID,
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("attendance.manage", "attendance.view", "attendance.self", "leave.self", "org.configure"),
            resource_type="HOLIDAY",
            sensitivity_class="INTERNAL",
            self_scoped=True,
            scope_from_caller=True,
        )
    ),
) -> list[HolidayOut]:
    return await att_service.list_calendar_holidays(  # type: ignore[return-value]
        session, caller, holiday_calendar_id, limit=limit, offset=offset
    )


@router.post("/holiday-calendars/{holiday_calendar_id}/holidays", status_code=status.HTTP_201_CREATED)
async def add_holiday_route(
    holiday_calendar_id: UUID,
    payload: HolidayCreate,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(("attendance.manage", "org.configure"), resource_type="HOLIDAY", domain="config")
    ),
) -> dict[str, str]:
    h = await att_service.add_holiday(session, holiday_calendar_id, payload, company_id=caller.company_id)
    return {"holiday_id": str(h.holiday_id), "holiday_date": h.holiday_date.isoformat()}


@router.post("/periods", response_model=AttendancePeriodOut, status_code=status.HTTP_201_CREATED)
async def create_attendance_period_route(
    payload: AttendancePeriodCreate,
    response: Response,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("attendance.manage", resource_type="ATTENDANCE_PERIOD")
    ),
) -> AttendancePeriodOut:
    created = await att_service.create_attendance_period(session, caller, payload)
    response.headers["Location"] = f"/api/v1/attendance/periods/{created.attendance_period_id}"
    return created  # type: ignore[return-value]


@router.get("/periods", response_model=list[AttendancePeriodOut])
async def list_attendance_periods_route(
    locked: bool | None = None,
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("attendance.manage", "attendance.view", "attendance.self", "payroll.prepare"),
            resource_type="ATTENDANCE_PERIOD",
            sensitivity_class="INTERNAL",
            self_scoped=True,
            scope_from_caller=True,
        )
    ),
) -> list[AttendancePeriodOut]:
    return await att_service.list_attendance_periods(  # type: ignore[return-value]
        session, caller.company_id, locked=locked, limit=limit, offset=offset
    )


@router.post("/periods/{attendance_period_id}/lock", response_model=AttendancePeriodOut)
async def lock_attendance_period_route(
    attendance_period_id: UUID,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("attendance.manage", resource_type="ATTENDANCE_PERIOD")
    ),
) -> AttendancePeriodOut:
    return await att_service.lock_attendance_period(session, caller, attendance_period_id)  # type: ignore[return-value]


@router.post("/punch", response_model=AttendanceRecordOut)
async def punch_attendance_route(
    payload: AttendancePunchRequest,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("attendance.self", resource_type="ATTENDANCE_RECORD", self_scoped=True)
    ),
) -> AttendanceRecordOut:
    return await att_service.record_punch(session, caller, payload)  # type: ignore[return-value]


@router.get("/records", response_model=list[AttendanceRecordOut])
async def list_attendance_records_route(
    employee_id: UUID | None = None,
    from_date: date | None = None,
    to_date: date | None = None,
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("attendance.manage", "attendance.view", "attendance.self", "team.view"),
            resource_type="ATTENDANCE_RECORD",
            sensitivity_class="INTERNAL",
            self_scoped=True,
            scope_from_caller=True,
        )
    ),
) -> list[AttendanceRecordOut]:
    return await att_service.list_attendance_records(  # type: ignore[return-value]
        session,
        caller,
        employee_id=employee_id,
        from_date=from_date,
        to_date=to_date,
        limit=limit,
        offset=offset,
    )


@router.post("/imports", response_model=DevicePunchImportOut, status_code=status.HTTP_201_CREATED)
async def import_device_punches_route(
    payload: DevicePunchImportRequest,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("attendance.manage", resource_type="ATTENDANCE_IMPORT")
    ),
) -> DevicePunchImportOut:
    return await att_service.import_device_punches(session, caller, payload)  # type: ignore[return-value]


@router.post("/exceptions", response_model=AttendanceExceptionOut, status_code=status.HTTP_201_CREATED)
async def create_exception_route(
    payload: ExceptionCreateRequest,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("attendance.manage", resource_type="ATTENDANCE_EXCEPTION")
    ),
) -> AttendanceExceptionOut:
    return await att_service.create_attendance_exception(session, caller, payload)  # type: ignore[return-value]


@router.get("/exceptions", response_model=list[AttendanceExceptionOut])
async def list_attendance_exceptions_route(
    branch_id: UUID | None = None,
    review_status: ExceptionReviewStatus | None = None,
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("attendance.manage", "attendance.exception.review", "attendance.view"),
            resource_type="ATTENDANCE_EXCEPTION",
            sensitivity_class="INTERNAL",
            scope_from_caller=True,
        )
    ),
) -> list[AttendanceExceptionOut]:
    return await att_service.list_attendance_exceptions(  # type: ignore[return-value]
        session,
        caller,
        branch_id=branch_id,
        review_status=review_status,
        limit=limit,
        offset=offset,
    )


@router.post("/exceptions/{exception_id}/review", response_model=AttendanceExceptionOut)
async def review_exception_route(
    exception_id: UUID,
    payload: ExceptionReviewRequest,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
) -> AttendanceExceptionOut:
    return await att_service.review_attendance_exception(session, caller, exception_id, payload)  # type: ignore[return-value]


@router.post("/regularisations", response_model=RegularisationOut, status_code=status.HTTP_201_CREATED)
async def submit_regularisation_route(
    payload: RegularisationCreate,
    response: Response,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("attendance.self", resource_type="ATTENDANCE_REGULARISATION", self_scoped=True)
    ),
) -> RegularisationOut:
    created = await att_service.submit_regularisation(session, caller, payload)
    response.headers["Location"] = f"/api/v1/attendance/regularisations/{created.regularisation_id}"
    return created  # type: ignore[return-value]


@router.get("/regularisations", response_model=list[RegularisationOut])
async def list_regularisations_route(
    employee_id: UUID | None = None,
    request_status: RegularisationStatus | None = None,
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("attendance.manage", "attendance.exception.review", "attendance.view", "attendance.self"),
            resource_type="ATTENDANCE_REGULARISATION",
            sensitivity_class="INTERNAL",
            self_scoped=True,
            scope_from_caller=True,
        )
    ),
) -> list[RegularisationOut]:
    return await att_service.list_regularisations(  # type: ignore[return-value]
        session, caller, employee_id=employee_id, request_status=request_status, limit=limit, offset=offset
    )


@router.post("/regularisations/{regularisation_id}/decide", response_model=RegularisationOut)
async def decide_regularisation_route(
    regularisation_id: UUID,
    payload: RegularisationDecide,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("attendance.manage", "attendance.exception.review"),
            resource_type="ATTENDANCE_REGULARISATION",
            scope_from_caller=True,
        )
    ),
) -> RegularisationOut:
    return await att_service.decide_regularisation(session, caller, regularisation_id, payload)  # type: ignore[return-value]
