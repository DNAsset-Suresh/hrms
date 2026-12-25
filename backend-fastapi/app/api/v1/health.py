"""Liveness and PostgreSQL readiness endpoints (supports DB-less ai_assistant/worker profiles)."""

from __future__ import annotations

from datetime import UTC, datetime

from fastapi import APIRouter, Depends
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.db.session import get_db

router = APIRouter(tags=["health"])
db_less_router = APIRouter(tags=["health"])


@router.get("/health")
async def api_health(session: AsyncSession = Depends(get_db)) -> dict[str, str]:
    """Verify FastAPI readiness and PostgreSQL connectivity."""
    settings = get_settings()
    await session.execute(text("SELECT 1"))
    return {
        "status": "ok",
        "service": f"btp-hrms-{settings.service_name}",
        "integration_mode": settings.integration_mode,
        "database": "connected",
        "time": datetime.now(UTC).isoformat(),
    }


@db_less_router.get("/health")
async def dbless_health() -> dict[str, str]:
    """Verify readiness for DB-less profiles (ai_assistant per HRMS SRS §9 or worker)."""
    settings = get_settings()
    return {
        "status": "ok",
        "service": f"btp-hrms-{settings.service_name}",
        "integration_mode": settings.integration_mode,
        "database": "disabled-db-less",
        "time": datetime.now(UTC).isoformat(),
    }
