"""Tests for Module H9 — KPIs, SOP Publications, 100%-Weight Goals & Dual-Reporting Reviews."""

import asyncio
from datetime import date
from decimal import Decimal
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import ValidationError as PydanticValidationError

from app.api.v1.governance import router as governance_router
from app.api.v1.performance import router as performance_router
from app.core.auth import CallerIdentity, get_caller_identity
from app.core.errors import (
    ConflictError,
    ForbiddenError,
    NotFoundError,
    ValidationAppError,
    register_exception_handlers,
)
from app.db.session import get_db
from app.pdp.engine import ResourceContext, evaluate_policy
from app.schemas.governance import RecertificationDecisionRequest
from app.schemas.performance import (
    GoalItemInput,
    KpiCreate,
    ReviewCycleInitRequest,
    ReviewSubmitRequest,
    SopAudience,
    SopPublicationCreate,
)
from app.services.governance import decide_recertification
from app.services.performance import (
    acknowledge_sop,
    build_review_participants,
    initiate_review_cycle,
    publish_sop,
    submit_review,
    validate_goal_weights,
)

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


def test_review_cycle_rejects_duplicate_and_finalized_shared_review_and_recert_sod() -> None:
    hr = CallerIdentity(user_id=uuid4(), company_id=COMPANY_ID, employee_id=uuid4(), roles=("HR_ADMIN",))
    emp_id = uuid4()
    emp_res, assign_res, dup_res = MagicMock(), MagicMock(), MagicMock()
    emp_res.scalar_one_or_none.return_value = MagicMock(employee_id=emp_id)
    assign_res.scalar_one_or_none.return_value = None
    dup_res.scalar_one_or_none.return_value = uuid4()
    init_session = MagicMock()
    init_session.execute = AsyncMock(side_effect=[emp_res, assign_res, dup_res])

    with pytest.raises(ConflictError, match="already initiated"):
        asyncio.run(
            initiate_review_cycle(
                init_session,
                hr,
                ReviewCycleInitRequest(employee_id=emp_id, review_cycle_code="FY27-Q1"),
            )
        )

    shared_review = MagicMock(review_status="SHARED", reviewer_employee_id=hr.employee_id)
    sr_res = MagicMock()
    sr_res.scalar_one_or_none.return_value = shared_review
    sub_session = MagicMock()
    sub_session.execute = AsyncMock(return_value=sr_res)

    with pytest.raises(ConflictError, match="Shared performance reviews"):
        asyncio.run(
            submit_review(
                sub_session,
                hr,
                uuid4(),
                ReviewSubmitRequest(rating=4, review_status="CALIBRATED"),
            )
        )

    self_emp_id = uuid4()
    recert_caller = CallerIdentity(
        user_id=uuid4(), company_id=COMPANY_ID, employee_id=self_emp_id, roles=("HR_ADMIN",)
    )
    recert_row = MagicMock(decision="PENDING", subject_employee_id=self_emp_id)
    r_rec, r_user = MagicMock(), MagicMock()
    r_rec.scalar_one_or_none.return_value = recert_row
    r_user.scalar_one_or_none.return_value = recert_caller.user_id
    g_session = MagicMock()
    g_session.execute = AsyncMock(side_effect=[r_rec, r_user])

    with pytest.raises(ForbiddenError, match="Segregation of duties"):
        asyncio.run(
            decide_recertification(
                g_session,
                recert_caller,
                uuid4(),
                RecertificationDecisionRequest(decision="KEEP"),
            )
        )


def test_performance_list_routes_enforce_pagination_bounds() -> None:
    app = FastAPI()
    register_exception_handlers(app)
    app.include_router(performance_router, prefix="/api/v1")
    app.include_router(governance_router, prefix="/api/v1")

    caller = CallerIdentity(user_id=uuid4(), company_id=COMPANY_ID, employee_id=uuid4(), roles=("HR_ADMIN", "COO"))
    fake_session = MagicMock()
    fake_session.execute = AsyncMock()
    fake_session.add = MagicMock()
    fake_session.commit = AsyncMock()

    async def _override_db():
        yield fake_session

    app.dependency_overrides[get_caller_identity] = lambda: caller
    app.dependency_overrides[get_db] = _override_db
    client = TestClient(app)

    assert client.get("/api/v1/performance/kpis?limit=201").status_code == 422
    assert client.get("/api/v1/performance/sops/pending?offset=-1").status_code == 422
    assert client.get("/api/v1/performance/reviews?limit=0").status_code == 422
    assert client.get("/api/v1/governance/roles").status_code == 200


def test_kpi_recert_and_sop_company_and_validation_guards() -> None:
    with pytest.raises(PydanticValidationError, match="valid_until"):
        KpiCreate(
            kpi_code="SLA",
            kpi_name="SLA Adherence",
            unit="PERCENT",
            target_value=Decimal("95.0000"),
            valid_from=date(2027, 6, 1),
            valid_until=date(2027, 1, 1),
        )

    with pytest.raises(PydanticValidationError, match="revoking access"):
        RecertificationDecisionRequest(decision="REVOKE", reason="  ")

    coo = CallerIdentity(user_id=uuid4(), company_id=COMPANY_ID, roles=("COO",))
    no_emp_res = MagicMock()
    no_emp_res.scalar_one_or_none.return_value = None
    session = MagicMock()
    session.execute = AsyncMock(return_value=no_emp_res)

    with pytest.raises(NotFoundError, match="Branch"):
        asyncio.run(
            publish_sop(
                session,
                coo,
                SopPublicationCreate(
                    document_id=uuid4(),
                    title="Safety SOP",
                    audience=SopAudience(branch_ids=[uuid4()]),
                ),
            )
        )

    with pytest.raises(ForbiddenError, match="Employee profile required"):
        asyncio.run(acknowledge_sop(session, coo, uuid4()))
