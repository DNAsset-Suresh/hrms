"""Async SQLAlchemy engine, session dependency, and PostgreSQL RLS context helper."""

from __future__ import annotations

from collections.abc import AsyncGenerator
from uuid import UUID

from fastapi import status
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker, create_async_engine

from app.core.config import get_settings
from app.core.errors import AppError

# @nist si-11 "Fail closed with typed 503 AppError when direct DB access is disabled"


class DatabaseDisabledError(AppError):
    """Raised when direct DB access is attempted in a DB-less service profile."""

    def __init__(self) -> None:
        super().__init__(
            "Direct database access is disabled for this service profile.",
            code="DB_DISABLED",
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        )


settings = get_settings()
_db_enabled = bool(settings.database_url.strip()) and settings.service_name != "ai_assistant"

engine: AsyncEngine | None = (
    create_async_engine(
        settings.database_url,
        pool_pre_ping=True,
        pool_size=10,
        max_overflow=20,
    )
    if _db_enabled
    else None
)

AsyncSessionLocal: async_sessionmaker[AsyncSession] | None = (
    async_sessionmaker(
        bind=engine,
        class_=AsyncSession,
        expire_on_commit=False,
        autoflush=False,
    )
    if engine is not None
    else None
)


def get_session_maker() -> async_sessionmaker[AsyncSession]:
    """Return active async session factory or fail closed with typed 503 AppError."""
    if AsyncSessionLocal is None:
        raise DatabaseDisabledError()
    return AsyncSessionLocal


async def apply_rls_context(
    session: AsyncSession,
    *,
    company_id: UUID | None = None,
    branch_ids: list[UUID] | None = None,
    bypass_rls: bool = False,
) -> None:
    """Bind transaction-local GUCs consumed by PostgreSQL RLS policies."""
    await session.execute(
        text("SELECT set_config('app.bypass_rls', :bypass, true)"),
        {"bypass": "true" if bypass_rls else "false"},
    )
    if company_id is not None:
        await session.execute(
            text("SELECT set_config('app.current_company_id', :cid, true)"),
            {"cid": str(company_id)},
        )
    if branch_ids is not None:
        await session.execute(
            text("SELECT set_config('app.current_branch_ids', :bids, true)"),
            {"bids": ",".join(str(b) for b in branch_ids)},
        )


async def ping_database(session: AsyncSession) -> None:
    """Execute lightweight readiness query against PostgreSQL."""
    await session.execute(text("SELECT 1"))


async def get_db() -> AsyncGenerator[AsyncSession, None]:
    """Yield an async database session per FastAPI/MCP request with rollback on error."""
    session_maker = get_session_maker()
    async with session_maker() as session:
        try:
            yield session
        except Exception:
            await session.rollback()
            raise
