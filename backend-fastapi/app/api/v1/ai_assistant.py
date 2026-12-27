"""Module H10 — HRMS AI Assistant Routes (HR-SCR-15, HR-FSD-031)."""

from __future__ import annotations

from fastapi import APIRouter, Depends, Header, Query, Request
from sqlalchemy.ext.asyncio import AsyncSession

from app.connectors.protocols import ConnectorBundle
from app.connectors.registry import get_connectors
from app.core.auth import CallerIdentity, get_caller_identity
from app.db.session import DatabaseDisabledError, get_optional_db
from app.pdp.dependencies import _evaluate_and_enforce
from app.pdp.engine import ResourceContext
from app.schemas.ai_assistant import AiChatRequest, AiChatResponse, AiInteractionOut
from app.services import ai_assistant as ai_service
from app.services.ai_proxy_client import (
    HttpHrmsApiProxy,
    extract_forward_headers,
    get_hrms_api_proxy,
)

router = APIRouter(prefix="/ai", tags=["ai-assistant"])


@router.post("/chat", response_model=AiChatResponse)
async def ai_chat_route(
    payload: AiChatRequest,
    request: Request,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession | None = Depends(get_optional_db),
    proxy: HttpHrmsApiProxy = Depends(get_hrms_api_proxy),
    connectors: ConnectorBundle = Depends(get_connectors),
) -> AiChatResponse:
    """Evaluate prompt through central 6-step PDP (DB or zero-DB proxy), redact & log interaction."""
    if session is not None:
        return await ai_service.handle_ai_chat(session, caller, payload, connectors=connectors)
    if not proxy.is_configured():
        raise DatabaseDisabledError()
    return await ai_service.handle_ai_chat_proxy(
        proxy,
        caller,
        payload,
        forward_headers=extract_forward_headers(request),
        connectors=connectors,
    )


@router.get("/interactions", response_model=list[AiInteractionOut])
async def list_ai_interactions_route(
    request: Request,
    limit: int = Query(default=50, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession | None = Depends(get_optional_db),
    proxy: HttpHrmsApiProxy = Depends(get_hrms_api_proxy),
    x_access_purpose: str | None = Header(default=None, alias="X-Access-Purpose"),
) -> list[AiInteractionOut]:
    """Return redacted AI interaction logs scoped to caller or CTO security audit."""
    if session is not None:
        resource = ResourceContext(
            resource_type="AI_INTERACTION",
            company_id=caller.company_id,
            sensitivity_class="INTERNAL",
            owner_employee_id=caller.employee_id,
            domain="technology",
        )
        await _evaluate_and_enforce(
            actions=("self.view", "security.audit.view", "policy.test.run"),
            caller=caller,
            session=session,
            resource=resource,
            purpose=x_access_purpose,
        )
        return await ai_service.list_ai_interactions(  # type: ignore[return-value]
            session, caller, limit=limit, offset=offset
        )
    if not proxy.is_configured():
        raise DatabaseDisabledError()
    return await proxy.list_interactions(  # type: ignore[return-value]
        limit=limit, offset=offset, forward_headers=extract_forward_headers(request)
    )
