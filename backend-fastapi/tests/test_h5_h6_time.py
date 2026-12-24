"""Unit and PDP tests for Modules H5 (Attendance) and H6 (Leave & RESTRICTED_MEDICAL)."""

from datetime import date, datetime, timezone
from decimal import Decimal
from types import SimpleNamespace
from uuid import uuid4

import pytest
from pydantic import ValidationError as PydanticValidationError

from app.core.auth import CallerIdentity
from app.pdp.engine import ResourceContext, evaluate_policy
from app.schemas.time import DevicePunchRow, LeaveApplyRequest, LeaveDecideRequest
from app.services.attendance import (
    haversine_distance_meters,
    merge_duplicate_punches,
    resolve_effective_shift,
    strip_unconsented_geotag,
)
from app.services.leave import compute_working_days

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
        DevicePunchRow(employee_number="BTP-E-00045", punched_at=datetime(2027, 1, 15, 9, 30, 0, tzinfo=timezone.utc)),
        DevicePunchRow(employee_number="btp-e-00045", punched_at=datetime(2027, 1, 15, 9, 30, 45, tzinfo=timezone.utc)),
        DevicePunchRow(employee_number="BTP-E-00045", punched_at=datetime(2027, 1, 15, 18, 35, 0, tzinfo=timezone.utc)),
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
