"""HR-FR-001 cross-system adapter parity, outbox CloudEvents, MCP & Flow #25 sync tests."""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncGenerator
from datetime import date
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker, create_async_engine

from app.connectors.http_live import HttpSharedCoreAdapter, UpstreamUnavailableError
from app.connectors.mock import MockConnectorState, MockEventBusAdapter
from app.connectors.protocols import SharedOfficeRecord, SharedOfficeRequest
from app.connectors.registry import build_connector_bundle, get_connectors
from app.core.auth import CallerIdentity
from app.core.config import Settings, get_settings
from app.db.session import apply_rls_context, get_db
from app.main import create_app
from app.mcp.guardrails import bind_mcp_caller
from app.mcp.tools_org_emp import org_list_branches
from app.models.h1_org import HrBranches, HrCompanies, HrDesignations
from app.models.h2_employees import HrEmployeeAssignments, HrEmployees
from app.models.h12_district import HrBranchDistricts
from app.models.notifications import HrUserNotifications
from app.models.outbox import HrOutboxEvent
from app.worker.r1_inbound import process_inbound_event
from app.worker.runner import _publish_single_outbox_event

pytestmark = pytest.mark.pg_integration


def _pg_factory() -> tuple[AsyncEngine, async_sessionmaker[AsyncSession]]:
    engine = create_async_engine(get_settings().database_url, pool_pre_ping=True)
    return engine, async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False, autoflush=False)


def test_http_shared_core_adapter_office_lookup_request_and_503() -> None:
    org_id, office_id = uuid4(), uuid4()

    def _handler(req: httpx.Request) -> httpx.Response:
        if req.url.path == f"/api/v1/offices/{office_id}" and req.method == "GET":
            return httpx.Response(
                200,
                json={
                    "office_id": str(office_id),
                    "organisation_id": str(org_id),
                    "office_code": "CHN-SHARED",
                    "office_name": "Chennai Shared",
                    "office_status": "ACTIVE",
                },
            )
        if req.url.path.startswith("/api/v1/offices/") and req.method == "GET":
            return httpx.Response(404)
        if req.url.path == "/api/v1/offices" and req.method == "POST":
            assert req.headers.get("Idempotency-Key") == "idem-1"
            return httpx.Response(
                201,
                json={
                    "office_id": str(office_id),
                    "organisation_id": str(org_id),
                    "office_code": "NEW-OFF",
                    "office_name": "Requested Office",
                    "office_status": "ACTIVE",
                },
            )
        return httpx.Response(503)

    adapter = HttpSharedCoreAdapter("https://shared.btp.test", transport=httpx.MockTransport(_handler))

    async def _run() -> None:
        found = await adapter.get_office(office_id)
        assert found is not None and found.office_code == "CHN-SHARED"
        assert await adapter.get_office(uuid4()) is None
        created = await adapter.request_office(
            SharedOfficeRequest(
                organisation_id=org_id,
                office_code="NEW-OFF",
                office_name="Requested Office",
                parent_office_id=None,
                correlation_id="corr-1",
                idempotency_key="idem-1",
            )
        )
        assert created.office_id == office_id

        down_adapter = HttpSharedCoreAdapter(
            "https://shared.btp.test",
            transport=httpx.MockTransport(lambda _r: httpx.Response(503)),
        )
        with pytest.raises(UpstreamUnavailableError):
            await down_adapter.get_office(office_id)

    asyncio.run(_run())


async def test_hr_fr_001_shared_offices_outbox_mcp_and_office_deactivation() -> None:
    engine, maker = _pg_factory()
    mock_state = MockConnectorState()
    org_id, office_id = uuid4(), uuid4()
    mock_state.shared_offices[office_id] = SharedOfficeRecord(
        office_id=office_id,
        organisation_id=org_id,
        office_code="SHARED-01",
        office_name="Madurai Office",
        office_status="ACTIVE",
    )
    app = create_app("api")

    async def _override_db() -> AsyncGenerator[AsyncSession, None]:
        async with maker() as s:
            yield s

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_connectors] = lambda: build_connector_bundle(
        Settings(integration_mode="mock"), mock_state=mock_state
    )
    try:
        async with maker() as s:
            comp = HrCompanies(
                organisation_id=org_id,
                company_code=f"SY{org_id.hex[:6]}",
                legal_name="Sync Corp",
                payroll_currency="INR",
                company_status="PLANNED",
            )
            s.add(comp)
            await s.commit()
            comp_id = comp.company_id

        admin_uid = uuid4()
        admin_hdrs = {
            "X-Dev-Identity": json.dumps({
                "user_id": str(admin_uid),
                "company_id": str(comp_id),
                "roles": ["OVERALL_ADMIN"],
                "mfa_verified": True,
            })
        }

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            before_list = await client.get("/api/v1/org/shared-offices", headers=admin_hdrs)
            assert before_list.status_code == 200
            assert before_list.json()[0]["is_mapped_in_hrms"] is False

            req_new = await client.post(
                "/api/v1/org/shared-offices",
                json={"organisation_id": str(org_id), "office_code": "MDU-2", "office_name": "Madurai Annex"},
                headers=admin_hdrs,
            )
            assert req_new.status_code == 201
            assert len(mock_state.shared_offices) == 2

            created_br = await client.post(
                "/api/v1/org/branches",
                json={
                    "company_id": str(comp_id),
                    "office_id": str(office_id),
                    "branch_code": f"BR{org_id.hex[:5]}",
                    "branch_name": "Madurai Branch",
                    "is_head_office": True,
                },
                headers=admin_hdrs,
            )
            assert created_br.status_code == 201
            branch_id = UUID(created_br.json()["branch_id"])

            after_list = await client.get("/api/v1/org/shared-offices", headers=admin_hdrs)
            mapped_item = next(i for i in after_list.json() if i["office_id"] == str(office_id))
            assert mapped_item["is_mapped_in_hrms"] is True
            assert mapped_item["mapped_branch_id"] == str(branch_id)

        # Verify MCP org_list_branches carries shared office_id cleanly
        async with maker() as s:
            admin_caller = CallerIdentity(user_id=admin_uid, company_id=comp_id, roles=("OVERALL_ADMIN",))
            with bind_mcp_caller(admin_caller):
                mcp_res = await org_list_branches()
            assert mcp_res["allowed"] is True
            assert any(b["office_id"] == str(office_id) for b in mcp_res["data"]["branches"])

            # Seed an OVERALL_ADMIN employee to receive OfficeDeactivated alert
            await apply_rls_context(s, company_id=comp_id, branch_ids=["*"])
            desig = HrDesignations(
                company_id=comp_id,
                designation_code="OVERALL_ADMIN",
                title="Overall Admin",
                role_category="CORPORATE_ADMIN",
                is_active=True,
            )
            emp = HrEmployees(
                company_id=comp_id,
                user_id=admin_uid,
                employee_number=f"OA-{org_id.hex[:5]}",
                first_name="Admin",
                employment_type="PERMANENT",
                joining_date=date(2026, 1, 1),
                employee_status="ACTIVE",
                sensitivity_class="CONFIDENTIAL",
            )
            s.add_all([desig, emp])
            await s.flush()
            s.add(
                HrEmployeeAssignments(
                    employee_id=emp.employee_id,
                    branch_id=branch_id,
                    designation_id=desig.designation_id,
                    is_primary=True,
                    valid_from=date(2026, 1, 1),
                )
            )
            s.add(
                HrBranchDistricts(
                    branch_id=branch_id,
                    district_code=f"TN-{org_id.hex[:4].upper()}",
                    is_active=True,
                )
            )
            await s.commit()

            # Verify CRMS district office projection exposes exact shared office_id
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
                crms_res = await client.get("/api/v1/districts/offices", headers=admin_hdrs)
                assert crms_res.status_code == 200
                assert any(d["office_id"] == str(office_id) and d["branch_id"] == str(branch_id) for d in crms_res.json())

            # Inbound OfficeDeactivated moves branch -> PLANNED, emits BranchChanged, deduplicates replay
            msg_id = f"off-deact-{uuid4()}"
            res1 = await process_inbound_event(
                s,
                message_id=msg_id,
                event_type="OfficeDeactivated",
                source_system="SHARED_CORE",
                correlation_id="corr-deact",
                payload={"office_id": str(office_id)},
            )
            assert res1.status == "PROCESSED"
            res_dup = await process_inbound_event(
                s,
                message_id=msg_id,
                event_type="OfficeDeactivated",
                source_system="SHARED_CORE",
                correlation_id="corr-deact",
                payload={"office_id": str(office_id)},
            )
            assert res_dup.status == "DUPLICATE"

            refreshed = (await s.execute(select(HrBranches).where(HrBranches.branch_id == branch_id))).scalar_one()
            assert refreshed.branch_status == "PLANNED"
            notifs = (await s.execute(select(HrUserNotifications).where(HrUserNotifications.recipient_user_id == admin_uid))).scalars().all()
            assert any(n.notif_type == "org_alert" and n.related_id == str(branch_id) for n in notifs)

            # Verify persisted HrOutboxEvent payloads + publish through MockEventBusAdapter
            outbox_rows = (
                await s.execute(
                    select(HrOutboxEvent)
                    .where(HrOutboxEvent.aggregate_id == branch_id)
                    .order_by(HrOutboxEvent.created_at.asc())
                )
            ).scalars().all()
            assert [r.event_type for r in outbox_rows] == ["BranchCreated", "BranchChanged"]
            for row in outbox_rows:
                assert row.payload["office_id"] == str(office_id)
                assert row.payload["is_head_office"] is True
                ok = await _publish_single_outbox_event(row, MockEventBusAdapter(mock_state))
                assert ok is True
            assert len(mock_state.published_events) == 2
            assert all(e["payload"]["office_id"] == str(office_id) for e in mock_state.published_events)
    finally:
        await engine.dispose()
