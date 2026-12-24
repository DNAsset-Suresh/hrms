"""Onboarding checklists, joiner activation & probation routes (HR-SCR-07..08)."""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity, get_caller_identity
from app.db.session import get_db
from app.pdp.dependencies import require_any_pdp, require_pdp
from app.pdp.engine import PdpDecisionResult
from app.schemas.talent import (
    AccessProvisioningOut,
    ChecklistItemCompleteRequest,
    ChecklistItemOut,
    ChecklistTemplateCreate,
    JoinerActivateRequest,
    ProbationAlertOut,
    ProbationDecisionRequest,
)
from app.services import onboarding as onboarding_service

router = APIRouter(prefix="/onboarding", tags=["onboarding"])


@router.post("/templates", status_code=status.HTTP_201_CREATED)
async def create_checklist_template_route(
    payload: ChecklistTemplateCreate,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(("onboarding.manage", "org.configure"), resource_type="CHECKLIST_TEMPLATE", domain="config")
    ),
) -> dict[str, str]:
    tpl = await onboarding_service.create_checklist_template(session, caller, payload)
    return {"template_id": str(tpl.template_id), "checklist_type": tpl.checklist_type}


@router.post("/checklist-items/{item_id}/complete", response_model=ChecklistItemOut)
async def complete_checklist_item_route(
    item_id: UUID,
    payload: ChecklistItemCompleteRequest,
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(("onboarding.manage", "self.update"), resource_type="CHECKLIST_ITEM", self_scoped=True)
    ),
) -> ChecklistItemOut:
    return await onboarding_service.complete_checklist_item(session, item_id, payload)  # type: ignore[return-value]


@router.post("/joiners/{employee_id}/activate", response_model=AccessProvisioningOut)
async def activate_joiner_route(
    employee_id: UUID,
    payload: JoinerActivateRequest,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(("onboarding.manage", "employee.lifecycle.manage"), resource_type="ACCESS_PROVISIONING")
    ),
) -> AccessProvisioningOut:
    return await onboarding_service.activate_joiner(session, caller, employee_id, payload)  # type: ignore[return-value]


@router.get("/probation/alerts", response_model=list[ProbationAlertOut])
async def list_probation_alerts_route(
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(("onboarding.manage", "employee.lifecycle.manage"), resource_type="PROBATION_ALERT")
    ),
) -> list[ProbationAlertOut]:
    return await onboarding_service.list_probation_alerts(session, caller.company_id)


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
