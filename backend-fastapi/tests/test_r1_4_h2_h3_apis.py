"""Tests for Module R1.4: H2 + H3 reads, BANK/STATUTORY_ID change requests & connectors."""

from __future__ import annotations

import json
from collections.abc import AsyncGenerator
from datetime import UTC, date, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError as PydanticValidationError
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker, create_async_engine

from app.connectors.registry import build_connector_bundle, get_connectors, get_mock_connector_state
from app.core.auth import CallerIdentity, RoleMappingOverride, get_caller_identity
from app.core.config import get_settings
from app.core.crypto import encrypt_field
from app.core.errors import ValidationAppError
from app.db.session import apply_rls_context, get_db
from app.main import create_app
from app.models.h1_org import HrBranches, HrCompanies, HrDepartments, HrDesignations
from app.models.h2_employees import HrEmployeeAssignments, HrEmployees
from app.models.h10_governance import HrRestrictedAccessLog
from app.models.outbox import HrOutboxEvent
from app.schemas.employees import ChangeRequestCreate, ChangeRequestDecide
from app.services.employee.self_service import _apply_approved_change_request, decide_change_request


def _dev_headers(
    *,
    user_id: UUID,
    company_id: UUID,
    roles: list[str],
    mfa_verified: bool = True,
    purpose: str | None = None,
) -> dict[str, str]:
    headers = {
        "X-Dev-Identity": json.dumps(
            {
                "user_id": str(user_id),
                "company_id": str(company_id),
                "roles": roles,
                "mfa_verified": mfa_verified,
            }
        )
    }
    if purpose:
        headers["X-Access-Purpose"] = purpose
    return headers


def _pg_factory() -> tuple[AsyncEngine, async_sessionmaker[AsyncSession]]:
    engine = create_async_engine(get_settings().database_url, pool_pre_ping=True)
    return engine, async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False, autoflush=False)


def test_r1_4_list_endpoints_reject_out_of_bounds_pagination_and_restrict_full_directory() -> None:
    app = create_app("api")
    cid, uid, emp_id = uuid4(), uuid4(), uuid4()
    fake_session = MagicMock()
    fake_session.execute = AsyncMock(return_value=SimpleNamespace(scalar_one_or_none=lambda: None))
    fake_session.add = MagicMock()
    fake_session.commit = AsyncMock()

    async def _fake_db() -> AsyncGenerator[AsyncSession, None]:
        yield fake_session

    app.dependency_overrides[get_db] = _fake_db
    app.dependency_overrides[get_caller_identity] = lambda: CallerIdentity(
        user_id=uid, company_id=cid, employee_id=emp_id, roles=("HR_ADMIN", "EMPLOYEE")
    )
    client = TestClient(app)
    for path in (
        "/api/v1/employees?limit=201",
        "/api/v1/employees/change-requests?offset=-1",
        f"/api/v1/employees/{emp_id}/assignments?limit=0",
        f"/api/v1/employees/{emp_id}/bank-accounts?offset=-1",
        "/api/v1/me/contacts?limit=201",
        "/api/v1/me/change-requests?offset=-1",
        "/api/v1/talent/candidates?limit=201",
        "/api/v1/talent/applications?offset=-1",
        "/api/v1/talent/interviews?limit=201",
        "/api/v1/talent/offers?offset=-1",
        "/api/v1/onboarding/templates?limit=0",
        "/api/v1/onboarding/checklists?offset=-1",
        "/api/v1/employees/change-requests?status=INVALID_STATUS",
        "/api/v1/me/change-requests?status=INVALID_STATUS",
        "/api/v1/org/positions?position_status=INVALID_POS",
        "/api/v1/governance/policy-decisions?channel=INVALID_CHAN",
    ):
        assert client.get(path).status_code == 422

    # CTO and overridden BRANCH_MANAGER (denying CONFIDENTIAL) both fail view=full while view=options succeeds
    cto = CallerIdentity(user_id=uid, company_id=cid, employee_id=emp_id, roles=("CTO",))
    bm_denied = CallerIdentity(
        user_id=uid,
        company_id=cid,
        employee_id=emp_id,
        roles=("BRANCH_MANAGER",),
        assigned_branch_ids=(uuid4(),),
        role_mapping_overrides=(
            RoleMappingOverride(
                role_code="BRANCH_MANAGER",
                scope_code="BRANCH",
                allowed_classes=("PUBLIC_DIRECTORY", "INTERNAL"),
                denied_classes=("CONFIDENTIAL",),
            ),
        ),
    )
    fake_session.execute = AsyncMock(return_value=SimpleNamespace(all=list))
    for restricted in (cto, bm_denied):
        app.dependency_overrides[get_caller_identity] = lambda r=restricted: r  # type: ignore[misc]
        assert client.get("/api/v1/employees?view=full").status_code == 403
        assert client.get("/api/v1/employees?view=options").status_code == 200


def test_change_request_schema_validates_payloads_eagerly_and_blocks_unknown_type() -> None:
    with pytest.raises(PydanticValidationError):
        ChangeRequestCreate(change_type="BANK", proposed_values={"ifsc_code": "BAD"})
    with pytest.raises(PydanticValidationError):
        ChangeRequestCreate(change_type="STATUTORY_ID", proposed_values={"id_type": "PAN", "value": "NOPE"})
    with pytest.raises(PydanticValidationError):
        ChangeRequestCreate(change_type="NAME", proposed_values={"first_name": "   "})
    with pytest.raises(ValidationAppError, match="malformed"):
        _apply_approved_change_request(
            MagicMock(joining_date=date(2027, 1, 1)), "UNKNOWN", encrypt_field(json.dumps({"x": 1}))
        )


async def test_bank_and_statutory_change_request_reject_malformed_decrypted_payloads() -> None:
    cid, emp_id = uuid4(), uuid4()
    hr = CallerIdentity(user_id=uuid4(), company_id=cid, roles=("HR_ADMIN",))
    emp = MagicMock(employee_id=emp_id, user_id=uuid4(), joining_date=date(2027, 1, 1))

    for chg_type, body in (
        ("BANK", {"account_token": "tok_ok_123", "account_last4": "1234", "ifsc_code": "BAD"}),
        ("STATUTORY_ID", {"id_type": "PAN", "value": "BADPAN"}),
    ):
        req = MagicMock(
            employee_id=emp_id,
            change_type=chg_type,
            request_status="PENDING",
            created_by_user_id=uuid4(),
            proposed_values_encrypted=encrypt_field(json.dumps(body)),
        )
        r1, r2, r3 = MagicMock(), MagicMock(), MagicMock()
        r1.scalar_one_or_none.return_value = req
        r2.scalar_one_or_none.return_value = emp
        r3.scalar_one_or_none.return_value = None
        sess = MagicMock()
        sess.execute = AsyncMock(side_effect=[r1, r2, r3])
        with pytest.raises(ValidationAppError, match="malformed"):
            await decide_change_request(sess, hr, uuid4(), ChangeRequestDecide(decision="APPROVED"))


@pytest.mark.pg_integration
async def test_pg19_r1_4_h3_joiner_e2e_connectors_directory_and_pan_unmask() -> None:
    engine, maker = _pg_factory()
    app = create_app("api")
    mock_bundle = build_connector_bundle(get_settings())
    state = get_mock_connector_state()
    acc_before = len(state.access_requests)
    notif_before = len(state.notifications)

    async def _override_db() -> AsyncGenerator[AsyncSession, None]:
        async with maker() as s:
            yield s

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_connectors] = lambda: mock_bundle
    try:
        cid, br_id, dept_id, desig_id, desig_dh_id, hm_emp_id, dh_emp_id = (uuid4() for _ in range(7))
        hr_uid, hr_approver_uid, dept_head_uid, fin_uid, hm_uid, joiner_uid = (uuid4() for _ in range(6))

        async with maker() as s:
            s.add(HrCompanies(company_id=cid, organisation_id=uuid4(), company_code=f"T{uuid4().hex[:7]}", legal_name="Talent Co", payroll_currency="INR", company_status="ACTIVE"))
            await s.flush()
            s.add_all([
                HrDesignations(designation_id=desig_id, company_id=cid, designation_code="SITE_INSPECTION_OFFICER", title="Field Officer", role_category="BRANCH_FUNCTIONAL", is_active=True),
                HrDesignations(designation_id=desig_dh_id, company_id=cid, designation_code="DEPARTMENT_HEAD", title="Department Head", role_category="DEPARTMENT_HIERARCHY", is_active=True),
            ])
            s.add(HrBranches(branch_id=br_id, company_id=cid, office_id=uuid4(), branch_code=f"TB{uuid4().hex[:6]}", branch_name="Talent Branch", is_head_office=False, reporting_pattern="SMALL_BRANCH", branch_status="ACTIVE"))
            await s.flush()
            s.add(HrDepartments(department_id=dept_id, company_id=cid, branch_id=br_id, department_code="OPS", department_name="Operations", valid_from=date(2027, 1, 1)))
            await apply_rls_context(s, company_id=cid, branch_ids=["*"])
            s.add_all([
                HrEmployees(employee_id=hm_emp_id, company_id=cid, employee_number="HM-01", user_id=hm_uid, first_name="Hiring", last_name="Mgr", employment_type="PERMANENT", joining_date=date(2026, 1, 1), employee_status="ACTIVE", sensitivity_class="CONFIDENTIAL"),
                HrEmployees(employee_id=dh_emp_id, company_id=cid, employee_number="DH-01", user_id=dept_head_uid, first_name="Dept", last_name="Head", employment_type="PERMANENT", joining_date=date(2026, 1, 1), employee_status="ACTIVE", sensitivity_class="CONFIDENTIAL"),
            ])
            await s.flush()
            s.add_all([
                HrEmployeeAssignments(employee_id=hm_emp_id, branch_id=br_id, department_id=dept_id, designation_id=desig_id, is_primary=True, valid_from=date(2026, 1, 1)),
                HrEmployeeAssignments(employee_id=dh_emp_id, branch_id=br_id, department_id=dept_id, designation_id=desig_dh_id, is_primary=True, valid_from=date(2026, 1, 1)),
            ])
            await s.commit()

        hr_hdrs = _dev_headers(user_id=hr_uid, company_id=cid, roles=["HR_ADMIN"], purpose="Joiner verification")
        hr2_hdrs = _dev_headers(user_id=hr_approver_uid, company_id=cid, roles=["HR_ADMIN"], purpose="Requisition signoff")
        dh_hdrs = _dev_headers(user_id=dept_head_uid, company_id=cid, roles=["DEPARTMENT_HEAD"])
        fin_hdrs = _dev_headers(user_id=fin_uid, company_id=cid, roles=["FINANCIAL_ADMIN"], purpose="Offer CTC review")

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            req_resp = await client.post(
                "/api/v1/talent/requisitions",
                json={"requisition_reference": f"REQ-{uuid4().hex[:8]}", "proposed_designation_id": str(desig_id), "branch_id": str(br_id), "department_id": str(dept_id), "reason": "NEW", "hiring_manager_employee_id": str(hm_emp_id)},
                headers=hr_hdrs,
            )
            assert req_resp.status_code == 201
            req_id = req_resp.json()["requisition_id"]
            for step_no, hdrs in ((1, dh_hdrs), (2, hr2_hdrs), (3, fin_hdrs)):
                step_res = await client.post(f"/api/v1/talent/requisitions/{req_id}/approvals/{step_no}", json={"decision": "APPROVED"}, headers=hdrs)
                assert step_res.status_code == 200
            assert step_res.json()["requisition_status"] == "OPEN"

            cand_resp = await client.post("/api/v1/talent/candidates", json={"full_name": "Arjun Das", "email": "arjun.das@btp.example.com", "source": "CAREERS_PAGE"}, headers=hr_hdrs)
            assert cand_resp.status_code == 201
            cand_id = cand_resp.json()["candidate_id"]
            assert len((await client.get("/api/v1/talent/candidates?search=arjun", headers=hr_hdrs)).json()) >= 1
            app_resp = await client.post("/api/v1/talent/applications", json={"requisition_id": req_id, "candidate_id": cand_id}, headers=hr_hdrs)
            assert app_resp.status_code == 201
            app_id = app_resp.json()["application_id"]
            assert len((await client.get(f"/api/v1/talent/applications?requisition_id={req_id}", headers=hr_hdrs)).json()) == 1
            iv_resp = await client.post("/api/v1/talent/interviews", json={"application_id": app_id, "round_no": 1, "scheduled_at": datetime.now(UTC).isoformat(), "panel_user_ids": [str(hm_uid)], "rating": 5, "recommendation": "HIRE"}, headers=hr_hdrs)
            assert iv_resp.status_code == 201 and len((await client.get(f"/api/v1/talent/interviews?application_id={app_id}", headers=hr_hdrs)).json()) == 1

            offer_resp = await client.post("/api/v1/talent/offers", json={"application_id": app_id, "designation_id": str(desig_id), "annual_ctc": "1250000.00", "proposed_joining_date": "2027-02-01"}, headers=hr_hdrs)
            assert offer_resp.status_code == 201 and offer_resp.json()["annual_ctc"] is None
            offer_id = offer_resp.json()["offer_id"]
            assert (await client.get(f"/api/v1/talent/offers?application_id={app_id}", headers=hr_hdrs)).json()[0]["annual_ctc"] is None
            assert (await client.get(f"/api/v1/talent/offers?application_id={app_id}", headers=fin_hdrs)).json()[0]["annual_ctc"] == "1250000.00"

            tpl_resp = await client.post("/api/v1/onboarding/templates", json={"checklist_type": "ONBOARDING", "branch_id": str(br_id), "items": [{"item_code": "ID_PROOF", "owner_role": "HR_ADMIN", "requires_evidence": True, "due_offset_days": 1}]}, headers=hr_hdrs)
            assert tpl_resp.status_code == 201 and len((await client.get("/api/v1/onboarding/templates?checklist_type=ONBOARDING", headers=hr_hdrs)).json()) >= 1

            emp_no = f"J{uuid4().hex[:7].upper()}"
            acc = await client.post(f"/api/v1/talent/offers/{offer_id}/accept", json={"employee_number": emp_no, "user_id": str(joiner_uid)}, headers=hr_hdrs)
            assert acc.status_code == 200
            new_emp_id = acc.json()["employee_id"]

            checklists = (await client.get(f"/api/v1/onboarding/checklists?employee_id={new_emp_id}", headers=hr_hdrs)).json()
            assert len(checklists) == 1 and len(checklists[0]["items"]) == 1
            item_id = checklists[0]["items"][0]["item_id"]
            assert (await client.post(f"/api/v1/onboarding/checklist-items/{item_id}/complete", json={"item_status": "DONE", "evidence_document_id": str(uuid4())}, headers=hr_hdrs)).status_code == 200
            assert (await client.get(f"/api/v1/onboarding/checklists?employee_id={new_emp_id}", headers=hr_hdrs)).json()[0]["checklist_status"] == "COMPLETED"

            act = await client.post(f"/api/v1/onboarding/joiners/{new_emp_id}/activate", json={"user_id": str(joiner_uid), "shared_roles_to_request": ["EMPLOYEE"]}, headers=hr_hdrs)
            assert act.status_code == 200 and act.json()["request_type"] == "JOINER"

            joiner_hdrs = _dev_headers(user_id=joiner_uid, company_id=cid, roles=["EMPLOYEE"])
            assert (await client.get("/api/v1/me", headers=joiner_hdrs)).json()["employee_id"] == new_emp_id
            assert len((await client.get(f"/api/v1/employees?view=options&search={emp_no}", headers=joiner_hdrs)).json()) == 1

            pan_val = f"ABCDE{uuid4().int % 9000 + 1000}Z"
            assert (await client.put(f"/api/v1/employees/{new_emp_id}/statutory-ids", json={"id_type": "PAN", "value": pan_val}, headers=hr_hdrs)).status_code == 200
            unmasked = await client.post(f"/api/v1/employees/{new_emp_id}/statutory-ids/PAN/unmask", json={"purpose": "Onboarding KYC filing"}, headers=hr_hdrs)
            assert unmasked.status_code == 200 and unmasked.json()["value"] == pan_val

        assert len(state.access_requests) >= acc_before + 1
        assert state.access_requests[-1].request_type == "JOINER"
        assert len(state.notifications) >= notif_before + 3
        async with maker() as verify_s:
            await apply_rls_context(verify_s, company_id=cid, branch_ids=["*"])
            audit_cnt = (await verify_s.execute(select(func.count(HrRestrictedAccessLog.access_log_id)).where(HrRestrictedAccessLog.employee_id == UUID(new_emp_id)))).scalar_one()
            outbox_cnt = (await verify_s.execute(select(func.count(HrOutboxEvent.outbox_id)).where(HrOutboxEvent.aggregate_id == UUID(new_emp_id)))).scalar_one()
            assert audit_cnt >= 1 and outbox_cnt >= 1
    finally:
        await engine.dispose()


@pytest.mark.pg_integration
async def test_pg19_r1_4_abac_isolation_and_bank_statutory_change_requests() -> None:
    engine, maker = _pg_factory()
    app = create_app("api")

    async def _override_db() -> AsyncGenerator[AsyncSession, None]:
        async with maker() as s:
            yield s

    app.dependency_overrides[get_db] = _override_db
    try:
        cid, br_a, br_b, desig_bm, desig_emp = uuid4(), uuid4(), uuid4(), uuid4(), uuid4()
        emp_bm, emp_a, emp_b = uuid4(), uuid4(), uuid4()
        uid_bm, uid_a, uid_b, hr_uid = uuid4(), uuid4(), uuid4(), uuid4()

        async with maker() as s:
            s.add(HrCompanies(company_id=cid, organisation_id=uuid4(), company_code=f"A{uuid4().hex[:7]}", legal_name="ABAC Co", payroll_currency="INR", company_status="ACTIVE"))
            await s.flush()
            s.add_all([
                HrDesignations(designation_id=desig_bm, company_id=cid, designation_code="BRANCH_MANAGER", title="Branch Manager", role_category="BRANCH_LEADERSHIP", is_active=True),
                HrDesignations(designation_id=desig_emp, company_id=cid, designation_code="DEPARTMENT_EMPLOYEE", title="Employee", role_category="BRANCH_WORKFORCE", is_active=True),
            ])
            s.add_all([
                HrBranches(branch_id=br_a, company_id=cid, office_id=uuid4(), branch_code=f"AA{uuid4().hex[:6]}", branch_name="Branch A", is_head_office=False, reporting_pattern="SMALL_BRANCH", branch_status="ACTIVE"),
                HrBranches(branch_id=br_b, company_id=cid, office_id=uuid4(), branch_code=f"AB{uuid4().hex[:6]}", branch_name="Branch B", is_head_office=False, reporting_pattern="SMALL_BRANCH", branch_status="ACTIVE"),
            ])
            await s.flush()
            await apply_rls_context(s, company_id=cid, branch_ids=["*"])
            s.add_all([
                HrEmployees(employee_id=emp_bm, company_id=cid, employee_number="AB-BM", user_id=uid_bm, first_name="Meera", employment_type="PERMANENT", joining_date=date(2026, 1, 1), employee_status="ACTIVE", sensitivity_class="CONFIDENTIAL"),
                HrEmployees(employee_id=emp_a, company_id=cid, employee_number="AB-A1", user_id=uid_a, first_name="Siva", employment_type="PERMANENT", joining_date=date(2026, 1, 1), employee_status="ACTIVE", sensitivity_class="CONFIDENTIAL"),
                HrEmployees(employee_id=emp_b, company_id=cid, employee_number="AB-B1", user_id=uid_b, first_name="Raja", employment_type="PERMANENT", joining_date=date(2026, 1, 1), employee_status="ACTIVE", sensitivity_class="CONFIDENTIAL"),
            ])
            await s.flush()
            s.add_all([
                HrEmployeeAssignments(employee_id=emp_bm, branch_id=br_a, designation_id=desig_bm, is_primary=True, valid_from=date(2026, 1, 1)),
                HrEmployeeAssignments(employee_id=emp_a, branch_id=br_a, designation_id=desig_emp, is_primary=True, valid_from=date(2026, 1, 1)),
                HrEmployeeAssignments(employee_id=emp_b, branch_id=br_b, designation_id=desig_emp, is_primary=True, valid_from=date(2026, 1, 1)),
            ])
            await s.commit()

        bm_hdrs = _dev_headers(user_id=uid_bm, company_id=cid, roles=["BRANCH_MANAGER"])
        a_hdrs = _dev_headers(user_id=uid_a, company_id=cid, roles=["EMPLOYEE"])
        hr_hdrs = _dev_headers(user_id=hr_uid, company_id=cid, roles=["HR_ADMIN"], purpose="Verify approved self-service ID")

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            dir_bm = await client.get("/api/v1/employees", headers=bm_hdrs)
            assert dir_bm.status_code == 200
            returned_ids = {row["employee_id"] for row in dir_bm.json()}
            assert {str(emp_bm), str(emp_a)} == returned_ids
            assert str(emp_b) not in returned_ids
            assert (await client.get(f"/api/v1/employees/{emp_b}", headers=bm_hdrs)).status_code == 403
            assert (await client.get(f"/api/v1/employees/{emp_b}/assignments", headers=bm_hdrs)).status_code == 403
            assert (await client.get(f"/api/v1/employees/{emp_b}/bank-accounts", headers=bm_hdrs)).status_code == 403

            contact_resp = await client.post("/api/v1/me/contacts", json={"contact_type": "EMERGENCY", "name": "Mom", "value": "9876543210"}, headers=a_hdrs)
            assert contact_resp.status_code == 201 and contact_resp.headers["location"] == "/api/v1/me/contacts"
            contacts = (await client.get("/api/v1/me/contacts", headers=a_hdrs)).json()
            assert len(contacts) == 1 and contacts[0]["masked_value"].endswith("3210")

            pan_val = f"FGHIJ{uuid4().int % 9000 + 1000}K"
            bank_cr = await client.post("/api/v1/me/change-requests", json={"change_type": "BANK", "proposed_values": {"account_token": "tok_icic_9999", "account_last4": "7890", "ifsc_code": "ICIC0001234", "valid_from": "2027-01-15"}}, headers=a_hdrs)
            assert bank_cr.status_code == 201
            bank_req = bank_cr.json()["change_request_id"]
            assert bank_cr.headers["location"] == f"/api/v1/me/change-requests/{bank_req}"
            stat_cr = await client.post("/api/v1/me/change-requests", json={"change_type": "STATUTORY_ID", "proposed_values": {"id_type": "PAN", "value": pan_val}}, headers=a_hdrs)
            assert stat_cr.status_code == 201
            stat_req = stat_cr.json()["change_request_id"]
            assert len((await client.get("/api/v1/me/change-requests?status=PENDING", headers=a_hdrs)).json()) == 2
            assert len((await client.get(f"/api/v1/employees/change-requests?employee_id={emp_a}&status=PENDING", headers=hr_hdrs)).json()) == 2

            # SoD: self-approval blocked
            assert (await client.post(f"/api/v1/employees/change-requests/{bank_req}/decide", json={"decision": "APPROVED"}, headers=a_hdrs)).status_code == 403

            assert (await client.post(f"/api/v1/employees/change-requests/{bank_req}/decide", json={"decision": "APPROVED"}, headers=hr_hdrs)).status_code == 200
            assert (await client.post(f"/api/v1/employees/change-requests/{stat_req}/decide", json={"decision": "APPROVED"}, headers=hr_hdrs)).status_code == 200

            banks = (await client.get(f"/api/v1/employees/{emp_a}/bank-accounts", headers=a_hdrs)).json()
            assert len(banks) == 1 and banks[0]["account_last4"] == "7890" and "account_token" not in banks[0]
            assert (await client.post(f"/api/v1/employees/{emp_a}/statutory-ids/PAN/unmask", json={"purpose": "Verify approved ID"}, headers=hr_hdrs)).json()["value"] == pan_val
    finally:
        await engine.dispose()
