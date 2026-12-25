"""Tests for Module H12 (District Offices, Franchises, Field Officers & CRMS Personas)."""

import asyncio
from datetime import date
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import ValidationError as PydanticValidationError

from app.api.v1.districts import router as districts_router
from app.core.auth import CallerIdentity, get_caller_identity
from app.core.errors import ForbiddenError, NotFoundError, ValidationAppError, register_exception_handlers
from app.db.session import get_db
from app.schemas.districts import FranchiseAgreementCreate, PersonaGrantCreate, WorkerLocationUpsert
from app.services.organisation import (
    assert_agreement_activatable,
    assert_persona_grant_authorized,
    create_franchise_agreement,
    revoke_crms_persona,
    upsert_worker_base_location,
)

COMPANY_ID = uuid4()
BRANCH_A = uuid4()
BRANCH_B = uuid4()


def test_franchise_agreement_requires_signed_document_when_active() -> None:
    with pytest.raises(PydanticValidationError, match="agreement_document_id"):
        FranchiseAgreementCreate(
            franchise_id=uuid4(),
            agreement_document_id=None,
            valid_from=date(2027, 1, 1),
            status="ACTIVE",
        )

    with pytest.raises(ValidationAppError, match="agreement_document_id"):
        assert_agreement_activatable(agreement_document_id=None, target_status="ACTIVE")


def test_persona_grant_requires_reason_and_subject() -> None:
    with pytest.raises(PydanticValidationError):
        PersonaGrantCreate(
            employee_id=uuid4(),
            persona_id=uuid4(),
            reason="",
        )

    with pytest.raises(PydanticValidationError, match="employee_id or board_member_id"):
        PersonaGrantCreate(
            persona_id=uuid4(),
            reason="Board access",
        )


def test_persona_grant_authority_enforces_system_vs_department_admin_scope() -> None:
    overall_admin = CallerIdentity(user_id=uuid4(), company_id=COMPANY_ID, roles=("OVERALL_ADMIN",))
    dept_ops = CallerIdentity(
        user_id=uuid4(),
        company_id=COMPANY_ID,
        roles=("DEPARTMENT_HEAD",),
        assigned_branch_ids=(BRANCH_A,),
    )
    dept_marketing = CallerIdentity(
        user_id=uuid4(),
        company_id=COMPANY_ID,
        roles=("DEPARTMENT_HEAD",),
        assigned_branch_ids=(BRANCH_A,),
    )

    # System Admin can grant any persona with SYSTEM_ADMIN in grantable_by
    assert_persona_grant_authorized(
        overall_admin,
        grantable_by=["SYSTEM_ADMIN", "DEPARTMENT_ADMIN:OPERATIONS"],
        scope_type="DISTRICT",
        scope_office_id=BRANCH_A,
        caller_department_code=None,
    )

    # Operations Dept Admin can grant DISTRICT_STAFF within assigned Branch A
    assert_persona_grant_authorized(
        dept_ops,
        grantable_by=["SYSTEM_ADMIN", "DEPARTMENT_ADMIN:OPERATIONS"],
        scope_type="DISTRICT",
        scope_office_id=BRANCH_A,
        caller_department_code="OPERATIONS",
    )

    # Operations Dept Admin cannot grant outside assigned Branch A
    with pytest.raises(ForbiddenError, match="outside assigned branch scope"):
        assert_persona_grant_authorized(
            dept_ops,
            grantable_by=["SYSTEM_ADMIN", "DEPARTMENT_ADMIN:OPERATIONS"],
            scope_type="DISTRICT",
            scope_office_id=BRANCH_B,
            caller_department_code="OPERATIONS",
        )

    # Marketing Dept Admin cannot grant Operations persona
    with pytest.raises(ForbiddenError, match="cannot grant"):
        assert_persona_grant_authorized(
            dept_marketing,
            grantable_by=["SYSTEM_ADMIN", "DEPARTMENT_ADMIN:OPERATIONS"],
            scope_type="DISTRICT",
            scope_office_id=BRANCH_A,
            caller_department_code="MARKETING",
        )


def test_worker_location_coordinate_bounds() -> None:
    loc = WorkerLocationUpsert(latitude=11.0168, longitude=76.9558)
    assert loc.latitude == 11.0168

    with pytest.raises(PydanticValidationError):
        WorkerLocationUpsert(latitude=95.0, longitude=76.9558)


def test_create_franchise_agreement_rejects_missing_document_with_422_validation_error() -> None:
    caller = CallerIdentity(user_id=uuid4(), company_id=COMPANY_ID, roles=("HR_ADMIN",))
    session = MagicMock()
    payload = FranchiseAgreementCreate.model_construct(
        franchise_id=uuid4(),
        agreement_document_id=None,
        valid_from=date(2027, 1, 1),
        valid_to=None,
        status="DRAFT",
    )

    with pytest.raises(ValidationAppError, match="agreement_document_id"):
        asyncio.run(create_franchise_agreement(session, caller, payload))


def test_upsert_location_and_revoke_persona_block_cross_company_targets() -> None:
    caller = CallerIdentity(user_id=uuid4(), company_id=COMPANY_ID, roles=("HR_ADMIN",))
    session = MagicMock()
    result = MagicMock()
    result.scalar_one_or_none.return_value = None
    session.execute = AsyncMock(return_value=result)

    with pytest.raises(NotFoundError):
        asyncio.run(
            upsert_worker_base_location(
                session,
                caller,
                uuid4(),
                WorkerLocationUpsert(latitude=11.0, longitude=77.0),
            )
        )

    with pytest.raises(NotFoundError):
        asyncio.run(revoke_crms_persona(session, caller, uuid4(), "Offboarding cleanup"))


def test_districts_list_routes_reject_out_of_bounds_pagination() -> None:
    app = FastAPI()
    register_exception_handlers(app)
    app.include_router(districts_router, prefix="/api/v1")

    caller = CallerIdentity(
        user_id=uuid4(),
        company_id=COMPANY_ID,
        employee_id=uuid4(),
        roles=("HR_ADMIN",),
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

    client = TestClient(app)
    bad_franchises = client.get("/api/v1/franchises?limit=201")
    bad_offices = client.get("/api/v1/districts/offices?offset=-1")

    assert bad_franchises.status_code == 422
    assert bad_offices.status_code == 422
