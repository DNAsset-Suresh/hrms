"""Tests for Module H3 (Talent, Onboarding, Joiner Activation & Probation)."""

from datetime import date
from decimal import Decimal
from types import SimpleNamespace
from uuid import uuid4

import pytest
from pydantic import ValidationError as PydanticValidationError

from app.core.auth import CallerIdentity
from app.core.errors import ValidationAppError
from app.schemas.talent import (
    ApprovalDecideRequest,
    InterviewCreate,
    ProbationDecisionRequest,
    RequisitionCreate,
)
from app.services.onboarding import (
    assert_checklist_evidence_satisfied,
    classify_probation_reminder_window,
)
from app.services.talent import build_requisition_approval_steps, serialize_offer_for_caller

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
