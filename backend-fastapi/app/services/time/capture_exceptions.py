"""Submodule B5.2 — Attendance punch capture, device imports, exceptions & regularisations."""

from __future__ import annotations

from datetime import UTC, date, datetime
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.errors import ConflictError, ForbiddenError, NotFoundError, ValidationAppError
from app.models.h2_employees import HrEmployeeAssignments, HrEmployees
from app.models.h5_attendance import (
    HrAttendanceExceptions,
    HrAttendanceImports,
    HrAttendancePeriods,
    HrAttendanceRecords,
    HrAttendanceRegularisations,
)
from app.pdp.dependencies import assert_any_role_permission
from app.pdp.engine import ResourceContext, evaluate_policy, record_policy_decision
from app.pdp.rls import apply_caller_rls_context
from app.schemas.time import (
    AttendancePunchRequest,
    DevicePunchImportRequest,
    ExceptionCreateRequest,
    ExceptionReviewRequest,
    RegularisationCreate,
    RegularisationDecide,
)
from app.services.employee.directory import load_employee_and_primary_assignment
from app.services.organisation.shared_offices import load_branch_in_company
from app.services.time.shifts_holidays import (
    MAX_PUNCH_DURATION,
    find_open_period,
    merge_duplicate_punches,
    strip_unconsented_geotag,
)
from app.services.time.time_queries import _assert_can_view_employee_balances


async def _load_attendance_record_in_company(
    session: AsyncSession,
    attendance_record_id: UUID,
    company_id: UUID,
    *,
    for_update: bool = False,
) -> HrAttendanceRecords:
    stmt = (
        select(HrAttendanceRecords)
        .join(HrEmployees, HrEmployees.employee_id == HrAttendanceRecords.employee_id)
        .where(
            HrAttendanceRecords.attendance_record_id == attendance_record_id,
            HrEmployees.company_id == company_id,
        )
    )
    if for_update:
        stmt = stmt.with_for_update()
    rec = (await session.execute(stmt)).scalar_one_or_none()
    if rec is None:
        raise NotFoundError("Attendance record")
    return rec


def _apply_checkout_punch(rec: HrAttendanceRecords | None, now: datetime) -> HrAttendanceRecords:
    if rec is None or rec.check_in_at is None:
        raise ValidationAppError("Cannot check out before checking in.")
    if now <= rec.check_in_at:
        raise ValidationAppError("check_out_at must be after check_in_at.")
    if (now - rec.check_in_at) > MAX_PUNCH_DURATION:
        raise ValidationAppError("Attendance punch duration cannot exceed 24 hours.")
    rec.check_out_at = now
    return rec


def _apply_checkin_punch(
    session: AsyncSession,
    caller: CallerIdentity,
    payload: AttendancePunchRequest,
    rec: HrAttendanceRecords | None,
    period_id: UUID,
    now: datetime,
) -> HrAttendanceRecords:
    lat, lng = strip_unconsented_geotag(
        latitude=payload.latitude,
        longitude=payload.longitude,
        geo_consent_enabled=payload.geo_consent_enabled,
    )
    if rec is None:
        new_rec = HrAttendanceRecords(
            employee_id=caller.employee_id,
            work_date=payload.work_date,
            check_in_at=now,
            source=payload.source,
            check_in_lat=lat,
            check_in_lng=lng,
            day_status="PRESENT",
            attendance_period_id=period_id,
            created_by_user_id=caller.user_id,
        )
        session.add(new_rec)
        return new_rec
    if rec.check_in_at is None:
        rec.check_in_at = now
        rec.check_in_lat = lat
        rec.check_in_lng = lng
    return rec


async def record_punch(
    session: AsyncSession, caller: CallerIdentity, payload: AttendancePunchRequest
) -> HrAttendanceRecords:
    """Record check-in or check-out punch for the caller against an unlocked period."""
    if caller.employee_id is None:
        raise ForbiddenError("Employee profile required to punch attendance.")
    await apply_caller_rls_context(session, caller)
    period = await find_open_period(session, caller.company_id, payload.work_date)
    if period.locked_at is not None:
        raise ConflictError("Attendance period is locked; submit an HR-approved regularisation.")

    now = datetime.now(UTC)
    rec = (
        await session.execute(
            select(HrAttendanceRecords).where(
                HrAttendanceRecords.employee_id == caller.employee_id,
                HrAttendanceRecords.work_date == payload.work_date,
            ).with_for_update()
        )
    ).scalar_one_or_none()
    rec = _apply_checkout_punch(rec, now) if payload.punch_kind == "OUT" else _apply_checkin_punch(session, caller, payload, rec, period.attendance_period_id, now)
    await session.commit()
    await session.refresh(rec)
    return rec


async def _upsert_device_record(
    session: AsyncSession,
    caller: CallerIdentity,
    *,
    employee_id: UUID,
    work_date: date,
    period_id: UUID,
    in_at: datetime,
    out_at: datetime | None,
) -> None:
    existing = (
        await session.execute(
            select(HrAttendanceRecords)
            .where(
                HrAttendanceRecords.employee_id == employee_id,
                HrAttendanceRecords.work_date == work_date,
            )
            .with_for_update()
        )
    ).scalar_one_or_none()
    if existing is None:
        session.add(
            HrAttendanceRecords(
                employee_id=employee_id,
                work_date=work_date,
                check_in_at=in_at,
                check_out_at=out_at,
                source="DEVICE",
                day_status="PRESENT",
                attendance_period_id=period_id,
                created_by_user_id=caller.user_id,
            )
        )
        return

    existing.check_in_at = existing.check_in_at or in_at
    if out_at and (existing.check_out_at is None or out_at > existing.check_out_at):
        existing.check_out_at = out_at


async def _resolve_period_cached(
    session: AsyncSession,
    cache: dict[date, HrAttendancePeriods],
    company_id: UUID,
    work_date: date,
) -> HrAttendancePeriods:
    if work_date not in cache:
        cache[work_date] = await find_open_period(session, company_id, work_date)
    return cache[work_date]


async def import_device_punches(
    session: AsyncSession, caller: CallerIdentity, payload: DevicePunchImportRequest
) -> HrAttendanceImports:
    """Import deduplicated biometric punch batches for a branch in caller's company."""
    await apply_caller_rls_context(session, caller)
    await load_branch_in_company(session, payload.branch_id, caller.company_id)
    merged = merge_duplicate_punches(payload.rows)
    codes = list({emp_code for emp_code, _ in merged})
    emp_rows = (
        await session.execute(
            select(HrEmployees.employee_id, HrEmployees.employee_number).where(
                HrEmployees.company_id == caller.company_id,
                func.upper(HrEmployees.employee_number).in_(codes),
            )
        )
    ).all()
    emp_id_by_code = {str(r.employee_number).upper(): r.employee_id for r in emp_rows}

    matched_count = 0
    period_cache: dict[date, HrAttendancePeriods] = {}
    for (emp_code, work_date), (in_at, out_at) in merged.items():
        emp_id = emp_id_by_code.get(emp_code)
        if emp_id is None:
            continue
        period = await _resolve_period_cached(session, period_cache, caller.company_id, work_date)
        if period.locked_at is not None:
            continue
        matched_count += 1
        await _upsert_device_record(
            session, caller, employee_id=emp_id, work_date=work_date,
            period_id=period.attendance_period_id, in_at=in_at, out_at=out_at,
        )

    imp = HrAttendanceImports(
        branch_id=payload.branch_id, document_id=payload.document_id,
        row_count=len(payload.rows), matched_count=matched_count,
        import_status="PROCESSED", created_by_user_id=caller.user_id,
    )
    session.add(imp)
    await session.commit()
    await session.refresh(imp)
    return imp


async def create_attendance_exception(
    session: AsyncSession, caller: CallerIdentity, payload: ExceptionCreateRequest
) -> HrAttendanceExceptions:
    """Flag an attendance anomaly for branch/department exception review."""
    rec = await _load_attendance_record_in_company(
        session, payload.attendance_record_id, caller.company_id
    )
    assignment = (
        await session.execute(
            select(HrEmployeeAssignments).where(
                HrEmployeeAssignments.employee_id == rec.employee_id,
                HrEmployeeAssignments.is_primary.is_(True),
                HrEmployeeAssignments.valid_until.is_(None),
            )
        )
    ).scalar_one_or_none()
    if assignment is None:
        raise NotFoundError("Employee branch assignment")

    exc = HrAttendanceExceptions(
        attendance_record_id=rec.attendance_record_id,
        exception_type=payload.exception_type,
        branch_id=assignment.branch_id,
        department_id=assignment.department_id,
        review_status="OPEN",
        created_by_user_id=caller.user_id,
    )
    session.add(exc)
    await session.commit()
    await session.refresh(exc)
    return exc


async def _authorize_exception_review(
    session: AsyncSession, caller: CallerIdentity, exc: HrAttendanceExceptions
) -> None:
    res = ResourceContext(
        resource_type="ATTENDANCE_EXCEPTION",
        company_id=caller.company_id,
        sensitivity_class="INTERNAL",
        resource_id=exc.exception_id,
        branch_id=exc.branch_id,
        department_id=exc.department_id,
    )
    action = "attendance.manage" if "HR_ADMIN" in caller.roles else "attendance.exception.review"
    verdict = evaluate_policy(caller, res, action, channel="API")
    await record_policy_decision(
        session, caller=caller, resource=res, action=action, channel="API", purpose=None, result=verdict
    )
    if verdict.decision != "ALLOW":
        await session.commit()
        raise ForbiddenError(verdict.detail, code=verdict.reason_code)
    await apply_caller_rls_context(session, caller)


# @nist ac-3 "Enforce ABAC branch scope and PostgreSQL RLS on attendance exception review"
# @nist au-2 "Record PDP decision for every attendance exception review"
async def review_attendance_exception(
    session: AsyncSession,
    caller: CallerIdentity,
    exception_id: UUID,
    payload: ExceptionReviewRequest,
) -> HrAttendanceExceptions:
    """Review an OPEN attendance exception inside caller company & ABAC branch scope."""
    assert_any_role_permission(caller, ("attendance.exception.review", "attendance.manage"))

    await apply_caller_rls_context(session, caller)
    exc = (
        await session.execute(
            select(HrAttendanceExceptions)
            .join(
                HrAttendanceRecords,
                HrAttendanceRecords.attendance_record_id == HrAttendanceExceptions.attendance_record_id,
            )
            .join(HrEmployees, HrEmployees.employee_id == HrAttendanceRecords.employee_id)
            .where(
                HrAttendanceExceptions.exception_id == exception_id,
                HrEmployees.company_id == caller.company_id,
            )
            .with_for_update()
        )
    ).scalar_one_or_none()
    if exc is None:
        raise NotFoundError("Attendance exception")

    await _authorize_exception_review(session, caller, exc)
    if exc.review_status != "OPEN":
        raise ConflictError("Attendance exception has already been reviewed.")
    exc.review_status = payload.review_status
    exc.reviewed_by_user_id = caller.user_id
    exc.review_note = payload.review_note
    await session.commit()
    await session.refresh(exc)
    return exc


async def submit_regularisation(
    session: AsyncSession, caller: CallerIdentity, payload: RegularisationCreate
) -> HrAttendanceRegularisations:
    """Submit a missed-punch or timing correction request in caller's company."""
    await apply_caller_rls_context(session, caller)
    rec = await _load_attendance_record_in_company(session, payload.attendance_record_id, caller.company_id)
    if caller.employee_id != rec.employee_id and "HR_ADMIN" not in caller.roles:
        raise ForbiddenError("You can only regularise your own attendance records.")
    reg = HrAttendanceRegularisations(
        attendance_record_id=rec.attendance_record_id, requested_in_at=payload.requested_in_at,
        requested_out_at=payload.requested_out_at, reason=payload.reason,
        request_status="PENDING", created_by_user_id=caller.user_id,
    )
    session.add(reg)
    await session.commit()
    await session.refresh(reg)
    return reg


async def _load_pending_regularisation_in_company(
    session: AsyncSession, regularisation_id: UUID, company_id: UUID
) -> HrAttendanceRegularisations:
    reg = (
        await session.execute(
            select(HrAttendanceRegularisations)
            .join(
                HrAttendanceRecords,
                HrAttendanceRecords.attendance_record_id == HrAttendanceRegularisations.attendance_record_id,
            )
            .join(HrEmployees, HrEmployees.employee_id == HrAttendanceRecords.employee_id)
            .where(
                HrAttendanceRegularisations.regularisation_id == regularisation_id,
                HrEmployees.company_id == company_id,
            )
            .with_for_update()
        )
    ).scalar_one_or_none()
    if reg is None:
        raise NotFoundError("Attendance regularisation")
    if reg.request_status != "PENDING":
        raise ConflictError("Regularisation has already been decided.")
    return reg


def _apply_approved_regularisation(
    rec: HrAttendanceRecords, reg: HrAttendanceRegularisations
) -> None:
    eff_in = reg.requested_in_at if reg.requested_in_at is not None else rec.check_in_at
    eff_out = reg.requested_out_at if reg.requested_out_at is not None else rec.check_out_at
    if eff_in is not None and eff_out is not None:
        if eff_out <= eff_in:
            raise ValidationAppError("check_out_at must be after check_in_at.")
        if (eff_out - eff_in) > MAX_PUNCH_DURATION:
            raise ValidationAppError("Attendance punch duration cannot exceed 24 hours.")
    rec.check_in_at = eff_in
    rec.check_out_at = eff_out
    rec.source = "REGULARISED"
    rec.day_status = "PRESENT"


# @nist ac-6 "Require ABAC scope, SoD, and HR_ADMIN override to decide regularisations"
async def decide_regularisation(
    session: AsyncSession,
    caller: CallerIdentity,
    regularisation_id: UUID,
    payload: RegularisationDecide,
) -> HrAttendanceRegularisations:
    """Approve or reject an attendance regularisation with ABAC, SoD & period-lock checks."""
    await apply_caller_rls_context(session, caller)
    reg = await _load_pending_regularisation_in_company(session, regularisation_id, caller.company_id)
    rec = await _load_attendance_record_in_company(session, reg.attendance_record_id, caller.company_id, for_update=True)
    if caller.employee_id is not None and rec.employee_id == caller.employee_id:
        raise ForbiddenError("Segregation of duties: cannot decide your own attendance regularisation.", code="SOD_VIOLATION")
    period = (
        await session.execute(select(HrAttendancePeriods).where(HrAttendancePeriods.attendance_period_id == rec.attendance_period_id))
    ).scalar_one()
    if period.locked_at is not None and "HR_ADMIN" not in caller.roles:
        raise ForbiddenError("Locked attendance period corrections require HR Admin approval.")
    if isinstance(session, AsyncSession) and "HR_ADMIN" not in caller.roles:
        _, assignment = await load_employee_and_primary_assignment(session, rec.employee_id, company_id=caller.company_id)
        _assert_can_view_employee_balances(caller, assignment)
    reg.request_status = payload.decision
    reg.decided_by_user_id = caller.user_id
    if payload.decision == "APPROVED":
        _apply_approved_regularisation(rec, reg)
    await session.commit()
    await session.refresh(reg)
    return reg


async def list_open_attendance_exceptions(
    session: AsyncSession, company_id: UUID, branch_id: UUID, *, limit: int = 100
) -> list[HrAttendanceExceptions]:
    """List bounded OPEN attendance exceptions in a verified company branch."""
    await load_branch_in_company(session, branch_id, company_id)
    capped_limit = min(max(limit, 1), 200)
    stmt = (
        select(HrAttendanceExceptions)
        .where(
            HrAttendanceExceptions.branch_id == branch_id,
            HrAttendanceExceptions.review_status == "OPEN",
        )
        .order_by(HrAttendanceExceptions.created_at.desc(), HrAttendanceExceptions.exception_id)
        .limit(capped_limit)
    )
    return list((await session.execute(stmt)).scalars().all())
