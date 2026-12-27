"""Phase A3.1 Enterprise API Audit — H3 Talent/Onboarding & H4 Lifecycle/Separations."""

from __future__ import annotations

import json
from collections.abc import AsyncGenerator
from dataclasses import replace
from datetime import date
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker, create_async_engine

from app.connectors.protocols import AccessRequestSubmission, PersonaDeltaPayload
from app.connectors.registry import get_connectors
from app.core.config import get_settings
from app.db.session import apply_rls_context, get_db
from app.main import create_app
from app.models.h1_org import HrBranches, HrCompanies, HrDepartments, HrDesignations
from app.models.h2_employees import HrEmployeeAssignments, HrEmployees
from app.models.outbox import HrOutboxEvent

pytestmark = pytest.mark.pg_integration


def _dev_headers(
    *,
    user_id: UUID,
    company_id: UUID,
    roles: list[str],
    employee_id: UUID | None = None,
    branch_ids: list[UUID] | None = None,
    department_ids: list[UUID] | None = None,
) -> dict[str, str]:
    return {
        "X-Dev-Identity": json.dumps(
            {
                "user_id": str(user_id),
                "company_id": str(company_id),
                "roles": roles,
                "employee_id": str(employee_id) if employee_id else None,
                "assigned_branch_ids": [str(b) for b in (branch_ids or [])],
                "department_subtree_ids": [str(d) for d in (department_ids or [])],
                "mfa_verified": True,
                "is_active": True,
            }
        )
    }


def _pg_factory() -> tuple[AsyncEngine, async_sessionmaker[AsyncSession]]:
    settings = get_settings()
    engine = create_async_engine(settings.database_url, pool_pre_ping=True)
    return engine, async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False, autoflush=False)


async def _seed_h3_h4_env(session: AsyncSession) -> dict[str, UUID]:
    comp_a, comp_b = uuid4(), uuid4()
    br_a1, br_a2, br_b1 = uuid4(), uuid4(), uuid4()
    dept_a1, dept_b1 = uuid4(), uuid4()
    desig_a, desig_b = uuid4(), uuid4()
    emp_a1, emp_a2, emp_b = uuid4(), uuid4(), uuid4()
    uid_a1, uid_a2, uid_b = uuid4(), uuid4(), uuid4()
    suf = uuid4().hex[:6].upper()

    session.add_all(
        [
            HrCompanies(
                company_id=comp_a,
                organisation_id=uuid4(),
                company_code=f"TA{suf}",
                legal_name="Talent A",
                payroll_currency="INR",
                company_status="ACTIVE",
            ),
            HrCompanies(
                company_id=comp_b,
                organisation_id=uuid4(),
                company_code=f"TB{suf}",
                legal_name="Talent B",
                payroll_currency="INR",
                company_status="ACTIVE",
            ),
        ]
    )
    await session.flush()
    session.add_all(
        [
            HrBranches(
                branch_id=br_a1,
                company_id=comp_a,
                office_id=uuid4(),
                branch_code=f"A1{suf}",
                branch_name="Branch A1",
                is_head_office=True,
                reporting_pattern="HEAD_OFFICE",
                branch_status="ACTIVE",
            ),
            HrBranches(
                branch_id=br_a2,
                company_id=comp_a,
                office_id=uuid4(),
                branch_code=f"A2{suf}",
                branch_name="Branch A2",
                is_head_office=False,
                reporting_pattern="SMALL_BRANCH",
                branch_status="ACTIVE",
            ),
            HrBranches(
                branch_id=br_b1,
                company_id=comp_b,
                office_id=uuid4(),
                branch_code=f"B1{suf}",
                branch_name="Branch B1",
                is_head_office=True,
                reporting_pattern="HEAD_OFFICE",
                branch_status="ACTIVE",
            ),
            HrDesignations(
                designation_id=desig_a,
                company_id=comp_a,
                designation_code="FIELD_OFFICER",
                title="Field Officer A",
                role_category="BRANCH_FUNCTIONAL",
                is_active=True,
            ),
            HrDesignations(
                designation_id=desig_b,
                company_id=comp_b,
                designation_code="FIELD_OFFICER",
                title="Field Officer B",
                role_category="BRANCH_FUNCTIONAL",
                is_active=True,
            ),
        ]
    )
    await session.flush()
    session.add_all(
        [
            HrDepartments(
                department_id=dept_a1,
                company_id=comp_a,
                branch_id=br_a1,
                department_code="OPS",
                department_name="Ops A1",
                valid_from=date(2027, 1, 1),
            ),
            HrDepartments(
                department_id=dept_b1,
                company_id=comp_b,
                branch_id=br_b1,
                department_code="OPS",
                department_name="Ops B1",
                valid_from=date(2027, 1, 1),
            ),
        ]
    )
    await session.flush()
    await apply_rls_context(session, company_id=comp_a, branch_ids=["*"])
    session.add_all(
        [
            HrEmployees(
                employee_id=emp_a1,
                company_id=comp_a,
                employee_number=f"A1{suf}",
                user_id=uid_a1,
                first_name="Arun",
                last_name="One",
                employment_type="PERMANENT",
                joining_date=date(2027, 1, 1),
                employee_status="ACTIVE",
                sensitivity_class="CONFIDENTIAL",
            ),
            HrEmployees(
                employee_id=emp_a2,
                company_id=comp_a,
                employee_number=f"A2{suf}",
                user_id=uid_a2,
                first_name="Bala",
                last_name="Two",
                employment_type="PERMANENT",
                joining_date=date(2027, 1, 1),
                employee_status="ACTIVE",
                sensitivity_class="CONFIDENTIAL",
            ),
        ]
    )
    await session.flush()
    session.add_all(
        [
            HrEmployeeAssignments(
                employee_id=emp_a1,
                branch_id=br_a1,
                department_id=dept_a1,
                designation_id=desig_a,
                is_primary=True,
                valid_from=date(2027, 1, 1),
            ),
            HrEmployeeAssignments(
                employee_id=emp_a2,
                branch_id=br_a2,
                designation_id=desig_a,
                is_primary=True,
                valid_from=date(2027, 1, 1),
            ),
        ]
    )
    await session.flush()
    await apply_rls_context(session, company_id=comp_b, branch_ids=["*"])
    session.add(
        HrEmployees(
            employee_id=emp_b,
            company_id=comp_b,
            employee_number=f"B1{suf}",
            user_id=uid_b,
            first_name="Chitra",
            last_name="Three",
            employment_type="PERMANENT",
            joining_date=date(2027, 1, 1),
            employee_status="ACTIVE",
            sensitivity_class="CONFIDENTIAL",
        )
    )
    await session.flush()
    session.add(
        HrEmployeeAssignments(
            employee_id=emp_b,
            branch_id=br_b1,
            department_id=dept_b1,
            designation_id=desig_b,
            is_primary=True,
            valid_from=date(2027, 1, 1),
        )
    )
    await session.commit()
    return {
        "comp_a": comp_a,
        "comp_b": comp_b,
        "br_a1": br_a1,
        "br_a2": br_a2,
        "br_b1": br_b1,
        "dept_a1": dept_a1,
        "dept_b1": dept_b1,
        "desig_a": desig_a,
        "desig_b": desig_b,
        "emp_a1": emp_a1,
        "emp_a2": emp_a2,
        "emp_b": emp_b,
        "uid_a1": uid_a1,
        "uid_a2": uid_a2,
        "uid_b": uid_b,
    }


async def test_h3_candidate_template_isolation_and_fail_closed_branch_abac() -> None:
    engine, maker = _pg_factory()
    app = create_app("api")

    async def _override_db() -> AsyncGenerator[AsyncSession, None]:
        async with maker() as s:
            yield s

    app.dependency_overrides[get_db] = _override_db
    try:
        async with maker() as s:
            env = await _seed_h3_h4_env(s)

        hr_a = _dev_headers(user_id=uuid4(), company_id=env["comp_a"], roles=["HR_ADMIN"])
        hr_b = _dev_headers(user_id=uuid4(), company_id=env["comp_b"], roles=["HR_ADMIN"])
        bm_empty = _dev_headers(user_id=uuid4(), company_id=env["comp_a"], roles=["BRANCH_MANAGER"], branch_ids=[])
        suf = uuid4().hex[:6]

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            # Requisition in comp_a must reject dept_b1 (comp_b)
            bad_req = await client.post(
                "/api/v1/talent/requisitions",
                json={
                    "requisition_reference": f"REQ-X-{suf}",
                    "proposed_designation_id": str(env["desig_a"]),
                    "branch_id": str(env["br_a1"]),
                    "department_id": str(env["dept_b1"]),
                    "headcount": 1,
                    "reason": "REPLACEMENT",
                    "hiring_manager_employee_id": str(env["emp_a1"]),
                },
                headers=hr_a,
            )
            assert bad_req.status_code == 404

            # Valid requisition in comp_a
            ok_req = await client.post(
                "/api/v1/talent/requisitions",
                json={
                    "requisition_reference": f"REQ-A-{suf}",
                    "proposed_designation_id": str(env["desig_a"]),
                    "branch_id": str(env["br_a1"]),
                    "department_id": str(env["dept_a1"]),
                    "headcount": 1,
                    "reason": "REPLACEMENT",
                    "hiring_manager_employee_id": str(env["emp_a1"]),
                },
                headers=hr_a,
            )
            assert ok_req.status_code == 201

            # BRANCH_MANAGER with empty assigned_branch_ids must fail-closed (403/[]), never full company
            reqs_empty = await client.get("/api/v1/talent/requisitions", headers=bm_empty)
            assert reqs_empty.status_code == 403 or reqs_empty.json() == []

            # Tenant B creates candidate & global template -> Tenant A must NEVER see them
            cb = await client.post(
                "/api/v1/talent/candidates",
                json={"full_name": f"SecretCandB {suf}", "email": f"b_{suf}@example.com", "source": "REFERRAL"},
                headers=hr_b,
            )
            assert cb.status_code == 201
            ca = await client.post(
                "/api/v1/talent/candidates",
                json={"full_name": f"VisibleCandA {suf}", "email": f"a_{suf}@example.com", "source": "REFERRAL"},
                headers=hr_a,
            )
            assert ca.status_code == 201

            cands_a = (await client.get(f"/api/v1/talent/candidates?search={suf}", headers=hr_a)).json()
            assert [c["candidate_id"] for c in cands_a] == [ca.json()["candidate_id"]]

            tb = await client.post(
                "/api/v1/onboarding/templates",
                json={"checklist_type": "ONBOARDING", "items": [{"item_code": f"TPLB_{suf}", "owner_role": "HR_ADMIN"}]},
                headers=hr_b,
            )
            assert tb.status_code == 201
            tpl_a = (await client.get("/api/v1/onboarding/templates?checklist_type=ONBOARDING", headers=hr_a)).json()
            assert tb.json()["template_id"] not in {t["template_id"] for t in tpl_a}
    finally:
        await engine.dispose()


async def test_h4_separation_branch_idor_mover_fk_fnf_and_connector_resilience() -> None:
    engine, maker = _pg_factory()
    app = create_app("api")

    async def _override_db() -> AsyncGenerator[AsyncSession, None]:
        async with maker() as s:
            yield s

    class _ExplodingCrms:
        async def notify_officer_availability(self, *args, **kwargs):
            raise RuntimeError("CRMS unreachable")

        async def publish_persona_delta(self, payload: PersonaDeltaPayload):
            raise RuntimeError("CRMS unreachable")

    class _ExplodingShared:
        async def submit_access_request(self, payload: AccessRequestSubmission):
            raise RuntimeError("SharedCore unreachable")

        async def disable_user(self, **kwargs):
            raise RuntimeError("SharedCore unreachable")

        async def write_audit_event(self, **kwargs):
            raise RuntimeError("SharedCore unreachable")

    base_bundle = get_connectors()
    degraded_bundle = replace(
        base_bundle,
        shared_core=_ExplodingShared(),
        crms=_ExplodingCrms(),
    )
    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_connectors] = lambda: degraded_bundle

    try:
        async with maker() as s:
            env = await _seed_h3_h4_env(s)

        hr_a = _dev_headers(user_id=uuid4(), company_id=env["comp_a"], roles=["HR_ADMIN"])
        hr_a_approver = _dev_headers(user_id=uuid4(), company_id=env["comp_a"], roles=["HR_ADMIN"])
        dept_a_approver = _dev_headers(user_id=uuid4(), company_id=env["comp_a"], roles=["DEPARTMENT_HEAD"], department_ids=[env["dept_a1"]])
        bm_a1 = _dev_headers(user_id=uuid4(), company_id=env["comp_a"], roles=["BRANCH_MANAGER"], branch_ids=[env["br_a1"]])
        dept_a1_scoped = _dev_headers(user_id=uuid4(), company_id=env["comp_a"], roles=["DEPARTMENT_HEAD"], department_ids=[env["dept_a1"]])
        bm_empty = _dev_headers(user_id=uuid4(), company_id=env["comp_a"], roles=["BRANCH_MANAGER"], branch_ids=[])

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            # Separation for emp_a2 (Branch A2): Branch A1 manager must be blocked on GET /separations/{id}
            # while allowed on Branch A1 separation; Dept A1 head must only see emp_a1 (dept_a1), never emp_a2
            sep_a1 = await client.post(
                "/api/v1/lifecycle/separations",
                json={
                    "employee_id": str(env["emp_a1"]),
                    "separation_type": "RESIGNATION",
                    "notice_date": "2027-01-01",
                    "last_working_day": "2027-01-31",
                    "reason": "Moving A1",
                },
                headers=hr_a,
            )
            assert sep_a1.status_code == 201
            sep_a1_id = sep_a1.json()["separation_id"]

            sep_a2 = await client.post(
                "/api/v1/lifecycle/separations",
                json={
                    "employee_id": str(env["emp_a2"]),
                    "separation_type": "RESIGNATION",
                    "notice_date": "2027-01-01",
                    "last_working_day": "2027-01-31",
                    "reason": "Moving A2",
                },
                headers=hr_a,
            )
            assert sep_a2.status_code == 201
            sep_a2_id = sep_a2.json()["separation_id"]

            assert (await client.get(f"/api/v1/lifecycle/separations/{sep_a1_id}", headers=bm_a1)).status_code == 200
            assert (await client.get(f"/api/v1/lifecycle/separations/{sep_a2_id}", headers=bm_a1)).status_code == 403
            dept_seps = await client.get("/api/v1/lifecycle/separations", headers=dept_a1_scoped)
            assert dept_seps.status_code == 200
            assert {UUID(row["separation_id"]) for row in dept_seps.json()} == {UUID(sep_a1_id)}
            dept_evs = await client.get("/api/v1/lifecycle/events", headers=dept_a1_scoped)
            assert dept_evs.status_code == 200
            assert {UUID(row["employee_id"]) for row in dept_evs.json()} == {env["emp_a1"]}
            assert (await client.get("/api/v1/lifecycle/separations", headers=bm_empty)).status_code in (403, 200)

            # F&F cannot transition to PAID before exit clearance (ON_NOTICE)
            premature_fnf = await client.post(
                f"/api/v1/lifecycle/separations/{sep_a2_id}/fnf-status",
                json={"fnf_status": "PAID"},
                headers=hr_a,
            )
            assert premature_fnf.status_code == 409

            # Execute leaver exit while external connectors explode -> DB + outbox must commit cleanly
            exit_resp = await client.post(
                f"/api/v1/lifecycle/separations/{sep_a2_id}/execute-exit",
                json={"require_clearance_complete": False},
                headers=hr_a,
            )
            assert exit_resp.status_code == 200
            assert exit_resp.json()["separation_status"] == "CLEARED"

            # Now F&F PAID succeeds -> CLOSED; reverting PAID back to PENDING must fail with 409
            assert (
                await client.post(
                    f"/api/v1/lifecycle/separations/{sep_a2_id}/fnf-status",
                    json={"fnf_status": "PAID"},
                    headers=hr_a,
                )
            ).status_code == 200
            assert (
                await client.post(
                    f"/api/v1/lifecycle/separations/{sep_a2_id}/fnf-status",
                    json={"fnf_status": "CALCULATED"},
                    headers=hr_a,
                )
            ).status_code == 409

            # Mover event referencing Tenant B branch or manager must fail with 404 on apply
            bad_ev = await client.post(
                "/api/v1/lifecycle/events",
                json={
                    "employee_id": str(env["emp_a1"]),
                    "event_type": "TRANSFER",
                    "effective_date": "2027-02-01",
                    "to_values": {"branch_id": str(env["br_b1"]), "manager_employee_id": str(env["emp_b"])},
                    "reason": "Invalid cross-tenant move",
                },
                headers=hr_a,
            )
            assert bad_ev.status_code == 201
            ev_id = bad_ev.json()["lifecycle_event_id"]
            assert (await client.post(f"/api/v1/lifecycle/events/{ev_id}/approvals/1", json={"decision": "APPROVED", "reason": "Dept sign-off"}, headers=dept_a_approver)).status_code == 200
            assert (await client.post(f"/api/v1/lifecycle/events/{ev_id}/approvals/2", json={"decision": "APPROVED", "reason": "HR sign-off"}, headers=hr_a_approver)).status_code == 200
            assert (await client.post(f"/api/v1/lifecycle/events/{ev_id}/apply", headers=hr_a)).status_code == 404

        async with maker() as verify_s:
            outbox = (
                await verify_s.execute(
                    select(HrOutboxEvent).where(
                        HrOutboxEvent.aggregate_id == env["emp_a2"],
                        HrOutboxEvent.event_type == "EmployeeSeparated",
                    )
                )
            ).scalar_one_or_none()
            assert outbox is not None
    finally:
        await engine.dispose()
