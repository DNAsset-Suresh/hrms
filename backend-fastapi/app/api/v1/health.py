"""Liveness and PostgreSQL readiness endpoints."""

from __future__ import annotations

from datetime import datetime, timezone

from fastapi import APIRouter, Depends
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import get_db

router = APIRouter(tags=["health"])


@router.get("/health")
async def api_health(session: AsyncSession = Depends(get_db)) -> dict[str, str]:
    """Verify FastAPI readiness and PostgreSQL connectivity."""
    await session.execute(text("SELECT 1"))
    return {
        "status": "ok",
        "service": "btp-hrms-api",
        "database": "connected",
        "time": datetime.now(timezone.utc).isoformat(),
    }
