"""Phase A2.2 Enterprise API Audit — H1, H2, H10, H12 Tenant Isolation, Encryption, SoD & Audit Logs."""

from __future__ import annotations

import json
from collections.abc import AsyncGenerator
from datetime import date
from decimal import Decimal
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker, create_async_engine

from app.connectors.mock_roles import mock_role_id
from app.core.config import get_settings
from app.db.session import apply_rls_context, get_db
from app.main import create_app
from app.models.h1_org import HrBranches, HrCompanies, HrDesignations, HrGrades
from app.models.h2_employees import (
    HrEmployeeAssignments,
    HrEmployees,
    HrEmployeeStatutoryIds,
)
from app.models.h10_governance import HrPolicyDecisions, HrRestrictedAccessLog
from app.models.h12_district import (
    FranchiseAgreements,
    HrFranchises,
)

pytestmark = pytest.mark.pg_integration


def _dev_headers(
    *,
    user_id: UUID,
    company_id: UUID,
    roles: list[str],
    employee_id: UUID | None = None,
    branch_ids: list[UUID] | None = None,
    mfa_verified: bool = False,
    is_active: bool = True,
) -> dict[str, str]:
    return {
        "X-Dev-Identity": json.dumps(
            {
                "user_id": str(user_id),
                "company_id": str(company_id),
                "roles": roles,
                "employee_id": str(employee_id) if employee_id else None,
                "assigned_branch_ids": [str(b) for b in (branch_ids or [])],
                "mfa_verified": mfa_verified,
                "is_active": is_active,
            }
        )
    }


def _pg_factory() -> tuple[AsyncEngine, async_sessionmaker[AsyncSession]]:
    settings = get_settings()
    engine = create_async_engine(settings.database_url, pool_pre_ping=True)
    return engine, async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False, autoflush=False)


async def _seed_two_tenants(session: AsyncSession) -> dict[str, UUID]:
    org_a, org_b = uuid4(), uuid4()
    comp_a, comp_b = uuid4(), uuid4()
    br_a1, br_a2, br_b1 = uuid4(), uuid4(), uuid4()
    desig_a, desig_b = uuid4(), uuid4()
    grade_a, grade_b = uuid4(), uuid4()
    emp_a1_id, emp_a2_id, emp_b_id = uuid4(), uuid4(), uuid4()
    emp_a1_uid, emp_a2_uid, emp_b_uid = uuid4(), uuid4(), uuid4()
    fr_b_id, fr_b_ag_id = uuid4(), uuid4()
    persona_id = UUID("10000000-0000-0000-0000-000000000004")
    suf = uuid4().hex[:6].upper()

    session.add_all(
        [
            HrCompanies(
                company_id=comp_a,
                organisation_id=org_a,
                company_code=f"CA{suf}",
                legal_name="Tenant A Ltd",
                payroll_currency="INR",
                company_status="ACTIVE",
            ),
            HrCompanies(
                company_id=comp_b,
                organisation_id=org_b,
                company_code=f"CB{suf}",
                legal_name="Tenant B Ltd",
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
                branch_name="Tenant A Branch 1",
                is_head_office=True,
                reporting_pattern="HEAD_OFFICE",
                branch_status="ACTIVE",
            ),
            HrBranches(
                branch_id=br_a2,
                company_id=comp_a,
                office_id=uuid4(),
                branch_code=f"A2{suf}",
                branch_name="Tenant A Branch 2",
                is_head_office=False,
                reporting_pattern="SMALL_BRANCH",
                branch_status="ACTIVE",
            ),
            HrBranches(
                branch_id=br_b1,
                company_id=comp_b,
                office_id=uuid4(),
                branch_code=f"B1{suf}",
                branch_name="Tenant B Branch 1",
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
            HrGrades(
                grade_id=grade_a,
                company_id=comp_a,
                grade_code=f"GA{suf}",
                band_min=Decimal(20000),
                band_max=Decimal(40000),
                currency_code="INR",
            ),
            HrGrades(
                grade_id=grade_b,
                company_id=comp_b,
                grade_code=f"GB{suf}",
                band_min=Decimal(90000),
                band_max=Decimal(120000),
                currency_code="INR",
            ),
            HrFranchises(
                franchise_id=fr_b_id,
                organisation_id=org_b,
                franchise_name=f"Tenant B Franchise {suf}",
                status="ACTIVE",
            ),
        ]
    )
    await session.flush()
    session.add(
        FranchiseAgreements(
            franchise_agreement_id=fr_b_ag_id,
            franchise_id=fr_b_id,
            agreement_document_id=uuid4(),
            valid_from=date(2027, 1, 1),
            status="DRAFT",
        )
    )
    await apply_rls_context(session, company_id=comp_a, branch_ids=["*"])
    session.add_all(
        [
            HrEmployees(
                employee_id=emp_a1_id,
                company_id=comp_a,
                employee_number=f"EA1{suf}",
                user_id=emp_a1_uid,
                first_name="Arun",
                last_name="A1",
                employment_type="PERMANENT",
                joining_date=date(2027, 1, 1),
                employee_status="ACTIVE",
                sensitivity_class="CONFIDENTIAL",
            ),
            HrEmployees(
                employee_id=emp_a2_id,
                company_id=comp_a,
                employee_number=f"EA2{suf}",
                user_id=emp_a2_uid,
                first_name="Bala",
                last_name="A2",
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
                employee_id=emp_a1_id,
                branch_id=br_a1,
                designation_id=desig_a,
                is_primary=True,
                valid_from=date(2027, 1, 1),
            ),
            HrEmployeeAssignments(
                employee_id=emp_a2_id,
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
            employee_id=emp_b_id,
            company_id=comp_b,
            employee_number=f"EB1{suf}",
            user_id=emp_b_uid,
            first_name="Chitra",
            last_name="B1",
            employment_type="PERMANENT",
            joining_date=date(2027, 1, 1),
            employee_status="ACTIVE",
            sensitivity_class="CONFIDENTIAL",
        )
    )
    await session.flush()
    session.add(
        HrEmployeeAssignments(
            employee_id=emp_b_id,
            branch_id=br_b1,
            designation_id=desig_b,
            is_primary=True,
            valid_from=date(2027, 1, 1),
        )
    )
    await session.commit()
    return {
        "org_a": org_a,
        "org_b": org_b,
        "comp_a": comp_a,
        "comp_b": comp_b,
        "br_a1": br_a1,
        "br_a2": br_a2,
        "br_b1": br_b1,
        "desig_a": desig_a,
        "desig_b": desig_b,
        "grade_a": grade_a,
        "grade_b": grade_b,
        "emp_a1": emp_a1_id,
        "emp_a2": emp_a2_id,
        "emp_b": emp_b_id,
        "emp_a1_uid": emp_a1_uid,
        "emp_a2_uid": emp_a2_uid,
        "emp_b_uid": emp_b_uid,
        "fr_b": fr_b_id,
        "fr_b_ag": fr_b_ag_id,
        "persona": persona_id,
    }


async def test_h1_cross_tenant_org_read_and_write_isolation() -> None:
    engine, maker = _pg_factory()
    app = create_app("api")

    async def _override_db() -> AsyncGenerator[AsyncSession, None]:
        async with maker() as s:
            yield s

    app.dependency_overrides[get_db] = _override_db
    try:
        async with maker() as s:
            env = await _seed_two_tenants(s)

        admin_a = _dev_headers(user_id=uuid4(), company_id=env["comp_a"], roles=["OVERALL_ADMIN", "HR_ADMIN"])

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            # GET /org/companies must ONLY expose caller's own company
            comp_resp = await client.get("/api/v1/org/companies", headers=admin_a)
            assert comp_resp.status_code == 200
            comp_ids = {UUID(row["company_id"]) for row in comp_resp.json()}
            assert comp_ids == {env["comp_a"]}

            # ADR-0024 lets OVERALL_ADMIN set up branches in any company; other roles may not
            hr_a = _dev_headers(user_id=uuid4(), company_id=env["comp_a"], roles=["HR_ADMIN"])
            other = await client.get(f"/api/v1/org/branches?company_id={env['comp_b']}", headers=hr_a)
            assert other.status_code == 403

            # ?company_id=<OTHER_COMPANY> query override must be rejected with 403
            for path in ("/api/v1/org/grades",):
                resp = await client.get(f"{path}?company_id={env['comp_b']}", headers=admin_a)
                assert resp.status_code == 403, f"Expected 403 on cross-tenant {path}, got {resp.status_code}"

            # ADR-0026/0027 let OVERALL_ADMIN manage departments and job titles in any company; HR_ADMIN may not
            titles = f"/api/v1/org/designations?company_id={env['comp_b']}"
            assert (await client.get(titles, headers=hr_a)).status_code == 403
            foreign_title = {"company_id": str(env["comp_b"]), "designation_code": "HACKT", "title": "Hack", "role_category": "BRANCH_FUNCTIONAL"}
            assert (await client.post("/api/v1/org/designations", json=foreign_title, headers=hr_a)).status_code == 403
            foreign = {"company_id": str(env["comp_b"]), "branch_id": str(env["br_b1"]), "department_code": "HACKD", "department_name": "Hack", "valid_from": "2027-01-01"}
            refused = await client.post("/api/v1/org/departments", json=foreign, headers=hr_a)
            assert refused.status_code == 403, refused.text

            # ADR-0028: positions follow the same rule; HR_ADMIN stays inside its own company
            foreign_seat = {"company_id": str(env["comp_b"]), "position_code": f"POS{uuid4().hex[:6]}", "designation_id": str(env["desig_b"]), "branch_id": str(env["br_b1"]), "valid_from": "2027-01-01"}
            assert (await client.post("/api/v1/org/positions", json=foreign_seat, headers=hr_a)).status_code == 403

            # Cross-tenant POST mutations targeting comp_b must be blocked with 403
            bad_writes = [
                ("/api/v1/org/grades", {"company_id": str(env["comp_b"]), "grade_code": "HACKG", "band_min": "1000", "band_max": "2000", "currency_code": "INR"}),
                ("/api/v1/board/members", {"company_id": str(env["comp_b"]), "user_id": str(uuid4()), "board_role": "INDEPENDENT_DIRECTOR", "committees": ["AUDIT"], "term_start": "2027-01-01"}),
                ("/api/v1/board/meetings", {"company_id": str(env["comp_b"]), "meeting_date": "2027-02-01", "meeting_type": "BOARD"}),
            ]
            for path, payload in bad_writes:
                r = await client.post(path, json=payload, headers=admin_a)
                assert r.status_code == 403, f"Expected 403 on cross-tenant POST {path}, got {r.status_code}: {r.text}"

            # Reporting line across companies must be rejected (404)
            bad_rl = await client.post(
                "/api/v1/org/reporting-lines",
                json={
                    "employee_id": str(env["emp_a1"]),
                    "manager_employee_id": str(env["emp_b"]),
                    "line_type": "SOLID",
                    "valid_from": "2027-01-10",
                },
                headers=admin_a,
            )
            assert bad_rl.status_code == 404
    finally:
        await engine.dispose()


async def test_h12_cross_tenant_franchise_isolation_and_branch_abac() -> None:
    engine, maker = _pg_factory()
    app = create_app("api")

    async def _override_db() -> AsyncGenerator[AsyncSession, None]:
        async with maker() as s:
            yield s

    app.dependency_overrides[get_db] = _override_db
    try:
        async with maker() as s:
            env = await _seed_two_tenants(s)

        hr_a = _dev_headers(user_id=uuid4(), company_id=env["comp_a"], roles=["HR_ADMIN", "OVERALL_ADMIN"])
        bm_a1 = _dev_headers(
            user_id=uuid4(),
            company_id=env["comp_a"],
            roles=["BRANCH_MANAGER"],
            branch_ids=[env["br_a1"]],
        )
        dept_a1 = _dev_headers(
            user_id=uuid4(),
            company_id=env["comp_a"],
            roles=["DEPARTMENT_HEAD"],
            branch_ids=[env["br_a1"]],
        )

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            # Tenant A must never list Organisation B's franchises
            fr_list = await client.get("/api/v1/franchises", headers=hr_a)
            assert fr_list.status_code == 200
            listed_ids = {UUID(f["franchise_id"]) for f in fr_list.json()}
            assert env["fr_b"] not in listed_ids

            # Creating franchise under Org B must fail with 403
            create_fr = await client.post(
                "/api/v1/franchises",
                json={"organisation_id": str(env["org_b"]), "franchise_name": "Rogue Franchise", "status": "ACTIVE"},
                headers=hr_a,
            )
            assert create_fr.status_code == 403

            # Mutating or viewing Org B franchise / agreements / territories must fail with 404
            assert (await client.patch(f"/api/v1/franchises/{env['fr_b']}/status", json={"status": "SUSPENDED"}, headers=hr_a)).status_code == 404
            assert (await client.post("/api/v1/franchises/agreements", json={"franchise_id": str(env["fr_b"]), "agreement_document_id": str(uuid4()), "valid_from": "2027-02-01", "status": "DRAFT"}, headers=hr_a)).status_code == 404
            assert (await client.post(f"/api/v1/franchises/agreements/{env['fr_b_ag']}/activate", json={}, headers=hr_a)).status_code == 404
            assert (await client.post(f"/api/v1/franchises/agreements/{env['fr_b_ag']}/end", headers=hr_a)).status_code == 404
            assert (await client.post("/api/v1/franchises/territories", json={"franchise_agreement_id": str(env["fr_b_ag"]), "district_code": "KANCHI", "is_exclusive": True}, headers=hr_a)).status_code == 404
            assert (await client.get(f"/api/v1/franchises/{env['fr_b']}/staff", headers=hr_a)).status_code == 404

            # Branch A manager can update Branch A1 field officer location, NOT Branch A2
            assert (await client.put(f"/api/v1/districts/field-officers/{env['emp_a1']}/base-location", json={"latitude": 13.08, "longitude": 80.27}, headers=bm_a1)).status_code == 200
            assert (await client.put(f"/api/v1/districts/field-officers/{env['emp_a2']}/base-location", json={"latitude": 13.08, "longitude": 80.27}, headers=bm_a1)).status_code == 403

            # Branch A1 dept head cannot grant global CRMS persona to Branch A2 employee
            cross_grant = await client.post(
                "/api/v1/crms-access/grants",
                json={
                    "employee_id": str(env["emp_a2"]),
                    "persona_id": str(env["persona"]),
                    "caller_department_code": "OPERATIONS",
                    "reason": "Cross branch escalation test",
                },
                headers=dept_a1,
            )
            assert cross_grant.status_code == 403
    finally:
        await engine.dispose()


async def test_h10_governance_ai_proxy_and_sod_isolation() -> None:
    engine, maker = _pg_factory()
    app = create_app("api")

    async def _override_db() -> AsyncGenerator[AsyncSession, None]:
        async with maker() as s:
            yield s

    app.dependency_overrides[get_db] = _override_db
    try:
        async with maker() as s:
            env = await _seed_two_tenants(s)

        inactive_hdr = _dev_headers(user_id=uuid4(), company_id=env["comp_a"], roles=["EMPLOYEE"], is_active=False)
        roleless_hdr = _dev_headers(user_id=uuid4(), company_id=env["comp_a"], roles=[])
        emp_a1_hdr = _dev_headers(user_id=env["emp_a1_uid"], company_id=env["comp_a"], roles=["EMPLOYEE"], employee_id=env["emp_a1"])
        emp_a2_hdr = _dev_headers(user_id=env["emp_a2_uid"], company_id=env["comp_a"], roles=["EMPLOYEE"], employee_id=env["emp_a2"])
        admin_a1 = _dev_headers(user_id=env["emp_a1_uid"], company_id=env["comp_a"], roles=["OVERALL_ADMIN"])
        admin_a2 = _dev_headers(user_id=env["emp_a2_uid"], company_id=env["comp_a"], roles=["OVERALL_ADMIN"])

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            payload = {
                "session_ref": "forge-test",
                "prompt_summary": "Forged payroll approval",
                "resolved_action": "payroll.finalize",
                "resolved_resources": {},
                "decision": "ALLOW",
                "reason_code": "FORGED",
            }
            # Inactive or roleless callers cannot forge AI interaction rows
            assert (await client.post("/api/v1/governance/ai-interactions", json=payload, headers=inactive_hdr)).status_code == 403
            assert (await client.post("/api/v1/governance/ai-interactions", json=payload, headers=roleless_hdr)).status_code == 403

            # User A2 cannot bind User A1's policy decision_id into an AI interaction row
            pdp_a1 = await client.post(
                "/api/v1/governance/ai-pdp",
                json={"actions": ["self.view"], "resource_type": "EMPLOYEE", "sensitivity_class": "PUBLIC_DIRECTORY"},
                headers=emp_a1_hdr,
            )
            assert pdp_a1.status_code == 200
            a1_dec_id = pdp_a1.json()["decision_id"]
            forged_link = await client.post(
                "/api/v1/governance/ai-interactions",
                json={**payload, "resolved_action": "self.view", "decision_id": a1_dec_id},
                headers=emp_a2_hdr,
            )
            assert forged_link.status_code == 403

            # Role-mapping dual-control SoD: creator cannot self-approve
            rm = await client.post(
                "/api/v1/governance/role-mappings",
                json={
                    "designation_id": str(env["desig_a"]),
                    "unit_type": "BRANCH",
                    "shared_role_id": str(mock_role_id("BRANCH_MANAGER")),
                    "scope_code": "BRANCH",
                    "allowed_classes": ["PUBLIC_DIRECTORY", "INTERNAL"],
                },
                headers=admin_a1,
            )
            assert rm.status_code == 201
            rm_id = rm.json()["role_mapping_id"]
            assert (await client.post(f"/api/v1/governance/role-mappings/{rm_id}/approve", headers=admin_a1)).status_code == 403
            assert (await client.post(f"/api/v1/governance/role-mappings/{rm_id}/approve", headers=admin_a2)).status_code == 200

            # Recertification SoD: reviewer cannot certify own access
            rec = await client.post(
                "/api/v1/governance/recertifications",
                json={
                    "campaign_code": "2027-Q1",
                    "subject_employee_id": str(env["emp_a1"]),
                    "shared_role_id": str(uuid4()),
                    "reviewer_user_id": str(env["emp_a2_uid"]),
                },
                headers=admin_a2,
            )
            assert rec.status_code == 201
            rec_id = rec.json()["recertification_id"]
            assert (await client.post(f"/api/v1/governance/recertifications/{rec_id}/decide", json={"decision": "KEEP"}, headers=admin_a1)).status_code == 403
    finally:
        await engine.dispose()


async def test_h2_statutory_unmask_oracle_encryption_audit_and_sod() -> None:
    engine, maker = _pg_factory()
    app = create_app("api")

    async def _override_db() -> AsyncGenerator[AsyncSession, None]:
        async with maker() as s:
            yield s

    app.dependency_overrides[get_db] = _override_db
    try:
        async with maker() as s:
            env = await _seed_two_tenants(s)

        hr_no_mfa = _dev_headers(user_id=uuid4(), company_id=env["comp_a"], roles=["HR_ADMIN"], mfa_verified=False)
        hr_mfa = _dev_headers(user_id=uuid4(), company_id=env["comp_a"], roles=["HR_ADMIN"], mfa_verified=True)
        emp_a1_hdr = _dev_headers(user_id=env["emp_a1_uid"], company_id=env["comp_a"], roles=["EMPLOYEE"], employee_id=env["emp_a1"])
        emp_a2_hdr = _dev_headers(user_id=env["emp_a2_uid"], company_id=env["comp_a"], roles=["EMPLOYEE"], employee_id=env["emp_a2"])

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            # Missing statutory ID must still return 403 (NOT 404 existence oracle) when MFA/permission lacks
            oracle_probe = await client.post(
                f"/api/v1/employees/{env['emp_a1']}/statutory-ids/PAN/unmask",
                json={"purpose": "Oracle probe"},
                headers=hr_no_mfa,
            )
            assert oracle_probe.status_code == 403

            emp_probe = await client.post(
                f"/api/v1/employees/{env['emp_a1']}/statutory-ids/PAN/unmask",
                json={"purpose": "Employee self probe"},
                headers=emp_a1_hdr,
            )
            assert emp_probe.status_code == 403

            # Register PAN for emp_a1 -> verify ciphertext in PG19 + duplicate rejected across employees
            raw = uuid4().bytes
            pan = f"{''.join(chr(65 + (b % 26)) for b in raw[:5])}{int.from_bytes(raw[5:7], 'big') % 9000 + 1000}{chr(65 + (raw[7] % 26))}"
            up1 = await client.put(f"/api/v1/employees/{env['emp_a1']}/statutory-ids", json={"id_type": "PAN", "value": pan}, headers=hr_mfa)
            assert up1.status_code == 200
            dup = await client.put(f"/api/v1/employees/{env['emp_a2']}/statutory-ids", json={"id_type": "PAN", "value": pan}, headers=hr_mfa)
            assert dup.status_code == 409

            # Valid unmask returns plaintext + writes HrPolicyDecisions & HrRestrictedAccessLog
            unmask = await client.post(
                f"/api/v1/employees/{env['emp_a1']}/statutory-ids/PAN/unmask",
                json={"purpose": "Form 16 statutory verification"},
                headers=hr_mfa,
            )
            assert unmask.status_code == 200
            assert unmask.json()["value"] == pan
            dec_id = UUID(unmask.json()["decision_id"])

            # Self-service change request SoD: submitter cannot decide own request (even if also HR_ADMIN)
            cr = await client.post(
                "/api/v1/me/change-requests",
                json={"change_type": "NAME", "proposed_values": {"first_name": "ArunK"}},
                headers=emp_a1_hdr,
            )
            assert cr.status_code == 201
            cr_id = cr.json()["change_request_id"]
            emp_a1_dual = _dev_headers(user_id=env["emp_a1_uid"], company_id=env["comp_a"], roles=["HR_ADMIN"], employee_id=env["emp_a1"])
            assert (await client.post(f"/api/v1/employees/change-requests/{cr_id}/decide", json={"decision": "APPROVED"}, headers=emp_a1_dual)).status_code == 403
            # Cross-company employee_id cannot read emp_a1
            assert (await client.get(f"/api/v1/employees/{env['emp_a1']}", headers=emp_a2_hdr)).status_code == 403

        async with maker() as verify_s:
            await apply_rls_context(verify_s, company_id=env["comp_a"], branch_ids=["*"])
            row = (
                await verify_s.execute(
                    select(HrEmployeeStatutoryIds).where(HrEmployeeStatutoryIds.employee_id == env["emp_a1"])
                )
            ).scalar_one()
            assert pan.encode("utf-8") not in bytes(row.value_encrypted)
            pdp_row = (
                await verify_s.execute(select(HrPolicyDecisions).where(HrPolicyDecisions.decision_id == dec_id))
            ).scalar_one()
            assert pdp_row.decision == "ALLOW"
            assert pdp_row.action == "hr.statutory.unmask"
            log_row = (
                await verify_s.execute(select(HrRestrictedAccessLog).where(HrRestrictedAccessLog.decision_id == dec_id))
            ).scalar_one()
            assert log_row.purpose == "Form 16 statutory verification"
    finally:
        await engine.dispose()
