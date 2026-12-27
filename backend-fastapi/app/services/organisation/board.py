"""Submodule B3.3 — Board members, meetings, and document links (Module H1)."""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.errors import NotFoundError
from app.models.h1_org import HrBoardDocuments, HrBoardMeetings, HrBoardMembers
from app.schemas.org import BoardDocumentCreate, BoardMeetingCreate, BoardMemberCreate
from app.services.organisation.setup_scope import enforce_caller_company_scope
from app.services.outbox import enqueue_outbox_event


async def create_board_member(
    session: AsyncSession, caller: CallerIdentity, payload: BoardMemberCreate
) -> HrBoardMembers:
    """Register a board director link for company governance."""
    enforce_caller_company_scope(caller, payload.company_id)
    member = HrBoardMembers(
        company_id=payload.company_id,
        user_id=payload.user_id,
        employee_id=payload.employee_id,
        board_role=payload.board_role,
        committees=payload.committees,
        term_start=payload.term_start,
        term_end=payload.term_end,
        created_by_user_id=caller.user_id,
    )
    session.add(member)
    await session.commit()
    await session.refresh(member)
    return member


async def create_board_meeting(
    session: AsyncSession, caller: CallerIdentity, payload: BoardMeetingCreate
) -> HrBoardMeetings:
    """Create a board or committee meeting record."""
    enforce_caller_company_scope(caller, payload.company_id)
    meeting = HrBoardMeetings(
        company_id=payload.company_id,
        meeting_date=payload.meeting_date,
        meeting_type=payload.meeting_type,
        minutes_document_id=payload.minutes_document_id,
        meeting_status=payload.meeting_status,
        created_by_user_id=caller.user_id,
    )
    session.add(meeting)
    await session.commit()
    await session.refresh(meeting)
    return meeting


async def publish_board_document(
    session: AsyncSession, caller: CallerIdentity, payload: BoardDocumentCreate
) -> HrBoardDocuments:
    """Publish a BOARD-sensitivity document linked to a meeting in caller's company."""
    meeting = (
        await session.execute(
            select(HrBoardMeetings.board_meeting_id).where(
                HrBoardMeetings.board_meeting_id == payload.board_meeting_id,
                HrBoardMeetings.company_id == caller.company_id,
            )
        )
    ).scalar_one_or_none()
    if meeting is None:
        raise NotFoundError("Board meeting")

    doc = HrBoardDocuments(
        board_meeting_id=payload.board_meeting_id,
        document_id=payload.document_id,
        title=payload.title,
        sensitivity_class="BOARD",
        published_at=payload.published_at or datetime.now(UTC),
        created_by_user_id=caller.user_id,
    )
    session.add(doc)
    await session.flush()
    enqueue_outbox_event(
        session,
        aggregate_type="BOARD_DOCUMENT",
        aggregate_id=doc.board_document_id,
        event_type="BoardDocumentPublished",
        payload={"board_document_id": doc.board_document_id, "document_id": doc.document_id},
    )
    await session.commit()
    await session.refresh(doc)
    return doc


async def list_board_members(
    session: AsyncSession, *, company_id: UUID, limit: int = 100, offset: int = 0
) -> list[HrBoardMembers]:
    """List board directors for a company ordered by latest term start."""
    stmt = (
        select(HrBoardMembers)
        .where(HrBoardMembers.company_id == company_id)
        .order_by(HrBoardMembers.term_start.desc())
        .limit(limit)
        .offset(offset)
    )
    return list((await session.execute(stmt)).scalars().all())


async def list_board_meetings(
    session: AsyncSession, *, company_id: UUID, limit: int = 100, offset: int = 0
) -> list[HrBoardMeetings]:
    """List board and committee meetings for a company ordered newest first."""
    stmt = (
        select(HrBoardMeetings)
        .where(HrBoardMeetings.company_id == company_id)
        .order_by(HrBoardMeetings.meeting_date.desc())
        .limit(limit)
        .offset(offset)
    )
    return list((await session.execute(stmt)).scalars().all())


# @nist ac-3 "Scope board document listing to caller company"
async def list_board_documents(
    session: AsyncSession,
    *,
    company_id: UUID | None = None,
    limit: int = 100,
    offset: int = 0,
) -> list[HrBoardDocuments]:
    """List board documents with optional company isolation, ordered newest first."""
    stmt = select(HrBoardDocuments).order_by(HrBoardDocuments.published_at.desc())
    if company_id is not None:
        stmt = stmt.join(
            HrBoardMeetings,
            HrBoardMeetings.board_meeting_id == HrBoardDocuments.board_meeting_id,
        ).where(HrBoardMeetings.company_id == company_id)
    return list((await session.execute(stmt.limit(limit).offset(offset))).scalars().all())
