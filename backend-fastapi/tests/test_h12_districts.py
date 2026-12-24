"""Tests for Module H12 (District Offices, Franchises, Field Officers & CRMS Personas)."""

from datetime import date
from uuid import uuid4

import pytest
from pydantic import ValidationError as PydanticValidationError

from app.core.auth import CallerIdentity
from app.core.errors import ForbiddenError, ValidationAppError
from app.schemas.districts import FranchiseAgreementCreate, PersonaGrantCreate, WorkerLocationUpsert
from app.services.districts import assert_agreement_activatable, assert_persona_grant_authorized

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
