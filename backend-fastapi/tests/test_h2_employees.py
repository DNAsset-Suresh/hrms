"""Unit, validation, encryption, and PDP tests for Module H2 (Employees & Self-Service)."""

import asyncio
import json
from datetime import date
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import ValidationError as PydanticValidationError

from app.api.v1.employees import router as employees_router
from app.core.auth import CallerIdentity, get_caller_identity
from app.core.crypto import encrypt_field
from app.core.errors import (
    AppError,
    ForbiddenError,
    NotFoundError,
    ValidationAppError,
    register_exception_handlers,
)
from app.db.session import get_db
from app.pdp.engine import ResourceContext, evaluate_policy
from app.schemas.employees import (
    AssignmentCreate,
    BankAccountCreate,
    ChangeRequestDecide,
    EmployeeCreate,
    EmployeeDocumentCreate,
    EmployeeOut,
    StatutoryIdUpsert,
)
from app.services.employee import (
    add_bank_account,
    create_assignment,
    create_employee,
    decide_change_request,
    enforce_emergency_contact_limit,
    get_employee_profile,
    unmask_statutory_id,
)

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
    assert "account_number" not in BankAccountCreate.model_fields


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
        sensitivity_class="CONFIDENTIAL",
        branch_id=BRANCH_A,
        owner_employee_id=uuid4(),
    )

    assert evaluate_policy(bm_a, emp_b_res, "employee.view").decision == "DENY"
    assert evaluate_policy(bm_a, stat_res, "hr.statutory.unmask", purpose="Audit").decision == "DENY"
    assert evaluate_policy(hr_mfa, stat_res, "hr.statutory.unmask", purpose="Statutory filing").decision == "ALLOW"


def test_create_employee_and_lookups_enforce_company_isolation() -> None:
    caller = CallerIdentity(user_id=uuid4(), company_id=COMPANY_ID, roles=("HR_ADMIN",))
    session = MagicMock()
    missing_res = MagicMock()
    missing_res.scalar_one_or_none.return_value = None
    session.execute = AsyncMock(return_value=missing_res)

    cross_company_payload = EmployeeCreate(
        company_id=uuid4(),
        employee_number="BTP-E-00100",
        first_name="Asha",
        joining_date=date(2027, 2, 1),
        branch_id=BRANCH_A,
        designation_id=uuid4(),
    )
    with pytest.raises(ForbiddenError, match="another company"):
        asyncio.run(create_employee(session, caller, cross_company_payload))

    with pytest.raises(NotFoundError):
        asyncio.run(get_employee_profile(session, caller, uuid4()))

    with pytest.raises(NotFoundError):
        asyncio.run(
            add_bank_account(
                session,
                caller,
                uuid4(),
                BankAccountCreate(
                    account_token="tok_vault_xyz987",
                    account_last4="9988",
                    ifsc_code="SBIN0001234",
                    valid_from=date(2027, 2, 1),
                ),
            )
        )


def test_unmask_rejects_unsupported_id_type_with_422() -> None:
    caller = CallerIdentity(user_id=uuid4(), company_id=COMPANY_ID, roles=("HR_ADMIN",), mfa_verified=True)
    session = MagicMock()
    with pytest.raises(ValidationAppError, match="Unsupported statutory ID type"):
        asyncio.run(unmask_statutory_id(session, caller, uuid4(), "LICENSE", "Tax verification"))


def test_decide_change_request_enforces_sod_and_rejects_corrupt_dob_payload() -> None:
    req_id = uuid4()
    emp_id = uuid4()
    requester_user_id = uuid4()

    req_obj = MagicMock()
    req_obj.change_request_id = req_id
    req_obj.employee_id = emp_id
    req_obj.change_type = "DOB"
    req_obj.request_status = "PENDING"
    req_obj.created_by_user_id = requester_user_id
    req_obj.proposed_values_encrypted = encrypt_field(json.dumps({"date_of_birth": "not-a-date"}))

    emp_obj = MagicMock()
    emp_obj.employee_id = emp_id
    emp_obj.user_id = requester_user_id
    emp_obj.joining_date = date(2027, 1, 1)

    def _mock_session() -> MagicMock:
        session = MagicMock()
        r1 = MagicMock()
        r1.scalar_one_or_none.return_value = req_obj
        r2 = MagicMock()
        r2.scalar_one_or_none.return_value = emp_obj
        r3 = MagicMock()
        r3.scalar_one_or_none.return_value = None
        session.execute = AsyncMock(side_effect=[r1, r2, r3, MagicMock(), MagicMock()])
        return session

    same_user = CallerIdentity(user_id=requester_user_id, company_id=COMPANY_ID, roles=("HR_ADMIN",))
    with pytest.raises(ForbiddenError, match="Segregation of duties"):
        asyncio.run(
            decide_change_request(
                _mock_session(),
                same_user,
                req_id,
                ChangeRequestDecide(decision="APPROVED"),
            )
        )

    other_hr = CallerIdentity(user_id=uuid4(), company_id=COMPANY_ID, roles=("HR_ADMIN",))
    with pytest.raises(ValidationAppError, match="malformed"):
        asyncio.run(
            decide_change_request(
                _mock_session(),
                other_hr,
                req_id,
                ChangeRequestDecide(decision="APPROVED"),
            )
        )


def test_statutory_list_route_rejects_excessive_pagination_limit() -> None:
    app = FastAPI()
    register_exception_handlers(app)
    app.include_router(employees_router, prefix="/api/v1")

    caller = CallerIdentity(user_id=uuid4(), company_id=COMPANY_ID, employee_id=uuid4(), roles=("HR_ADMIN",))
    fake_session = MagicMock()

    async def _override_db():
        yield fake_session

    app.dependency_overrides[get_caller_identity] = lambda: caller
    app.dependency_overrides[get_db] = _override_db
    client = TestClient(app)

    bad_limit = client.get(f"/api/v1/employees/{uuid4()}/statutory-ids?limit=201")
    bad_offset = client.get(f"/api/v1/employees/{uuid4()}/statutory-ids?offset=-1")
    bad_type = client.get(f"/api/v1/employees/{uuid4()}/statutory-ids?id_type=UNKNOWN")
    assert bad_limit.status_code == 422
    assert bad_offset.status_code == 422
    assert bad_type.status_code == 422


def test_unmask_corrupt_ciphertext_and_invalid_change_requests_return_app_errors() -> None:
    hr_mfa = CallerIdentity(user_id=uuid4(), company_id=COMPANY_ID, roles=("HR_ADMIN",), mfa_verified=True)
    emp_id = uuid4()
    stat_row = MagicMock()
    stat_row.statutory_id_row = uuid4()
    stat_row.value_encrypted = b"short"
    emp_obj = MagicMock()
    emp_obj.employee_id = emp_id
    emp_obj.company_id = COMPANY_ID
    emp_obj.joining_date = date(2027, 1, 1)

    session = MagicMock()
    r1, r2, r3 = MagicMock(), MagicMock(), MagicMock()
    r1.scalar_one_or_none.return_value = emp_obj
    r2.scalar_one_or_none.return_value = None
    r3.scalar_one_or_none.return_value = stat_row
    session.execute = AsyncMock(side_effect=[r1, r2, r3, MagicMock(), MagicMock()])
    session.add = MagicMock()
    session.commit = AsyncMock()

    with pytest.raises(AppError) as exc_info:
        asyncio.run(unmask_statutory_id(session, hr_mfa, emp_id, "PAN", "Tax filing"))
    assert exc_info.value.code == "DECRYPTION_FAILED"
    assert exc_info.value.status_code == 500

    blank_req = MagicMock()
    blank_req.employee_id = emp_id
    blank_req.change_type = "NAME"
    blank_req.request_status = "PENDING"
    blank_req.created_by_user_id = uuid4()
    blank_req.proposed_values_encrypted = encrypt_field(json.dumps({"first_name": "   "}))
    emp_obj.user_id = uuid4()

    req_session = MagicMock()
    rr1, rr2, rr3 = MagicMock(), MagicMock(), MagicMock()
    rr1.scalar_one_or_none.return_value = blank_req
    rr2.scalar_one_or_none.return_value = emp_obj
    rr3.scalar_one_or_none.return_value = None
    req_session.execute = AsyncMock(side_effect=[rr1, rr2, rr3])
    with pytest.raises(ValidationAppError, match="malformed"):
        asyncio.run(decide_change_request(req_session, hr_mfa, uuid4(), ChangeRequestDecide(decision="APPROVED")))


def test_create_assignment_rejects_cross_company_branch_and_create_sets_location(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    caller = CallerIdentity(user_id=uuid4(), company_id=COMPANY_ID, roles=("HR_ADMIN",), mfa_verified=True)
    emp_obj = MagicMock()
    emp_obj.employee_id = uuid4()
    session = MagicMock()
    r1, r2, r3 = MagicMock(), MagicMock(), MagicMock()
    r1.scalar_one_or_none.return_value = emp_obj
    r2.scalar_one_or_none.return_value = None
    r3.scalar_one_or_none.return_value = None
    session.execute = AsyncMock(side_effect=[r1, r2, r3, MagicMock(), MagicMock()])

    with pytest.raises(NotFoundError, match="Branch"):
        asyncio.run(
            create_assignment(
                session,
                caller,
                emp_obj.employee_id,
                AssignmentCreate(branch_id=BRANCH_B, designation_id=uuid4(), valid_from=date(2027, 2, 1)),
            )
        )

    created_id = uuid4()

    async def _fake_create(*_args: object, **_kwargs: object) -> EmployeeOut:
        return EmployeeOut(
            employee_id=created_id,
            company_id=COMPANY_ID,
            employee_number="BTP-E-010",
            user_id=None,
            first_name="Asha",
            last_name="R",
            preferred_name=None,
            gender=None,
            work_email=None,
            employment_type="PERMANENT",
            joining_date=date(2027, 2, 1),
            probation_end_date=None,
            confirmation_date=None,
            employee_status="ACTIVE",
            separation_date=None,
            sensitivity_class="CONFIDENTIAL",
            branch_id=BRANCH_A,
        )

    monkeypatch.setattr("app.api.v1.employees.emp_service.create_employee", _fake_create)
    app = FastAPI()
    register_exception_handlers(app)
    app.include_router(employees_router, prefix="/api/v1")
    fake_session = MagicMock()
    fake_session.execute = AsyncMock()
    fake_session.add = MagicMock()
    fake_session.commit = AsyncMock()

    async def _override_db():
        yield fake_session

    app.dependency_overrides[get_caller_identity] = lambda: caller
    app.dependency_overrides[get_db] = _override_db
    resp = TestClient(app).post(
        "/api/v1/employees",
        json={
            "company_id": str(COMPANY_ID),
            "employee_number": "BTP-E-010",
            "first_name": "Asha",
            "joining_date": "2027-02-01",
            "branch_id": str(BRANCH_A),
            "designation_id": str(uuid4()),
        },
    )
    assert resp.status_code == 201
    assert resp.headers["Location"] == f"/api/v1/employees/{created_id}"
