"""Module H7 — Payroll, Statutory Rules, Payslips & BTP FMS Boundary Routes (HR-SCR-11..12)."""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, Query, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity, get_caller_identity
from app.db.session import get_db
from app.pdp.dependencies import require_any_pdp, require_pdp
from app.pdp.engine import PdpDecisionResult
from app.schemas.payroll import (
    EmployeeSalaryAssignRequest,
    EmployeeSalaryOut,
    FmsBoundaryEmployeeProjectionOut,
    FmsEventIngestRequest,
    PayrollExportCreate,
    PayrollExportOut,
    PayrollPeriodCreate,
    PayrollPeriodOut,
    PayrollResultFmsLineOut,
    PayrollRunExecuteRequest,
    PayrollRunOut,
    PayrollSubmitRequest,
    PayslipOut,
    SalaryComponentCreate,
    SalaryComponentOut,
    SalaryStructureCreate,
    SalaryStructureOut,
    StatutoryRuleCreate,
    StatutoryRuleOut,
)
from app.services import payroll as payroll_service

router = APIRouter(prefix="/payroll", tags=["payroll"])


@router.post("/components", response_model=SalaryComponentOut, status_code=status.HTTP_201_CREATED)
async def create_salary_component_route(
    payload: SalaryComponentCreate,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("payroll.configure", resource_type="SALARY_COMPONENT", sensitivity_class="RESTRICTED_PAYROLL")
    ),
) -> SalaryComponentOut:
    return await payroll_service.create_salary_component(session, caller, payload)  # type: ignore[return-value]


@router.post("/structures", response_model=SalaryStructureOut, status_code=status.HTTP_201_CREATED)
async def create_salary_structure_route(
    payload: SalaryStructureCreate,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("payroll.configure", resource_type="SALARY_STRUCTURE", sensitivity_class="RESTRICTED_PAYROLL")
    ),
) -> SalaryStructureOut:
    return await payroll_service.create_salary_structure(session, caller, payload)  # type: ignore[return-value]


@router.post("/salaries", response_model=EmployeeSalaryOut, status_code=status.HTTP_201_CREATED)
async def assign_employee_salary_route(
    payload: EmployeeSalaryAssignRequest,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("payroll.configure", resource_type="EMPLOYEE_SALARY", sensitivity_class="RESTRICTED_PAYROLL")
    ),
) -> EmployeeSalaryOut:
    return await payroll_service.assign_employee_salary(session, caller, payload)  # type: ignore[return-value]


@router.post("/statutory-rules", response_model=StatutoryRuleOut, status_code=status.HTTP_201_CREATED)
async def create_statutory_rule_route(
    payload: StatutoryRuleCreate,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("payroll.configure", resource_type="STATUTORY_RULE", sensitivity_class="RESTRICTED_PAYROLL")
    ),
) -> StatutoryRuleOut:
    return await payroll_service.create_statutory_rule(session, caller, payload)  # type: ignore[return-value]


@router.post("/periods", response_model=PayrollPeriodOut, status_code=status.HTTP_201_CREATED)
async def create_payroll_period_route(
    payload: PayrollPeriodCreate,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("payroll.configure", resource_type="PAYROLL_PERIOD", sensitivity_class="RESTRICTED_PAYROLL")
    ),
) -> PayrollPeriodOut:
    return await payroll_service.create_payroll_period(session, caller, payload)  # type: ignore[return-value]


@router.post("/runs/execute", response_model=PayrollRunOut, status_code=status.HTTP_201_CREATED)
async def execute_payroll_run_route(
    payload: PayrollRunExecuteRequest,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("payroll.prepare", resource_type="PAYROLL_RUN", sensitivity_class="RESTRICTED_PAYROLL")
    ),
) -> PayrollRunOut:
    return await payroll_service.execute_payroll_run(session, caller, payload)


@router.post("/runs/{payroll_run_id}/submit", response_model=PayrollRunOut)
async def submit_payroll_run_route(
    payroll_run_id: UUID,
    payload: PayrollSubmitRequest,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("payroll.prepare", resource_type="PAYROLL_RUN", sensitivity_class="RESTRICTED_PAYROLL")
    ),
) -> PayrollRunOut:
    return await payroll_service.submit_payroll_run(session, caller, payroll_run_id, payload)


@router.post("/runs/{payroll_run_id}/finalise", response_model=PayrollRunOut)
async def finalise_payroll_run_route(
    payroll_run_id: UUID,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("payroll.finalize", resource_type="PAYROLL_RUN", sensitivity_class="RESTRICTED_PAYROLL")
    ),
) -> PayrollRunOut:
    return await payroll_service.finalise_payroll_run(session, caller, payroll_run_id)


@router.get("/runs/{payroll_run_id}/results", response_model=list[PayrollResultFmsLineOut])
async def get_run_results_for_fms_route(
    payroll_run_id: UUID,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("payroll.view", resource_type="PAYROLL_RESULT", sensitivity_class="RESTRICTED_PAYROLL")
    ),
) -> list[PayrollResultFmsLineOut]:
    return await payroll_service.get_run_results_for_fms(session, caller, payroll_run_id)


@router.post("/runs/{payroll_run_id}/exports", response_model=PayrollExportOut, status_code=status.HTTP_201_CREATED)
async def create_payroll_export_route(
    payroll_run_id: UUID,
    payload: PayrollExportCreate,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("payroll.view", resource_type="PAYROLL_EXPORT", sensitivity_class="RESTRICTED_PAYROLL")
    ),
) -> PayrollExportOut:
    return await payroll_service.create_payroll_export(session, caller, payroll_run_id, payload)  # type: ignore[return-value]


@router.get("/payslips/me", response_model=list[PayslipOut])
async def list_my_payslips_route(
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("payslip.self", "self.view"),
            resource_type="PAYSLIP",
            sensitivity_class="RESTRICTED_PAYROLL",
            self_scoped=True,
        )
    ),
) -> list[PayslipOut]:
    return await payroll_service.list_my_payslips(session, caller)  # type: ignore[return-value]


@router.post("/fms-events")
async def ingest_fms_event_route(
    payload: FmsEventIngestRequest,
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("payroll.configure", "expense.verify"),
            resource_type="FMS_EVENT",
            sensitivity_class="INTERNAL",
        )
    ),
) -> dict[str, str]:
    return await payroll_service.ingest_fms_event(session, payload)


@router.get("/fms-projections", response_model=list[FmsBoundaryEmployeeProjectionOut])
async def get_fms_boundary_projections_route(
    branch_id: UUID | None = Query(default=None),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("branch.accounts.view", "payroll.view"),
            resource_type="FMS_PROJECTION",
            sensitivity_class="INTERNAL",
        )
    ),
) -> list[FmsBoundaryEmployeeProjectionOut]:
    return await payroll_service.get_fms_boundary_projections(session, caller, branch_id=branch_id)
