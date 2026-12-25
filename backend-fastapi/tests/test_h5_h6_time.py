"""Unit and PDP tests for Modules H5 (Attendance) and H6 (Leave & RESTRICTED_MEDICAL)."""

import asyncio
from datetime import UTC, date, datetime
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import ValidationError as PydanticValidationError

from app.api.v1.attendance import router as attendance_router
from app.api.v1.leave import router as leave_router
from app.core.auth import CallerIdentity, get_caller_identity
from app.core.errors import (
    ConflictError,
    ForbiddenError,
    NotFoundError,
    ValidationAppError,
    register_exception_handlers,
)
from app.db.session import get_db
from app.pdp.engine import ResourceContext, evaluate_policy
from app.schemas.time import (
    AttendancePeriodCreate,
    DevicePunchRow,
    ExceptionReviewRequest,
    LeaveApplyRequest,
    LeaveDecideRequest,
    LeavePolicyCreate,
    LeaveRecommendRequest,
    LeaveTypeCreate,
    RegularisationCreate,
    RegularisationDecide,
    ShiftCreate,
)
from app.services.time import (
    compute_working_days,
    create_attendance_period,
    create_leave_type,
    create_shift,
    decide_leave,
    decide_regularisation,
    haversine_distance_meters,
    lock_attendance_period,
    merge_duplicate_punches,
    read_leave_document,
    recommend_leave,
    resolve_effective_shift,
    review_attendance_exception,
    strip_unconsented_geotag,
)

COMPANY_ID = uuid4()
BRANCH_A = uuid4()
BRANCH_B = uuid4()
TEAM_A = uuid4()
EMP_ID = uuid4()


def test_shift_precedence_employee_over_team_over_branch() -> None:
    s_branch, s_team, s_emp = uuid4(), uuid4(), uuid4()
    assignments = [
        SimpleNamespace(shift_id=s_branch, branch_id=BRANCH_A, team_id=None, employee_id=None, valid_from=date(2027, 1, 1), valid_until=None),
        SimpleNamespace(shift_id=s_team, branch_id=BRANCH_A, team_id=TEAM_A, employee_id=None, valid_from=date(2027, 1, 1), valid_until=None),
        SimpleNamespace(shift_id=s_emp, branch_id=BRANCH_A, team_id=TEAM_A, employee_id=EMP_ID, valid_from=date(2027, 1, 1), valid_until=None),
    ]
    assert resolve_effective_shift(assignments, work_date=date(2027, 1, 15), employee_id=EMP_ID, team_id=TEAM_A, branch_id=BRANCH_A) == s_emp
    assert resolve_effective_shift(assignments[:2], work_date=date(2027, 1, 15), employee_id=EMP_ID, team_id=TEAM_A, branch_id=BRANCH_A) == s_team
    assert resolve_effective_shift(assignments[:1], work_date=date(2027, 1, 15), employee_id=EMP_ID, team_id=TEAM_A, branch_id=BRANCH_A) == s_branch


def test_geotag_stripped_without_consent_and_haversine_distance() -> None:
    lat, lng = strip_unconsented_geotag(
        latitude=Decimal("12.692300"),
        longitude=Decimal("79.976800"),
        geo_consent_enabled=False,
    )
    assert lat is None and lng is None

    lat_ok, lng_ok = strip_unconsented_geotag(
        latitude=Decimal("12.692300"),
        longitude=Decimal("79.976800"),
        geo_consent_enabled=True,
    )
    assert lat_ok == Decimal("12.692300")
    assert lng_ok == Decimal("79.976800")
    assert haversine_distance_meters(12.6923, 79.9768, 12.6923, 79.9768) == 0


def test_merge_duplicate_biometric_punches() -> None:
    rows = [
        DevicePunchRow(employee_number="BTP-E-00045", punched_at=datetime(2027, 1, 15, 9, 30, 0, tzinfo=UTC)),
        DevicePunchRow(employee_number="btp-e-00045", punched_at=datetime(2027, 1, 15, 9, 30, 45, tzinfo=UTC)),
        DevicePunchRow(employee_number="BTP-E-00045", punched_at=datetime(2027, 1, 15, 18, 35, 0, tzinfo=UTC)),
    ]
    merged = merge_duplicate_punches(rows)
    in_at, out_at = merged[("BTP-E-00045", date(2027, 1, 15))]
    assert in_at.hour == 9 and out_at is not None and out_at.hour == 18


def test_leave_working_days_and_half_day_validation() -> None:
    # 2027-01-15 (Fri) to 2027-01-18 (Mon), with Jan 15 as Pongal holiday & Jan 17 Sunday
    days = compute_working_days(
        date(2027, 1, 15),
        date(2027, 1, 18),
        holidays={date(2027, 1, 15)},
    )
    assert days == [date(2027, 1, 16), date(2027, 1, 18)]

    with pytest.raises(PydanticValidationError, match="same date"):
        LeaveApplyRequest(
            leave_type_id=uuid4(),
            from_date=date(2027, 1, 16),
            to_date=date(2027, 1, 18),
            half_day_session="FIRST",
            reason="Personal",
        )

    with pytest.raises(PydanticValidationError, match="comment is required"):
        LeaveDecideRequest(decision="REJECTED", comment="")


def test_restricted_medical_leave_doc_pdp_matrix() -> None:
    med_res = ResourceContext(
        resource_type="LEAVE_DOCUMENT",
        company_id=COMPANY_ID,
        sensitivity_class="RESTRICTED_MEDICAL",
        branch_id=BRANCH_A,
        resource_id=uuid4(),
        owner_employee_id=EMP_ID,
    )
    bm = CallerIdentity(user_id=uuid4(), employee_id=uuid4(), company_id=COMPANY_ID, roles=("BRANCH_MANAGER",), assigned_branch_ids=(BRANCH_A,), mfa_verified=True)
    cfo = CallerIdentity(user_id=uuid4(), employee_id=uuid4(), company_id=COMPANY_ID, roles=("CFO",), mfa_verified=True)
    hr = CallerIdentity(user_id=uuid4(), employee_id=uuid4(), company_id=COMPANY_ID, roles=("HR_ADMIN",), mfa_verified=True)
    emp_self = CallerIdentity(user_id=uuid4(), employee_id=EMP_ID, company_id=COMPANY_ID, roles=("EMPLOYEE",))

    assert evaluate_policy(bm, med_res, "medical_records.view", purpose="Review").decision == "DENY"
    assert evaluate_policy(cfo, med_res, "medical_records.view", purpose="Audit").decision == "DENY"
    assert evaluate_policy(hr, med_res, "medical_records.view", purpose="Verify medical leave").decision == "ALLOW"
    assert evaluate_policy(emp_self, med_res, "self.view").decision == "ALLOW"


def test_time_company_isolation_rejects_cross_company_mutations() -> None:
    caller = CallerIdentity(user_id=uuid4(), company_id=COMPANY_ID, roles=("HR_ADMIN",))
    other_company = uuid4()
    session = MagicMock()
    empty_res = MagicMock()
    empty_res.scalar_one_or_none.return_value = None
    session.execute = AsyncMock(return_value=empty_res)

    with pytest.raises(ForbiddenError, match="another company"):
        asyncio.run(
            create_shift(
                session,
                caller,
                ShiftCreate(
                    company_id=other_company,
                    shift_code="GEN",
                    start_time=datetime(2027, 1, 1, 9, 0).time(),
                    end_time=datetime(2027, 1, 1, 18, 0).time(),
                ),
            )
        )

    with pytest.raises(ForbiddenError, match="another company"):
        asyncio.run(
            create_attendance_period(
                session,
                caller,
                AttendancePeriodCreate(
                    company_id=other_company,
                    period_start=date(2027, 1, 1),
                    period_end=date(2027, 1, 31),
                ),
            )
        )

    with pytest.raises(ForbiddenError, match="another company"):
        asyncio.run(
            create_leave_type(
                session,
                caller,
                LeaveTypeCreate(company_id=other_company, leave_code="CL", leave_name="Casual"),
            )
        )

    with pytest.raises(NotFoundError):
        asyncio.run(lock_attendance_period(session, caller, uuid4()))

    with pytest.raises(NotFoundError):
        asyncio.run(read_leave_document(session, caller, uuid4(), "Audit"))


def test_leave_sod_and_locked_period_regularisation_guards() -> None:
    self_caller = CallerIdentity(
        user_id=uuid4(),
        company_id=COMPANY_ID,
        employee_id=EMP_ID,
        roles=("DEPARTMENT_HEAD",),
    )
    own_req = MagicMock()
    own_req.employee_id = EMP_ID
    own_req.request_status = "PENDING"
    req_res = MagicMock()
    req_res.scalar_one_or_none.return_value = own_req
    session = MagicMock()
    session.execute = AsyncMock(return_value=req_res)

    with pytest.raises(ForbiddenError, match="Segregation of duties"):
        asyncio.run(
            recommend_leave(
                session,
                self_caller,
                uuid4(),
                LeaveRecommendRequest(decision="RECOMMENDED"),
            )
        )

    with pytest.raises(ForbiddenError, match="Segregation of duties"):
        asyncio.run(
            decide_leave(
                session,
                self_caller,
                uuid4(),
                LeaveDecideRequest(decision="APPROVED"),
            )
        )

    reg_obj = MagicMock(request_status="PENDING", attendance_record_id=uuid4())
    rec_obj = MagicMock(attendance_period_id=uuid4())
    locked_period = MagicMock(locked_at=datetime.now(UTC))
    r1, r2, r3 = MagicMock(), MagicMock(), MagicMock()
    r1.scalar_one_or_none.return_value = reg_obj
    r2.scalar_one_or_none.return_value = rec_obj
    r3.scalar_one.return_value = locked_period
    reg_session = MagicMock()
    reg_session.execute = AsyncMock(side_effect=[r1, r2, r3])

    with pytest.raises(ForbiddenError, match="HR Admin"):
        asyncio.run(
            decide_regularisation(
                reg_session,
                self_caller,
                uuid4(),
                RegularisationDecide(decision="APPROVED"),
            )
        )


def test_time_create_routes_set_location_headers(monkeypatch: pytest.MonkeyPatch) -> None:
    app = FastAPI()
    register_exception_handlers(app)
    app.include_router(attendance_router, prefix="/api/v1")
    app.include_router(leave_router, prefix="/api/v1")

    caller = CallerIdentity(
        user_id=uuid4(),
        company_id=COMPANY_ID,
        employee_id=EMP_ID,
        roles=("HR_ADMIN", "EMPLOYEE"),
        mfa_verified=True,
    )
    fake_session = MagicMock()
    fake_session.execute = AsyncMock()
    fake_session.add = MagicMock()
    fake_session.commit = AsyncMock()

    async def _override_db():
        yield fake_session

    app.dependency_overrides[get_caller_identity] = lambda: caller
    app.dependency_overrides[get_db] = _override_db

    period_id = uuid4()
    req_id = uuid4()

    async def _fake_period(*_args: object, **_kwargs: object) -> SimpleNamespace:
        return SimpleNamespace(
            attendance_period_id=period_id,
            company_id=COMPANY_ID,
            period_start=date(2027, 2, 1),
            period_end=date(2027, 2, 28),
            locked_at=None,
            locked_by_user_id=None,
        )

    async def _fake_leave(*_args: object, **_kwargs: object) -> SimpleNamespace:
        return SimpleNamespace(
            leave_request_id=req_id,
            employee_id=EMP_ID,
            leave_type_id=uuid4(),
            from_date=date(2027, 2, 10),
            to_date=date(2027, 2, 11),
            half_day_session=None,
            days_requested=Decimal("2.00"),
            reason="Family",
            is_loss_of_pay=False,
            request_status="PENDING",
        )

    monkeypatch.setattr("app.api.v1.attendance.att_service.create_attendance_period", _fake_period)
    monkeypatch.setattr("app.api.v1.leave.leave_service.apply_leave", _fake_leave)

    client = TestClient(app)
    p_resp = client.post(
        "/api/v1/attendance/periods",
        json={"company_id": str(COMPANY_ID), "period_start": "2027-02-01", "period_end": "2027-02-28"},
    )
    l_resp = client.post(
        "/api/v1/leave/requests",
        json={
            "leave_type_id": str(uuid4()),
            "from_date": "2027-02-10",
            "to_date": "2027-02-11",
            "reason": "Family event",
        },
    )
    assert p_resp.status_code == 201
    assert p_resp.headers["Location"] == f"/api/v1/attendance/periods/{period_id}"
    assert l_resp.status_code == 201
    assert l_resp.headers["Location"] == f"/api/v1/leave/requests/{req_id}"


def test_regularisation_and_leave_policy_validation_and_exception_conflict() -> None:
    with pytest.raises(PydanticValidationError, match="requested_in_at"):
        RegularisationCreate(attendance_record_id=uuid4(), reason="Missing both timestamps")

    with pytest.raises(PydanticValidationError, match="valid_until"):
        LeavePolicyCreate(
            leave_type_id=uuid4(),
            annual_entitlement=Decimal(12),
            valid_from=date(2027, 6, 1),
            valid_until=date(2027, 1, 1),
        )

    caller = CallerIdentity(user_id=uuid4(), company_id=COMPANY_ID, roles=("HR_ADMIN",))
    already_reviewed = MagicMock(review_status="ACCEPTED")
    res_exc = MagicMock()
    res_exc.scalar_one_or_none.return_value = already_reviewed
    session = MagicMock()
    session.execute = AsyncMock(return_value=res_exc)

    with pytest.raises(ConflictError, match="already been reviewed"):
        asyncio.run(
            review_attendance_exception(
                session,
                caller,
                uuid4(),
                ExceptionReviewRequest(review_status="REJECTED"),
            )
        )


def test_decide_regularisation_blocks_inverted_resulting_punches_with_422() -> None:
    caller = CallerIdentity(user_id=uuid4(), company_id=COMPANY_ID, roles=("HR_ADMIN",))
    reg_obj = MagicMock(
        request_status="PENDING",
        attendance_record_id=uuid4(),
        requested_in_at=datetime(2027, 2, 10, 19, 0, tzinfo=UTC),
        requested_out_at=None,
    )
    rec_obj = MagicMock(
        attendance_period_id=uuid4(),
        check_in_at=datetime(2027, 2, 10, 9, 0, tzinfo=UTC),
        check_out_at=datetime(2027, 2, 10, 18, 0, tzinfo=UTC),
    )
    period_obj = MagicMock(locked_at=None)
    r1, r2, r3 = MagicMock(), MagicMock(), MagicMock()
    r1.scalar_one_or_none.return_value = reg_obj
    r2.scalar_one_or_none.return_value = rec_obj
    r3.scalar_one.return_value = period_obj
    session = MagicMock()
    session.execute = AsyncMock(side_effect=[r1, r2, r3])

    with pytest.raises(ValidationAppError, match="after check_in_at"):
        asyncio.run(
            decide_regularisation(
                session,
                caller,
                uuid4(),
                RegularisationDecide(decision="APPROVED"),
            )
        )
