"""In-app notification service with strict company RLS + recipient ownership enforcement."""

from __future__ import annotations

# @nist ac-3 "Enforce company RLS and strict recipient ownership on notification inbox"
from datetime import UTC, datetime
from typing import Any, cast
from uuid import UUID

from sqlalchemy import CursorResult, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.errors import ForbiddenError, NotFoundError, ValidationAppError
from app.core.logging import redact_text, scrub_mapping
from app.models.notifications import HrUserNotifications
from app.pdp.rls import apply_caller_rls_context
from app.schemas.notifications import (
    NotificationBulkReadOut,
    NotificationItemOut,
    NotificationListOut,
    NotificationReadAckOut,
)


def _to_item_out(row: HrUserNotifications) -> NotificationItemOut:
    nid = str(row.notification_id)
    meta = row.metadata_json if isinstance(row.metadata_json, dict) else None
    return NotificationItemOut(
        id=nid,
        _id=nid,
        type=row.notif_type,
        title=row.title,
        message=row.message,
        relatedEntity=row.related_entity,
        relatedId=row.related_id,
        actionUrl=row.action_url,
        metadata=meta,
        read=row.is_read,
        createdAt=row.created_at,
    )


async def create_user_notification(
    session: AsyncSession,
    *,
    company_id: UUID,
    recipient_user_id: UUID,
    notif_type: str,
    title: str,
    message: str,
    related_entity: str | None = None,
    related_id: str | None = None,
    action_url: str | None = None,
    metadata: dict[str, Any] | None = None,
    deduplicate_unread: bool = False,
) -> HrUserNotifications | None:
    """Persist an in-app notification row (optionally deduplicating open unread notifications)."""
    if not title.strip() or not message.strip():
        raise ValidationAppError("Notification title and message cannot be blank.")
    if deduplicate_unread and related_entity and related_id:
        existing = (
            await session.execute(
                select(HrUserNotifications)
                .where(
                    HrUserNotifications.company_id == company_id,
                    HrUserNotifications.recipient_user_id == recipient_user_id,
                    HrUserNotifications.related_entity == related_entity,
                    HrUserNotifications.related_id == related_id,
                    HrUserNotifications.is_read.is_(False),
                    HrUserNotifications.dismissed_at.is_(None),
                )
                .limit(1)
            )
        ).scalar_one_or_none()
        if existing is not None:
            return None

    row = HrUserNotifications(
        company_id=company_id,
        recipient_user_id=recipient_user_id,
        notif_type=notif_type,
        title=redact_text(title)[:200],
        message=redact_text(message),
        related_entity=related_entity,
        related_id=related_id,
        action_url=action_url,
        metadata_json=scrub_mapping(metadata) if metadata is not None else None,
    )
    session.add(row)
    return row


async def _prepare_notification_scope(session: AsyncSession, caller: CallerIdentity) -> None:
    if not caller.is_active:
        raise ForbiddenError(
            "Inactive or separated account cannot access notifications.",
            code="INACTIVE_ACCOUNT",
        )
    await apply_caller_rls_context(session, caller)


async def _count_unread(session: AsyncSession, caller: CallerIdentity) -> int:
    count = (
        await session.execute(
            select(func.count(HrUserNotifications.notification_id)).where(
                HrUserNotifications.company_id == caller.company_id,
                HrUserNotifications.recipient_user_id == caller.user_id,
                HrUserNotifications.is_read.is_(False),
                HrUserNotifications.dismissed_at.is_(None),
            )
        )
    ).scalar_one()
    return int(count or 0)


async def _load_caller_notification(
    session: AsyncSession, caller: CallerIdentity, notification_id: UUID
) -> HrUserNotifications:
    row = (
        await session.execute(
            select(HrUserNotifications)
            .where(
                HrUserNotifications.notification_id == notification_id,
                HrUserNotifications.company_id == caller.company_id,
                HrUserNotifications.recipient_user_id == caller.user_id,
                HrUserNotifications.dismissed_at.is_(None),
            )
            .with_for_update()
        )
    ).scalar_one_or_none()
    if row is None:
        raise NotFoundError("Notification")
    return row


async def get_unread_count(session: AsyncSession, caller: CallerIdentity) -> int:
    """Return unread non-dismissed notification count for the authenticated user."""
    await _prepare_notification_scope(session, caller)
    return await _count_unread(session, caller)


async def list_notifications(
    session: AsyncSession,
    caller: CallerIdentity,
    *,
    limit: int = 20,
    offset: int = 0,
    include_read: bool = True,
) -> NotificationListOut:
    """Return paginated non-dismissed notifications for the authenticated recipient."""
    await _prepare_notification_scope(session, caller)
    stmt = select(HrUserNotifications).where(
        HrUserNotifications.company_id == caller.company_id,
        HrUserNotifications.recipient_user_id == caller.user_id,
        HrUserNotifications.dismissed_at.is_(None),
    )
    if not include_read:
        stmt = stmt.where(HrUserNotifications.is_read.is_(False))
    rows = (
        await session.execute(
            stmt.order_by(HrUserNotifications.created_at.desc()).limit(limit).offset(offset)
        )
    ).scalars().all()
    unread = await _count_unread(session, caller)
    return NotificationListOut(items=[_to_item_out(r) for r in rows], unreadCount=unread)


async def mark_notification_read(
    session: AsyncSession, caller: CallerIdentity, notification_id: UUID
) -> NotificationReadAckOut:
    """Mark one caller-owned notification read inside PG19."""
    await _prepare_notification_scope(session, caller)
    row = await _load_caller_notification(session, caller, notification_id)
    if not row.is_read:
        now = datetime.now(UTC)
        row.is_read = True
        row.read_at = now
        row.updated_at = now
        await session.commit()
    return NotificationReadAckOut(notificationId=notification_id, read=True)


async def mark_all_notifications_read(
    session: AsyncSession, caller: CallerIdentity
) -> NotificationBulkReadOut:
    """Mark all unread caller-owned notifications as read in one atomic statement."""
    await _prepare_notification_scope(session, caller)
    now = datetime.now(UTC)
    res = cast(
        CursorResult[Any],
        await session.execute(
            update(HrUserNotifications)
            .where(
                HrUserNotifications.company_id == caller.company_id,
                HrUserNotifications.recipient_user_id == caller.user_id,
                HrUserNotifications.is_read.is_(False),
                HrUserNotifications.dismissed_at.is_(None),
            )
            .values(is_read=True, read_at=now, updated_at=now)
        ),
    )
    await session.commit()
    return NotificationBulkReadOut(markedCount=int(res.rowcount or 0), unreadCount=0)


async def dismiss_notification(
    session: AsyncSession, caller: CallerIdentity, notification_id: UUID
) -> None:
    """Soft-dismiss one caller-owned notification from active inbox view."""
    await _prepare_notification_scope(session, caller)
    row = await _load_caller_notification(session, caller, notification_id)
    now = datetime.now(UTC)
    row.dismissed_at = now
    row.updated_at = now
    await session.commit()
