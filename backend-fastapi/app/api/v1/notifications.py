"""In-app notification inbox routes (/api/v1/notifications)."""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity, get_caller_identity
from app.db.session import get_db
from app.schemas.notifications import (
    NotificationBulkReadOut,
    NotificationListOut,
    NotificationReadAckOut,
    NotificationUnreadCountOut,
)
from app.services import notifications as notif_service

router = APIRouter(prefix="/notifications", tags=["notifications"])


@router.get("/unread-count", response_model=NotificationUnreadCountOut)
async def get_unread_count_route(
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
) -> NotificationUnreadCountOut:
    """Return unread notification count for the authenticated user."""
    count = await notif_service.get_unread_count(session, caller)
    return NotificationUnreadCountOut(unreadCount=count)


@router.get("", response_model=NotificationListOut)
async def list_notifications_route(
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    include_read: bool = True,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
) -> NotificationListOut:
    """List non-dismissed notifications scoped to the authenticated user."""
    return await notif_service.list_notifications(
        session, caller, limit=limit, offset=offset, include_read=include_read
    )


@router.post("/read-all", response_model=NotificationBulkReadOut)
async def mark_all_notifications_read_route(
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
) -> NotificationBulkReadOut:
    """Mark all unread caller notifications read."""
    return await notif_service.mark_all_notifications_read(session, caller)


@router.post("/{notification_id}/read", response_model=NotificationReadAckOut)
async def mark_notification_read_route(
    notification_id: UUID,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
) -> NotificationReadAckOut:
    """Mark a single notification as read."""
    return await notif_service.mark_notification_read(session, caller, notification_id)


@router.delete("/{notification_id}", status_code=status.HTTP_204_NO_CONTENT)
async def dismiss_notification_route(
    notification_id: UUID,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
) -> Response:
    """Soft-dismiss a single notification for the authenticated user."""
    await notif_service.dismiss_notification(session, caller, notification_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
