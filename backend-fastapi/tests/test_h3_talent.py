"""Tests for Module H3 (Talent, Onboarding, Joiner Activation & Probation)."""

import asyncio
from datetime import date
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import ValidationError as PydanticValidationError

from app.api.v1.onboarding import router as onboarding_router
from app.api.v1.talent import router as talent_router
from app.core.auth import CallerIdentity, get_caller_identity
from app.core.errors import (
    ConflictError,
    ForbiddenError,
    NotFoundError,
    ValidationAppError,
    register_exception_handlers,
)
from app.db.session import get_db
from app.schemas.talent import (
    ApprovalDecideRequest,
    ChecklistItemCompleteRequest,
    InterviewCreate,
    JoinerActivateRequest,
    OfferAcceptRequest,
    OfferCreate,
    ProbationDecisionRequest,
    RequisitionCreate,
)
from app.services.talent import (
    accept_offer,
    activate_joiner,
    assert_checklist_evidence_satisfied,
    build_requisition_approval_steps,
    classify_probation_reminder_window,
    complete_checklist_item,
    create_offer,
    create_requisition,
    decide_probation,
    decide_requisition_step,
    serialize_offer_for_caller,
)

COMPANY_ID = uuid4()
BRANCH_A = uuid4()


def test_requisition_approval_chain_requires_finance_for_new_positions() -> None:
    assert build_requisition_approval_steps("REPLACEMENT") == [
        (1, "DEPARTMENT_HEAD"),
        (2, "HR_ADMIN"),
    ]
    assert build_requisition_approval_steps("NEW") == [
        (1, "DEPARTMENT_HEAD"),
        (2, "HR_ADMIN"),
        (3, "FINANCIAL_ADMIN"),
    ]


def test_requisition_headcount_and_rejection_validation() -> None:
    with pytest.raises(PydanticValidationError):
        RequisitionCreate(
            requisition_reference="BTP-REQ-001",
            proposed_designation_id=uuid4(),
            branch_id=BRANCH_A,
            headcount=51,
            reason="NEW",
            hiring_manager_employee_id=uuid4(),
        )

    with pytest.raises(PydanticValidationError, match="reason is required"):
        ApprovalDecideRequest(decision="REJECTED", reason="  ")


def test_offer_ctc_masked_for_hr_admin_and_visible_to_financial_admin_with_mfa() -> None:
    offer = SimpleNamespace(
        offer_id=uuid4(),
        application_id=uuid4(),
        designation_id=uuid4(),
        grade_id=None,
        annual_ctc=Decimal("1200000.00"),
        currency_code="INR",
        proposed_joining_date=date(2027, 2, 1),
        offer_document_id=None,
        offer_status="SENT",
    )
    hr_admin = CallerIdentity(user_id=uuid4(), company_id=COMPANY_ID, roles=("HR_ADMIN",), mfa_verified=True)
    fin_admin = CallerIdentity(user_id=uuid4(), company_id=COMPANY_ID, roles=("FINANCIAL_ADMIN",), mfa_verified=True)

    hr_view = serialize_offer_for_caller(offer, hr_admin)  # type: ignore[arg-type]
    fin_view = serialize_offer_for_caller(offer, fin_admin)  # type: ignore[arg-type]

    assert hr_view.annual_ctc is None
    assert fin_view.annual_ctc == Decimal("1200000.00")


def test_checklist_evidence_gate_and_probation_windows() -> None:
    assert_checklist_evidence_satisfied(
        requires_evidence=True,
        target_status="DONE",
        evidence_document_id=uuid4(),
    )
    with pytest.raises(ValidationAppError, match="evidence_document_id"):
        assert_checklist_evidence_satisfied(
            requires_evidence=True,
            target_status="DONE",
            evidence_document_id=None,
        )

    today = date(2027, 1, 15)
    assert classify_probation_reminder_window(date(2027, 3, 1), today=today) is None
    assert classify_probation_reminder_window(date(2027, 2, 10), today=today) == "T_30"
    assert classify_probation_reminder_window(date(2027, 1, 20), today=today) == "T_7"
    assert classify_probation_reminder_window(date(2027, 1, 10), today=today) == "OVERDUE_ESCALATE"


def test_probation_extension_requires_new_date_and_interview_rating_bounds() -> None:
    with pytest.raises(PydanticValidationError, match="new_probation_end_date"):
        ProbationDecisionRequest(
            action="PROBATION_EXTENSION",
            effective_date=date(2027, 1, 15),
            reason="Extend 3 months",
        )

    with pytest.raises(PydanticValidationError):
        InterviewCreate(
            application_id=uuid4(),
            round_no=1,
            scheduled_at="2027-01-15T10:00:00Z",  # type: ignore[arg-type]
            panel_user_ids=[uuid4()],
            rating=6,
        )


def test_talent_and_onboarding_enforce_company_isolation_and_checklist_ownership() -> None:
    caller = CallerIdentity(
        user_id=uuid4(),
        company_id=COMPANY_ID,
        employee_id=uuid4(),
        roles=("HR_ADMIN", "RECRUITER"),
    )
    session = MagicMock()
    missing_res = MagicMock()
    missing_res.scalar_one_or_none.return_value = None
    session.execute = AsyncMock(return_value=missing_res)

    with pytest.raises(NotFoundError, match="Branch"):
        asyncio.run(
            create_requisition(
                session,
                caller,
                RequisitionCreate(
                    requisition_reference="BTP-REQ-999",
                    proposed_designation_id=uuid4(),
                    branch_id=BRANCH_A,
                    reason="NEW",
                    hiring_manager_employee_id=uuid4(),
                ),
            )
        )

    with pytest.raises(NotFoundError, match="Offer"):
        asyncio.run(
            accept_offer(
                session,
                caller,
                uuid4(),
                OfferAcceptRequest(employee_number="BTP-E-200"),
            )
        )

    with pytest.raises(NotFoundError, match="Employee"):
        asyncio.run(
            activate_joiner(
                session,
                caller,
                uuid4(),
                JoinerActivateRequest(user_id=uuid4(), shared_roles_to_request=["EMPLOYEE"]),
            )
        )

    non_hr = CallerIdentity(
        user_id=uuid4(),
        company_id=COMPANY_ID,
        employee_id=uuid4(),
        roles=("EMPLOYEE",),
    )
    other_checklist = MagicMock(employee_id=uuid4(), template_id=uuid4())
    row_res = MagicMock()
    row_res.one_or_none.return_value = (MagicMock(), other_checklist)
    cl_session = MagicMock()
    cl_session.execute = AsyncMock(return_value=row_res)

    with pytest.raises(ForbiddenError, match="own onboarding checklist"):
        asyncio.run(
            complete_checklist_item(
                cl_session,
                non_hr,
                uuid4(),
                ChecklistItemCompleteRequest(item_status="DONE"),
            )
        )


def test_requisition_approval_enforces_sod_and_sequential_order() -> None:
    creator_id = uuid4()
    req_obj = MagicMock(
        requisition_id=uuid4(),
        requisition_status="PENDING_APPROVAL",
        created_by_user_id=creator_id,
        hiring_manager_employee_id=uuid4(),
    )
    creator = CallerIdentity(user_id=creator_id, company_id=COMPANY_ID, roles=("DEPARTMENT_HEAD",))
    r1, r2 = MagicMock(), MagicMock()
    r1.scalar_one_or_none.return_value = req_obj
    r2.scalar_one_or_none.return_value = uuid4()
    sod_session = MagicMock()
    sod_session.execute = AsyncMock(side_effect=[r1, r2])

    with pytest.raises(ForbiddenError, match="Segregation of duties"):
        asyncio.run(
            decide_requisition_step(
                sod_session,
                creator,
                req_obj.requisition_id,
                1,
                ApprovalDecideRequest(decision="APPROVED"),
            )
        )

    other_hr = CallerIdentity(user_id=uuid4(), company_id=COMPANY_ID, roles=("HR_ADMIN",))
    step2 = MagicMock(approver_role_code="HR_ADMIN", decision="PENDING")
    s1, s2, s3, s4 = MagicMock(), MagicMock(), MagicMock(), MagicMock()
    s1.scalar_one_or_none.return_value = req_obj
    s2.scalar_one_or_none.return_value = uuid4()
    s3.scalar_one_or_none.return_value = step2
    s4.scalar_one_or_none.return_value = uuid4()
    seq_session = MagicMock()
    seq_session.execute = AsyncMock(side_effect=[s1, s2, s3, s4])

    with pytest.raises(ConflictError, match="Previous approval steps"):
        asyncio.run(
            decide_requisition_step(
                seq_session,
                other_hr,
                req_obj.requisition_id,
                2,
                ApprovalDecideRequest(decision="APPROVED"),
            )
        )


def test_talent_and_onboarding_routes_reject_invalid_pagination_and_step_no() -> None:
    app = FastAPI()
    register_exception_handlers(app)
    app.include_router(talent_router, prefix="/api/v1")
    app.include_router(onboarding_router, prefix="/api/v1")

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
    bad_req_limit = client.get("/api/v1/talent/requisitions?limit=201")
    bad_alert_offset = client.get("/api/v1/onboarding/probation/alerts?offset=-1")
    bad_step_no = client.post(
        f"/api/v1/talent/requisitions/{uuid4()}/approvals/0",
        json={"decision": "APPROVED"},
    )
    assert bad_req_limit.status_code == 422
    assert bad_alert_offset.status_code == 422
    assert bad_step_no.status_code == 422


def test_offer_designation_fk_and_probation_state_validation() -> None:
    caller = CallerIdentity(user_id=uuid4(), company_id=COMPANY_ID, roles=("HR_ADMIN",))
    app_obj = MagicMock(application_id=uuid4(), application_stage="INTERVIEW")
    r_app, r_desig = MagicMock(), MagicMock()
    r_app.scalar_one_or_none.return_value = app_obj
    r_desig.scalar_one_or_none.return_value = None
    session = MagicMock()
    session.execute = AsyncMock(side_effect=[r_app, r_desig])

    with pytest.raises(NotFoundError, match="Designation"):
        asyncio.run(
            create_offer(
                session,
                caller,
                OfferCreate(
                    application_id=app_obj.application_id,
                    designation_id=uuid4(),
                    annual_ctc=Decimal(900000),
                    proposed_joining_date=date(2027, 3, 1),
                ),
            )
        )

    confirmed_emp = MagicMock(
        employee_id=uuid4(),
        employee_status="ACTIVE",
        confirmation_date=date(2027, 1, 1),
        probation_end_date=date(2027, 6, 1),
    )
    e1, e2 = MagicMock(), MagicMock()
    e1.scalar_one_or_none.return_value = confirmed_emp
    e2.scalar_one_or_none.return_value = None
    p_session = MagicMock()
    p_session.execute = AsyncMock(side_effect=[e1, e2])

    with pytest.raises(ConflictError, match="already confirmed"):
        asyncio.run(
            decide_probation(
                p_session,
                caller,
                confirmed_emp.employee_id,
                ProbationDecisionRequest(
                    action="CONFIRMATION",
                    effective_date=date(2027, 2, 1),
                    reason="Already done",
                ),
            )
        )

    active_emp = MagicMock(
        employee_id=uuid4(),
        employee_status="ACTIVE",
        confirmation_date=None,
        probation_end_date=date(2027, 3, 1),
    )
    e3, e4 = MagicMock(), MagicMock()
    e3.scalar_one_or_none.return_value = active_emp
    e4.scalar_one_or_none.return_value = None
    ext_session = MagicMock()
    ext_session.execute = AsyncMock(side_effect=[e3, e4])

    with pytest.raises(ValidationAppError, match="effective_date"):
        asyncio.run(
            decide_probation(
                ext_session,
                caller,
                active_emp.employee_id,
                ProbationDecisionRequest(
                    action="PROBATION_EXTENSION",
                    effective_date=date(2027, 4, 1),
                    new_probation_end_date=date(2027, 3, 15),
                    reason="Invalid backdated extension",
                ),
            )
        )
