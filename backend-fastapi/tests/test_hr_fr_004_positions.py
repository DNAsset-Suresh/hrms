"""HR-FR-004 / HR-FSD-003: positions are budgeted seats whose status follows people (ADR-0028 to 0030)."""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncGenerator
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.core.config import get_settings
from app.core.errors import ValidationAppError
from app.db.session import apply_rls_context, get_db
from app.main import create_app
from app.models.h1_org import HrBranches, HrCompanies, HrDepartments, HrGrades
from app.models.h2_employees import HrEmployeeAssignments, HrEmployees
from app.models.h3_talent import HrApplications, HrCandidates, HrOffers, HrRequisitions
from app.services.organisation.seat_hiring import assert_seat_offerable
from app.services.organisation.seats import refresh_seat_statuses, seat_today
from app.worker.r1_inbound import _handle_user_disabled

pytestmark = pytest.mark.pg_integration

_ORG = "/api/v1/org"
_EMP = "/api/v1/employees"


@dataclass(frozen=True)
class Env:
    client: httpx.AsyncClient
    company: UUID
    branch: UUID
    other_branch: UUID
    designation: str
    other_designation: str
    maker: async_sessionmaker[AsyncSession]


def _headers(company_id: UUID, role: str = "HR_ADMIN", user_id: UUID | None = None) -> dict[str, str]:
    identity = {
        "user_id": str(user_id or uuid4()),
        "company_id": str(company_id),
        "roles": [role],
        "mfa_verified": True,
    }
    return {"X-Dev-Identity": json.dumps(identity)}


async def _seed_company(maker: async_sessionmaker[AsyncSession]) -> tuple[UUID, UUID, UUID]:
    async with maker() as s:
        company = HrCompanies(
            organisation_id=uuid4(),
            company_code=f"P{uuid4().hex[:10]}",
            legal_name="Seat Test Ltd",
            payroll_currency="INR",
            company_status="ACTIVE",
        )
        s.add(company)
        await s.flush()
        branches = [
            HrBranches(
                company_id=company.company_id,
                office_id=uuid4(),
                branch_code=f"P{uuid4().hex[:10]}",
                branch_name=name,
                is_head_office=False,
                reporting_pattern="SMALL_BRANCH",
                branch_status="ACTIVE",
            )
            for name in ("North", "South")
        ]
        s.add_all(branches)
        await s.commit()
        return company.company_id, branches[0].branch_id, branches[1].branch_id


async def _designation(client: httpx.AsyncClient, company: UUID, **extra: Any) -> str:
    code = f"D{uuid4().hex[:8]}"
    body = {
        "company_id": str(company),
        "designation_code": code,
        "title": code,
        "role_category": "BRANCH_WORKFORCE",
        **extra,
    }
    res = await client.post(f"{_ORG}/designations", json=body, headers=_headers(company))
    assert res.status_code == 201, res.text
    return str(res.json()["designation_id"])


@pytest.fixture
async def env() -> AsyncGenerator[Env, None]:
    engine = create_async_engine(get_settings().database_url, pool_pre_ping=True)
    maker = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False, autoflush=False)

    async def _override_db() -> AsyncGenerator[AsyncSession, None]:
        async with maker() as session:
            yield session

    app = create_app("all")
    app.dependency_overrides[get_db] = _override_db
    transport = httpx.ASGITransport(app=app)
    try:
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            company, branch, other = await _seed_company(maker)
            first = await _designation(client, company)
            second = await _designation(client, company)
            yield Env(client, company, branch, other, first, second, maker)
    finally:
        await engine.dispose()


def _code(res: httpx.Response) -> str:
    return str(res.json()["error"]["code"])


def _position_body(env: Env, **extra: Any) -> dict[str, Any]:
    return {
        "company_id": str(env.company),
        "position_code": f"POS{uuid4().hex[:10]}",
        "designation_id": env.designation,
        "branch_id": str(env.branch),
        "valid_from": "2026-01-01",
        **extra,
    }


async def _create(env: Env, *, role: str = "HR_ADMIN", **extra: Any) -> httpx.Response:
    return await env.client.post(
        f"{_ORG}/positions", json=_position_body(env, **extra), headers=_headers(env.company, role)
    )


async def _seat(env: Env, **extra: Any) -> str:
    res = await _create(env, **extra)
    assert res.status_code == 201, res.text
    return str(res.json()["position_id"])


async def _view(env: Env, position_id: str) -> tuple[str, bool]:
    res = await env.client.get(f"{_ORG}/positions?limit=200", headers=_headers(env.company))
    assert res.status_code == 200, res.text
    row = next(p for p in res.json() if p["position_id"] == position_id)
    return row["position_status"], row["reserved"]


async def _act(env: Env, position_id: str, action: str, role: str = "HR_ADMIN") -> httpx.Response:
    return await env.client.post(f"{_ORG}/positions/{position_id}/{action}", headers=_headers(env.company, role))


async def _hire(env: Env, position_id: str | None, **extra: Any) -> httpx.Response:
    body = {
        "company_id": str(env.company),
        "employee_number": f"P-{uuid4().hex[:8]}",
        "user_id": str(uuid4()),
        "first_name": "Seat",
        "employment_type": "PERMANENT",
        "joining_date": "2026-01-05",
        "branch_id": str(env.branch),
        "designation_id": env.designation,
        "position_id": position_id,
        **extra,
    }
    return await env.client.post(_EMP, json=body, headers=_headers(env.company))


async def _hired(env: Env, position_id: str | None, **extra: Any) -> str:
    res = await _hire(env, position_id, **extra)
    assert res.status_code == 201, res.text
    return str(res.json()["employee_id"])


async def _assign(env: Env, employee_id: str, position_id: str, **extra: Any) -> httpx.Response:
    body = {
        "branch_id": str(env.branch),
        "designation_id": env.designation,
        "position_id": position_id,
        "valid_from": seat_today().isoformat(),
        **extra,
    }
    return await env.client.post(
        f"{_EMP}/{employee_id}/assignments", json=body, headers=_headers(env.company)
    )


async def _transfer(env: Env, employee_id: str, to_values: dict[str, Any]) -> httpx.Response:
    body = {
        "employee_id": employee_id,
        "event_type": "TRANSFER",
        "effective_date": seat_today().isoformat(),
        "to_values": to_values,
        "reason": "Move for the seat test",
    }
    created = await env.client.post("/api/v1/lifecycle/events", json=body, headers=_headers(env.company))
    assert created.status_code == 201, created.text
    event_id = created.json()["lifecycle_event_id"]
    async with env.maker() as s:
        from app.models.h4_lifecycle import HrLifecycleEvents

        await apply_rls_context(s, bypass_rls=True)
        event = await s.get(HrLifecycleEvents, UUID(event_id))
        assert event is not None
        event.event_status = "APPROVED"
        await s.commit()
    return await env.client.post(f"/api/v1/lifecycle/events/{event_id}/apply", headers=_headers(env.company))


async def _exit(env: Env, employee_id: str, last_day: date) -> None:
    body = {
        "employee_id": employee_id,
        "separation_type": "RESIGNATION",
        "notice_date": (min(last_day, seat_today()) - timedelta(days=1)).isoformat(),
        "last_working_day": last_day.isoformat(),
        "reason": "Leaving for the seat test",
    }
    created = await env.client.post("/api/v1/lifecycle/separations", json=body, headers=_headers(env.company))
    assert created.status_code == 201, created.text
    done = await env.client.post(
        f"/api/v1/lifecycle/separations/{created.json()['separation_id']}/execute-exit",
        json={"require_clearance_complete": False},
        headers=_headers(env.company),
    )
    assert done.status_code == 200, done.text


async def _offer(env: Env, position_id: str, hiring_manager: str, *, starts_in: int = 30) -> str:
    """Insert an OPEN requisition and a SENT offer for the seat."""
    async with env.maker() as s:
        await apply_rls_context(s, bypass_rls=True)
        requisition = HrRequisitions(
            requisition_reference=f"R{uuid4().hex[:10]}",
            position_id=UUID(position_id),
            branch_id=env.branch,
            headcount=1,
            reason="REPLACEMENT",
            hiring_manager_employee_id=UUID(hiring_manager),
            requisition_status="OPEN",
        )
        candidate = HrCandidates(full_name="Asha Kumar", source="REFERRAL")
        s.add_all([requisition, candidate])
        await s.flush()
        application = HrApplications(
            requisition_id=requisition.requisition_id,
            candidate_id=candidate.candidate_id,
            application_stage="OFFER",
        )
        s.add(application)
        await s.flush()
        offer = HrOffers(
            application_id=application.application_id,
            designation_id=UUID(env.designation),
            annual_ctc=Decimal(100000),
            currency_code="INR",
            proposed_joining_date=seat_today() + timedelta(days=starts_in),
            offer_status="SENT",
        )
        s.add(offer)
        await s.commit()
        return str(offer.offer_id)


async def _accept(env: Env, offer_id: str) -> httpx.Response:
    return await env.client.post(
        f"/api/v1/talent/offers/{offer_id}/accept",
        json={"employee_number": f"J-{uuid4().hex[:8]}"},
        headers=_headers(env.company),
    )


async def _assignments(env: Env, employee_id: str) -> list[HrEmployeeAssignments]:
    async with env.maker() as s:
        await apply_rls_context(s, bypass_rls=True)
        stmt = (
            select(HrEmployeeAssignments)
            .where(HrEmployeeAssignments.employee_id == UUID(employee_id))
            .order_by(HrEmployeeAssignments.valid_from)
        )
        return list((await s.execute(stmt)).scalars().all())


async def _grade(env: Env, company: UUID) -> str:
    async with env.maker() as s:
        grade = HrGrades(company_id=company, grade_code=f"G{uuid4().hex[:6]}", currency_code="INR")
        s.add(grade)
        await s.commit()
        return str(grade.grade_id)


async def _department(env: Env, **extra: Any) -> str:
    async with env.maker() as s:
        department = HrDepartments(
            company_id=env.company,
            branch_id=env.branch,
            department_code=f"D{uuid4().hex[:8]}",
            department_name="Works",
            valid_from=date(2026, 1, 1),
            **extra,
        )
        s.add(department)
        await s.commit()
        return str(department.department_id)


# Criterion 1: create with all links
async def test_a_position_keeps_every_link(env: Env) -> None:
    department = await _department(env)
    grade = await _grade(env, env.company)
    boss = await _seat(env)
    res = await _create(env, department_id=department, grade_id=grade, reports_to_position_id=boss)
    assert res.status_code == 201, res.text
    body = res.json()
    assert (body["designation_id"], body["branch_id"], body["department_id"]) == (
        env.designation,
        str(env.branch),
        department,
    )
    assert (body["grade_id"], body["reports_to_position_id"]) == (grade, boss)
    assert (body["position_status"], body["reserved"]) == ("VACANT", False)


async def test_an_empty_grade_takes_the_designation_default(env: Env) -> None:
    grade = await _grade(env, env.company)
    titled = await _designation(env.client, env.company, default_grade_id=grade)
    res = await _create(env, designation_id=titled)
    assert res.json()["grade_id"] == grade


async def test_links_from_another_company_are_refused(env: Env) -> None:
    other_company, _, _ = await _seed_company(env.maker)
    foreign_grade = await _grade(env, other_company)
    assert (await _create(env, grade_id=foreign_grade)).status_code == 404
    assert (await _create(env, reports_to_position_id=str(uuid4()))).status_code == 404


async def test_no_closed_manager_seat_and_no_reporting_loop(env: Env) -> None:
    closed = await _seat(env)
    assert (await _act(env, closed, "close")).status_code == 200
    assert _code(await _create(env, reports_to_position_id=closed)) == "INVALID_REPORTS_TO"
    top = await _seat(env)
    middle = await _seat(env, reports_to_position_id=top)
    loop = await env.client.patch(
        f"{_ORG}/positions/{top}", json={"reports_to_position_id": middle}, headers=_headers(env.company)
    )
    assert _code(loop) == "REPORTING_CYCLE"


async def test_status_cannot_be_typed_in(env: Env) -> None:
    for typed in ("FILLED", "CLOSED"):
        assert (await _create(env, position_status=typed)).status_code == 422
    assert (await _create(env, position_status="FROZEN")).json()["position_status"] == "FROZEN"


# Criterion 2: filled when assigned, vacant when they leave
async def test_filled_when_assigned_and_vacant_after_exit(env: Env) -> None:
    seat = await _seat(env)
    employee = await _hired(env, seat)
    assert await _view(env, seat) == ("FILLED", False)
    await _exit(env, employee, seat_today() + timedelta(days=20))
    assert await _view(env, seat) == ("VACANT", False)


async def test_a_transfer_empties_the_old_seat_and_fills_the_new(env: Env) -> None:
    old, new = await _seat(env), await _seat(env, branch_id=str(env.other_branch))
    employee = await _hired(env, old)
    moved = await _transfer(env, employee, {"branch_id": str(env.other_branch), "position_id": new})
    assert moved.status_code == 200, moved.text
    assert (await _view(env, old), await _view(env, new)) == (("VACANT", False), ("FILLED", False))


async def test_a_new_designation_releases_the_seat(env: Env) -> None:
    seat = await _seat(env)
    employee = await _hired(env, seat)
    changed = await _transfer(env, employee, {"designation_id": env.other_designation})
    assert changed.status_code == 200, changed.text
    assert await _view(env, seat) == ("VACANT", False)
    assert (await _assignments(env, employee))[-1].position_id is None


async def test_a_grade_change_keeps_the_seat(env: Env) -> None:
    seat = await _seat(env)
    employee = await _hired(env, seat)
    grade = await _grade(env, env.company)
    assert (await _transfer(env, employee, {"grade_id": grade})).status_code == 200
    assert await _view(env, seat) == ("FILLED", False)
    assert str((await _assignments(env, employee))[-1].position_id) == seat


async def test_an_offer_reserves_and_joining_fills(env: Env) -> None:
    seat = await _seat(env)
    manager = await _hired(env, None)
    accepted = await _accept(env, await _offer(env, seat, manager, starts_in=0))
    assert accepted.status_code == 200, accepted.text
    assert await _view(env, seat) == ("VACANT", True)
    joined = await env.client.post(
        f"/api/v1/onboarding/joiners/{accepted.json()['employee_id']}/activate",
        json={"user_id": str(uuid4()), "shared_roles_to_request": ["EMPLOYEE"]},
        headers=_headers(env.company),
    )
    assert joined.status_code == 200, joined.text
    assert await _view(env, seat) == ("FILLED", False)


async def test_a_disabled_login_frees_the_seat(env: Env) -> None:
    seat = await _seat(env)
    employee = await _hired(env, seat)
    async with env.maker() as s:
        await apply_rls_context(s, bypass_rls=True)
        status, _ = await _handle_user_disabled(s, {"employee_id": employee}, datetime.now(UTC))
        await s.commit()
    assert status == "PROCESSED"
    assert await _view(env, seat) == ("VACANT", False)
    replacement = await _hire(env, seat, joining_date=seat_today().isoformat())
    assert replacement.status_code == 201, replacement.text


async def test_the_daily_refresh_applies_dated_changes(env: Env) -> None:
    seat = await _seat(env)
    start = seat_today() + timedelta(days=10)
    await _hired(env, seat, joining_date=start.isoformat())
    assert await _view(env, seat) == ("VACANT", True)
    async with env.maker() as s:
        await refresh_seat_statuses(s, start)
    assert await _view(env, seat) == ("FILLED", False)


async def test_a_second_assignment_can_be_ended(env: Env) -> None:
    seat = await _seat(env)
    employee = await _hired(env, None)
    added = await _assign(env, employee, seat, is_primary=False, valid_from="2026-02-01")
    assert added.status_code == 201, added.text
    ended = await env.client.post(
        f"{_EMP}/{employee}/assignments/{added.json()['assignment_id']}/end",
        json={"valid_until": (seat_today() - timedelta(days=1)).isoformat()},
        headers=_headers(env.company),
    )
    assert ended.status_code == 200, ended.text
    assert await _view(env, seat) == ("VACANT", False)


async def test_the_main_assignment_cannot_be_ended(env: Env) -> None:
    employee = await _hired(env, None)
    primary = (await _assignments(env, employee))[0]
    res = await env.client.post(
        f"{_EMP}/{employee}/assignments/{primary.assignment_id}/end",
        json={"valid_until": seat_today().isoformat()},
        headers=_headers(env.company),
    )
    assert _code(res) == "PRIMARY_ASSIGNMENT"


# Criterion 3: a frozen position cannot be filled
async def test_a_frozen_seat_cannot_be_filled_by_any_route(env: Env) -> None:
    seat = await _seat(env)
    manager = await _hired(env, None)
    offer = await _offer(env, seat, manager)
    assert (await _act(env, seat, "freeze")).json()["position_status"] == "FROZEN"
    for refused in (
        await _hire(env, seat),
        await _assign(env, manager, seat),
        await _transfer(env, manager, {"position_id": seat}),
        await _accept(env, offer),
    ):
        assert refused.status_code == 409, refused.text
        assert _code(refused) == "POSITION_FROZEN"
    assert await _view(env, seat) == ("FROZEN", False)
    assert (await _assignments(env, manager))[-1].position_id is None
    assert (await _act(env, seat, "unfreeze")).json()["position_status"] == "VACANT"
    assert (await _hire(env, seat)).status_code == 201


async def test_only_a_free_vacant_seat_can_be_frozen(env: Env) -> None:
    filled, reserved = await _seat(env), await _seat(env)
    await _hired(env, filled)
    await _hired(env, reserved, joining_date=(seat_today() + timedelta(days=5)).isoformat())
    for seat in (filled, reserved):
        assert _code(await _act(env, seat, "freeze")) == "POSITION_NOT_VACANT"


# Criterion 4: not more people than budgeted
async def test_a_second_person_is_refused(env: Env) -> None:
    filled, reserved = await _seat(env), await _seat(env)
    await _hired(env, filled)
    await _hired(env, reserved, joining_date=(seat_today() + timedelta(days=5)).isoformat())
    for seat in (filled, reserved):
        refused = await _hire(env, seat)
        assert refused.status_code == 409, refused.text
        assert _code(refused) == "POSITION_OCCUPIED"


async def test_two_requests_at_once_fill_a_seat_once(env: Env) -> None:
    seat = await _seat(env)
    results = await asyncio.gather(_hire(env, seat), _hire(env, seat))
    assert sorted(r.status_code for r in results) == [201, 409]


async def test_the_database_refuses_two_open_assignments(env: Env) -> None:
    seat = await _seat(env)
    await _hired(env, seat)
    second = await _hired(env, None)
    async with env.maker() as s:
        await apply_rls_context(s, bypass_rls=True)
        s.add(
            HrEmployeeAssignments(
                employee_id=UUID(second),
                branch_id=env.branch,
                designation_id=UUID(env.designation),
                position_id=UUID(seat),
                is_primary=False,
                valid_from=date(2026, 3, 1),
            )
        )
        with pytest.raises(IntegrityError):
            await s.commit()


async def test_the_person_must_match_the_seat(env: Env) -> None:
    department = await _department(env)
    seat = await _seat(env, department_id=department)
    for wrong in (
        {"designation_id": env.other_designation},
        {"branch_id": str(env.other_branch)},
        {"department_id": await _department(env)},
    ):
        refused = await _hire(env, seat, **wrong)
        assert refused.status_code == 422, refused.text
        assert _code(refused) == "POSITION_MISMATCH"
    copied = await _hired(env, seat)
    assert str((await _assignments(env, copied))[0].department_id) == department


# Who manages positions (ADR-0028)
async def test_who_may_manage_positions(env: Env) -> None:
    assert (await _create(env, role="EMPLOYEE")).status_code == 403
    assert (await _create(env, role="OVERALL_ADMIN")).status_code == 201
    other_company, _, _ = await _seed_company(env.maker)
    seat = await _seat(env)
    outsider = _headers(other_company, "HR_ADMIN")
    assert (await env.client.post(f"{_ORG}/positions/{seat}/freeze", headers=outsider)).status_code == 404
    overall = _headers(other_company, "OVERALL_ADMIN")
    assert (await env.client.post(f"{_ORG}/positions/{seat}/freeze", headers=overall)).status_code == 200


# Hiring requests (ADR-0029)
async def test_a_request_needs_a_free_seat_for_one_person(env: Env) -> None:
    manager = await _hired(env, None)

    async def _request(position: str, **extra: Any) -> httpx.Response:
        body = {
            "requisition_reference": f"R{uuid4().hex[:10]}",
            "position_id": position,
            "branch_id": str(env.branch),
            "reason": "REPLACEMENT",
            "hiring_manager_employee_id": manager,
            **extra,
        }
        return await env.client.post(
            "/api/v1/talent/requisitions", json=body, headers=_headers(env.company)
        )

    free, taken = await _seat(env), await _seat(env)
    await _hired(env, taken)
    assert _code(await _request(taken)) == "POSITION_NOT_VACANT"
    assert _code(await _request(free, headcount=2)) == "POSITION_HOLDS_ONE"
    assert _code(await _request(free, branch_id=str(env.other_branch))) == "POSITION_MISMATCH"
    assert (await _request(free)).status_code == 201


async def test_a_seat_in_use_as_a_head_cannot_be_closed(env: Env) -> None:
    seat = await _seat(env)
    await _department(env, head_position_id=UUID(seat))
    assert _code(await _act(env, seat, "close")) == "POSITION_IN_USE"


async def test_a_district_manager_seat_is_an_open_seat_in_that_branch(env: Env) -> None:
    seat = await _seat(env)

    async def _appoint(branch: UUID) -> httpx.Response:
        return await env.client.post(
            f"/api/v1/districts/branches/{branch}/manager",
            json={"branch_manager_position_id": seat},
            headers=_headers(env.company, "OVERALL_ADMIN"),
        )

    wrong = await _appoint(env.other_branch)
    assert wrong.status_code == 422, wrong.text
    assert _code(wrong) == "POSITION_MISMATCH"
    assert (await _appoint(env.branch)).status_code == 200


# Edge cases from the security review
async def test_a_separated_person_cannot_take_a_seat(env: Env) -> None:
    seat = await _seat(env)
    refused = await _hire(env, seat, employee_status="SEPARATED")
    assert _code(refused) == "EMPLOYEE_SEPARATED"
    gone = await _hired(env, None)
    await _exit(env, gone, seat_today())
    assert _code(await _assign(env, gone, seat, is_primary=False)) == "EMPLOYEE_SEPARATED"
    assert (await _hire(env, seat)).status_code == 201


async def test_a_dated_move_cannot_keep_a_seat_someone_else_holds(env: Env) -> None:
    seat = await _seat(env)
    today = seat_today()
    holder = await _hired(env, seat)
    await _exit(env, holder, today + timedelta(days=40))
    booked = await _hired(env, None)
    start = (today + timedelta(days=60)).isoformat()
    assert (await _assign(env, booked, seat, valid_from=start)).status_code == 201
    async with env.maker() as s:
        await apply_rls_context(s, bypass_rls=True)
        # The first person is still working their notice, holding the seat until day 40.
        rows = (await s.execute(select(HrEmployees).where(HrEmployees.employee_id == UUID(holder)))).scalars()
        rows.one().employee_status = "NOTICE"
        stmt = select(HrEmployeeAssignments).where(HrEmployeeAssignments.employee_id == UUID(holder))
        (await s.execute(stmt)).scalars().one().valid_until = today + timedelta(days=40)
        await s.commit()
    grade = await _grade(env, env.company)
    moved = await _transfer(env, booked, {"grade_id": grade})
    assert _code(moved) == "POSITION_OCCUPIED"


async def test_a_back_dated_hire_cannot_overlap_a_past_holder(env: Env) -> None:
    seat = await _seat(env)
    left = await _hired(env, seat)
    await _exit(env, left, seat_today() - timedelta(days=5))
    overlapping = await _hire(env, seat, joining_date=(seat_today() - timedelta(days=30)).isoformat())
    assert _code(overlapping) == "POSITION_OCCUPIED"
    after = await _hire(env, seat, joining_date=(seat_today() - timedelta(days=4)).isoformat())
    assert after.status_code == 201, after.text


async def test_a_seat_cannot_be_filled_before_it_starts(env: Env) -> None:
    seat = await _seat(env, valid_from=(seat_today() + timedelta(days=30)).isoformat())
    assert _code(await _hire(env, seat)) == "POSITION_NOT_YET_VALID"


async def test_no_offer_for_a_different_job_than_the_seat(env: Env) -> None:
    seat = await _seat(env, designation_id=env.other_designation)
    async with env.maker() as s:
        with pytest.raises(ValidationAppError):
            await assert_seat_offerable(s, env.company, UUID(seat), UUID(env.designation))
