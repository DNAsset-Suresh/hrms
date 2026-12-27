"""Pydantic v2 schemas for in-app actionable user notifications (/api/v1/notifications)."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel

NotificationType = Literal[
    "task_assigned",
    "task_completed",
    "task_reminder",
    "onboarding_task",
    "leave_decision",
    "announcement",
    "hr_update",
    "work_progress",
    "work_issue",
]


class NotificationItemOut(BaseModel):
    """Single actionable notification item serialized for NotificationBell."""

    id: str
    _id: str
    type: str
    title: str
    message: str
    relatedEntity: str | None = None
    relatedId: str | None = None
    actionUrl: str | None = None
    metadata: dict[str, Any] | None = None
    read: bool
    createdAt: datetime


class NotificationUnreadCountOut(BaseModel):
    """Unread notification count envelope."""

    unreadCount: int


class NotificationListOut(BaseModel):
    """Paginated notification inbox plus current unread total."""

    items: list[NotificationItemOut]
    unreadCount: int


class NotificationReadAckOut(BaseModel):
    """Read-status acknowledgement."""

    notificationId: UUID
    read: bool


class NotificationBulkReadOut(BaseModel):
    """Bulk mark-all-read acknowledgement."""

    markedCount: int
    unreadCount: int
