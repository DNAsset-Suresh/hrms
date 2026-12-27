"""Board governance endpoints (HR-FR-007, HR-FR-041, HR-FSD-006)."""

from __future__ import annotations

from fastapi import APIRouter, Depends, Query, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity, get_caller_identity
from app.db.session import get_db
from app.pdp.dependencies import require_any_pdp, require_pdp
from app.pdp.engine import PdpDecisionResult
from app.schemas.org import (
    BoardDocumentCreate,
    BoardDocumentOut,
    BoardMeetingCreate,
    BoardMeetingOut,
    BoardMemberCreate,
    BoardMemberOut,
)
from app.services import organisation as org_service

router = APIRouter(prefix="/board", tags=["board"])


@router.post("/members", response_model=BoardMemberOut, status_code=status.HTTP_201_CREATED)
async def create_board_member_route(
    payload: BoardMemberCreate,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("org.configure", resource_type="BOARD_MEMBER", domain="config")
    ),
) -> BoardMemberOut:
    return await org_service.create_board_member(session, caller, payload)  # type: ignore[return-value]


@router.get("/members", response_model=list[BoardMemberOut])
async def list_board_members_route(
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("org.configure", "board.documents.view", "employee.directory.view"),
            resource_type="BOARD_MEMBER",
            sensitivity_class="PUBLIC_DIRECTORY",
            aggregation_level="consolidated",
            domain="config",
        )
    ),
) -> list[BoardMemberOut]:
    return await org_service.list_board_members(
        session, company_id=caller.company_id, limit=limit, offset=offset
    )  # type: ignore[return-value]


@router.post("/meetings", response_model=BoardMeetingOut, status_code=status.HTTP_201_CREATED)
async def create_board_meeting_route(
    payload: BoardMeetingCreate,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(("org.configure", "employee.lifecycle.manage"), resource_type="BOARD_MEETING", domain="config")
    ),
) -> BoardMeetingOut:
    return await org_service.create_board_meeting(session, caller, payload)  # type: ignore[return-value]


@router.get("/meetings", response_model=list[BoardMeetingOut])
async def list_board_meetings_route(
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("board.documents.view", "org.performance.view"),
            resource_type="BOARD_MEETING",
            sensitivity_class="BOARD",
            aggregation_level="consolidated",
        )
    ),
) -> list[BoardMeetingOut]:
    return await org_service.list_board_meetings(
        session, company_id=caller.company_id, limit=limit, offset=offset
    )  # type: ignore[return-value]


@router.post("/documents", response_model=BoardDocumentOut, status_code=status.HTTP_201_CREATED)
async def publish_board_document_route(
    payload: BoardDocumentCreate,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(("org.configure", "employee.lifecycle.manage"), resource_type="BOARD_DOCUMENT", domain="config")
    ),
) -> BoardDocumentOut:
    return await org_service.publish_board_document(session, caller, payload)  # type: ignore[return-value]


@router.get("/documents", response_model=list[BoardDocumentOut])
async def list_board_documents_route(
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp(
            "board.documents.view",
            resource_type="BOARD_DOCUMENT",
            sensitivity_class="BOARD",
            aggregation_level="consolidated",
        )
    ),
) -> list[BoardDocumentOut]:
    return await org_service.list_board_documents(
        session, company_id=caller.company_id, limit=limit, offset=offset
    )  # type: ignore[return-value]
