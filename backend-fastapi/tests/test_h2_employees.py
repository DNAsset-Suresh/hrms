"""Unit, validation, encryption, and PDP tests for Module H2 (Employees & Self-Service)."""

from datetime import date
from uuid import uuid4

import pytest
from pydantic import ValidationError as PydanticValidationError

from app.core.auth import CallerIdentity
from app.core.errors import ValidationAppError
from app.pdp.engine import ResourceContext, evaluate_policy
from app.schemas.employees import (
    BankAccountCreate,
    ChangeRequestDecide,
    EmployeeCreate,
    EmployeeDocumentCreate,
    StatutoryIdUpsert,
)
from app.services.employees import enforce_emergency_contact_limit

COMPANY_ID = uuid4()
BRANCH_A = uuid4()
BRANCH_B = uuid4()


def test_statutory_id_validation_and_normalization() -> None:
    pan = StatutoryIdUpsert(id_type="PAN", value=" abcde1234f ")
    assert pan.value == "ABCDE1234F"

    uan = StatutoryIdUpsert(id_type="UAN", value="100200300400")
    assert uan.value == "100200300400"

    with pytest.raises(PydanticValidationError):
        StatutoryIdUpsert(id_type="PAN", value="INVALID")

    with pytest.raises(PydanticValidationError):
        StatutoryIdUpsert(id_type="UAN", value="12345")


def test_joining_age_and_tokenised_bank_account_rules() -> None:
    with pytest.raises(PydanticValidationError, match="at least 18"):
        EmployeeCreate(
            company_id=COMPANY_ID,
            employee_number="BTP-E-00099",
            first_name="Young",
            date_of_birth=date(2012, 1, 1),
            joining_date=date(2027, 1, 15),
            branch_id=BRANCH_A,
            designation_id=uuid4(),
        )

    bank = BankAccountCreate(
        account_token="tok_vault_abc123",
        account_last4="4321",
        ifsc_code="hdfc0001234",
        valid_from=date(2027, 1, 15),
    )
    assert bank.ifsc_code == "HDFC0001234"
    assert "account_number" not in bank.model_fields


def test_emergency_contact_limit_and_document_upload_rules() -> None:
    enforce_emergency_contact_limit(2, "EMERGENCY")
    with pytest.raises(ValidationAppError, match="at most 3"):
        enforce_emergency_contact_limit(3, "EMERGENCY")

    with pytest.raises(PydanticValidationError):
        EmployeeDocumentCreate(
            document_id=uuid4(),
            document_type="ID_PROOF",
            content_type="application/x-msdownload",
            size_bytes=1024,
        )

    with pytest.raises(PydanticValidationError):
        EmployeeDocumentCreate(
            document_id=uuid4(),
            document_type="ID_PROOF",
            content_type="application/pdf",
            size_bytes=(10 * 1024 * 1024) + 1,
        )


def test_change_request_rejection_requires_reason() -> None:
    with pytest.raises(PydanticValidationError, match="decision_reason"):
        ChangeRequestDecide(decision="REJECTED", decision_reason="   ")


def test_statutory_unmask_and_cross_branch_employee_pdp() -> None:
    hr_mfa = CallerIdentity(
        user_id=uuid4(),
        company_id=COMPANY_ID,
        roles=("HR_ADMIN",),
        mfa_verified=True,
    )
    bm_a = CallerIdentity(
        user_id=uuid4(),
        employee_id=uuid4(),
        company_id=COMPANY_ID,
        roles=("BRANCH_MANAGER",),
        assigned_branch_ids=(BRANCH_A,),
        mfa_verified=True,
    )
    emp_b_res = ResourceContext(
        resource_type="EMPLOYEE",
        company_id=COMPANY_ID,
        sensitivity_class="CONFIDENTIAL",
        branch_id=BRANCH_B,
        owner_employee_id=uuid4(),
    )
    stat_res = ResourceContext(
        resource_type="STATUTORY_ID",
        company_id=COMPANY_ID,
        sensitivity_class="RESTRICTED_PAYROLL",
        branch_id=BRANCH_A,
        owner_employee_id=uuid4(),
    )

    assert evaluate_policy(bm_a, emp_b_res, "employee.view").decision == "DENY"
    assert evaluate_policy(bm_a, stat_res, "hr.statutory.unmask", purpose="Audit").decision == "DENY"
    assert evaluate_policy(hr_mfa, stat_res, "hr.statutory.unmask", purpose="Statutory filing").decision == "ALLOW"
