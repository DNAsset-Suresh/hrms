"""Module H10 — HRMS AI Assistant Routes (HR-SCR-15, HR-FSD-031)."""

from __future__ import annotations

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity, get_caller_identity
from app.db.session import get_db
from app.pdp.dependencies import require_any_pdp
from app.pdp.engine import PdpDecisionResult
from app.schemas.ai_assistant import AiChatRequest, AiChatResponse, AiInteractionOut
from app.services import ai_assistant as ai_service

router = APIRouter(prefix="/ai", tags=["ai-assistant"])


@router.post("/chat", response_model=AiChatResponse)
async def ai_chat_route(
    payload: AiChatRequest,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
) -> AiChatResponse:
    """Evaluate prompt through central 6-step PDP (channel='AI'), redact & log interaction."""
    return await ai_service.handle_ai_chat(session, caller, payload)


@router.get("/interactions", response_model=list[AiInteractionOut])
async def list_ai_interactions_route(
    limit: int = Query(default=50, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("self.view", "security.audit.view", "policy.test.run"),
            resource_type="AI_INTERACTION",
            sensitivity_class="INTERNAL",
            self_scoped=True,
            domain="technology",
        )
    ),
) -> list[AiInteractionOut]:
    """Return redacted AI interaction logs scoped to caller or CTO security audit."""
    return await ai_service.list_ai_interactions(  # type: ignore[return-value]
        session, caller, limit=limit, offset=offset
    )
