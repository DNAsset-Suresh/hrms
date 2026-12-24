"""Tests for Module H9 — KPIs, SOP Publications, 100%-Weight Goals & Dual-Reporting Reviews."""

from decimal import Decimal
from uuid import uuid4

import pytest

from app.core.auth import CallerIdentity
from app.core.errors import ValidationAppError
from app.pdp.engine import ResourceContext, evaluate_policy
from app.schemas.performance import GoalItemInput
from app.services.performance import build_review_participants, validate_goal_weights

COMPANY_ID = uuid4()
DEPT_OPS = uuid4()


def test_goal_weights_must_sum_to_100() -> None:
    valid_goals = [
        GoalItemInput(goal_text="Site verification SLA", weight_pct=Decimal("60.00")),
        GoalItemInput(goal_text="Compliance accuracy", weight_pct=Decimal("40.00")),
    ]
    validate_goal_weights(valid_goals)

    invalid_goals = [
        GoalItemInput(goal_text="Site verification SLA", weight_pct=Decimal("60.00")),
        GoalItemInput(goal_text="Compliance accuracy", weight_pct=Decimal("30.00")),
    ]
    with pytest.raises(ValidationAppError, match="100.00%"):
        validate_goal_weights(invalid_goals)


def test_dual_reporting_review_includes_solid_and_dotted_managers() -> None:
    emp_id = uuid4()
    solid_mgr = uuid4()
    dotted_coo = uuid4()
    hr_id = uuid4()

    participants = build_review_participants(
        employee_id=emp_id,
        solid_manager_id=solid_mgr,
        dotted_manager_ids=[dotted_coo],
        hr_reviewer_id=hr_id,
    )

    assert participants == [
        ("SELF", emp_id),
        ("SOLID_MANAGER", solid_mgr),
        ("DOTTED_MANAGER", dotted_coo),
        ("HR", hr_id),
    ]


def test_coo_and_scoped_department_head_pdp_for_kpis_and_sops() -> None:
    coo = CallerIdentity(user_id=uuid4(), company_id=COMPANY_ID, roles=("COO",))
    dept_head = CallerIdentity(
        user_id=uuid4(),
        company_id=COMPANY_ID,
        roles=("DEPARTMENT_HEAD",),
        department_subtree_ids=(DEPT_OPS,),
    )
    afo = CallerIdentity(
        user_id=uuid4(),
        company_id=COMPANY_ID,
        roles=("ASSOCIATE_FINANCE_OFFICER",),
        employee_id=uuid4(),
        assigned_branch_ids=(uuid4(),),
    )

    kpi_res = ResourceContext(
        resource_type="KPI",
        company_id=COMPANY_ID,
        sensitivity_class="INTERNAL",
        department_id=DEPT_OPS,
        domain="governance",
    )
    assert evaluate_policy(coo, kpi_res, "operational.kpi.manage", channel="API").decision == "ALLOW"
    assert evaluate_policy(dept_head, kpi_res, "sop.publish", channel="API").decision == "ALLOW"
    assert evaluate_policy(afo, kpi_res, "sop.publish", channel="API").decision == "DENY"

    # Dual-reporting AFO can submit own SELF review via review.self
    self_review_res = ResourceContext(
        resource_type="PERFORMANCE_REVIEW",
        company_id=COMPANY_ID,
        sensitivity_class="INTERNAL",
        owner_employee_id=afo.employee_id,
    )
    assert evaluate_policy(afo, self_review_res, "review.self", channel="API").decision == "ALLOW"
