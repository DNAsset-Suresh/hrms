"""Tests for Module H12 (R2 Extension) — Franchise Agreements & Territories."""

from uuid import uuid4

import pytest

from app.core.auth import CallerIdentity
from app.core.errors import ConflictError, ValidationAppError
from app.pdp.engine import ResourceContext, evaluate_policy
from app.schemas.districts import FranchiseStatusUpdateRequest
from app.services.organisation import assert_agreement_activatable, check_exclusive_territory_conflict

COMPANY_ID = uuid4()


def test_agreement_activation_blocks_missing_document_and_allows_signed_xref() -> None:
    with pytest.raises(ValidationAppError, match="agreement_document_id"):
        assert_agreement_activatable(agreement_document_id=None, target_status="ACTIVE")

    assert_agreement_activatable(agreement_document_id=uuid4(), target_status="ACTIVE")


def test_exclusive_territory_conflict_blocks_active_and_allows_non_exclusive() -> None:
    with pytest.raises(ConflictError, match="exclusive franchise territory"):
        check_exclusive_territory_conflict(
            district_code="TN-COI",
            is_exclusive=True,
            has_active_exclusive=True,
        )

    # Non-exclusive or previously ENDED district (has_active_exclusive=False) succeeds
    check_exclusive_territory_conflict(
        district_code="TN-COI",
        is_exclusive=False,
        has_active_exclusive=True,
    )
    check_exclusive_territory_conflict(
        district_code="TN-COI",
        is_exclusive=True,
        has_active_exclusive=False,
    )


def test_coo_and_hr_admin_permitted_for_franchise_management_pdp() -> None:
    req = FranchiseStatusUpdateRequest(status="SUSPENDED")
    assert req.status == "SUSPENDED"

    res = ResourceContext(
        resource_type="FRANCHISE",
        company_id=COMPANY_ID,
        sensitivity_class="INTERNAL",
        domain="config",
    )
    coo = CallerIdentity(user_id=uuid4(), company_id=COMPANY_ID, roles=("COO",))
    hr = CallerIdentity(user_id=uuid4(), company_id=COMPANY_ID, roles=("HR_ADMIN",))
    bm = CallerIdentity(
        user_id=uuid4(),
        company_id=COMPANY_ID,
        roles=("BRANCH_MANAGER",),
        assigned_branch_ids=(uuid4(),),
    )

    assert evaluate_policy(coo, res, "operational.kpi.manage", channel="API").decision == "ALLOW"
    assert evaluate_policy(hr, res, "employee.lifecycle.manage", channel="API").decision == "ALLOW"
    assert evaluate_policy(bm, res, "operational.kpi.manage", channel="API").decision == "DENY"
