"""Onboarding checklists, joiner activation & probation routes (HR-SCR-07..08)."""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.connectors.protocols import ConnectorBundle
from app.connectors.registry import get_connectors
from app.core.auth import CallerIdentity, get_caller_identity
from app.db.session import get_db
from app.pdp.dependencies import require_any_pdp
from app.pdp.engine import PdpDecisionResult
from app.schemas.talent import (
    AccessProvisioningOut,
    ChecklistItemCompleteRequest,
    ChecklistItemOut,
    ChecklistOut,
    ChecklistTemplateCreate,
    ChecklistTemplateOut,
    ChecklistType,
    JoinerActivateRequest,
    ProbationAlertOut,
    ProbationDecisionRequest,
)
from app.services import talent as onboarding_service

router = APIRouter(prefix="/onboarding", tags=["onboarding"])


@router.post("/templates", status_code=status.HTTP_201_CREATED)
async def create_checklist_template_route(
    payload: ChecklistTemplateCreate,
    response: Response,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(("onboarding.manage", "org.configure"), resource_type="CHECKLIST_TEMPLATE", domain="config")
    ),
) -> dict[str, str]:
    tpl = await onboarding_service.create_checklist_template(session, caller, payload)
    response.headers["Location"] = f"/api/v1/onboarding/templates/{tpl.template_id}"
    return {"template_id": str(tpl.template_id), "checklist_type": tpl.checklist_type}


@router.get("/templates", response_model=list[ChecklistTemplateOut])
async def list_checklist_templates_route(
    checklist_type: ChecklistType | None = None,
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(("onboarding.manage", "org.configure"), resource_type="CHECKLIST_TEMPLATE", domain="config")
    ),
) -> list[ChecklistTemplateOut]:
    return await onboarding_service.list_checklist_templates(  # type: ignore[return-value]
        session, caller, checklist_type=checklist_type, limit=limit, offset=offset
    )


@router.get("/checklists", response_model=list[ChecklistOut])
async def list_onboarding_checklists_route(
    employee_id: UUID | None = None,
    checklist_type: ChecklistType | None = None,
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(("onboarding.manage", "employee.lifecycle.manage", "self.view"), resource_type="CHECKLIST", self_scoped=True)
    ),
) -> list[ChecklistOut]:
    return await onboarding_service.list_onboarding_checklists(
        session, caller, employee_id=employee_id, checklist_type=checklist_type, limit=limit, offset=offset
    )


@router.post("/checklist-items/{item_id}/complete", response_model=ChecklistItemOut)
async def complete_checklist_item_route(
    item_id: UUID,
    payload: ChecklistItemCompleteRequest,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(("onboarding.manage", "self.update"), resource_type="CHECKLIST_ITEM", self_scoped=True)
    ),
) -> ChecklistItemOut:
    return await onboarding_service.complete_checklist_item(session, caller, item_id, payload)  # type: ignore[return-value]


@router.post("/joiners/{employee_id}/activate", response_model=AccessProvisioningOut)
async def activate_joiner_route(
    employee_id: UUID,
    payload: JoinerActivateRequest,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    connectors: ConnectorBundle = Depends(get_connectors),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(("onboarding.manage", "employee.lifecycle.manage"), resource_type="ACCESS_PROVISIONING")
    ),
) -> AccessProvisioningOut:
    return await onboarding_service.activate_joiner(  # type: ignore[return-value]
        session, caller, employee_id, payload, connectors=connectors
    )


@router.get("/probation/alerts", response_model=list[ProbationAlertOut])
async def list_probation_alerts_route(
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(("onboarding.manage", "employee.lifecycle.manage"), resource_type="PROBATION_ALERT")
    ),
) -> list[ProbationAlertOut]:
    return await onboarding_service.list_probation_alerts(
        session, caller.company_id, limit=limit, offset=offset
    )


@router.post("/probation/{employee_id}/decide")
async def decide_probation_route(
    employee_id: UUID,
    payload: ProbationDecisionRequest,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(("onboarding.manage", "employee.lifecycle.manage"), resource_type="PROBATION_DECISION")
    ),
) -> dict[str, str]:
    ev = await onboarding_service.decide_probation(session, caller, employee_id, payload)
    return {
        "lifecycle_event_id": str(ev.lifecycle_event_id),
        "event_type": ev.event_type,
        "event_status": ev.event_status,
    }
