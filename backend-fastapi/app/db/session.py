"""Async SQLAlchemy engine, session dependency, and PostgreSQL RLS context helper."""

from __future__ import annotations

import asyncio
import sys
from collections.abc import AsyncGenerator, AsyncIterator, Sequence
from contextlib import asynccontextmanager
from typing import Any
from uuid import UUID

from fastapi import status
from sqlalchemy import event, text
from sqlalchemy.engine import Connection
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import Session, SessionTransaction
from sqlalchemy.pool import NullPool

from app.core.config import Settings, get_settings
from app.core.errors import AppError

_RLS_INFO_KEY = "hrms_rls_context"
_RLS_SET_SQL = (
    "SELECT "
    "set_config('app.bypass_rls', :bypass, true), "
    "set_config('app.current_company_id', :cid, true), "
    "set_config('app.current_branch_ids', :bids, true)"
)

# @nist si-11 "Fail closed with typed 503 AppError when direct DB access is disabled"


class DatabaseDisabledError(AppError):
    """Raised when direct DB access is attempted in a DB-less service profile."""

    def __init__(self) -> None:
        super().__init__(
            "Direct database access is disabled for this service profile.",
            code="DB_DISABLED",
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        )


def _should_disable_pooling(cfg: Settings) -> bool:
    return cfg.app_env.lower() == "test" or "pytest" in sys.modules


def _create_engine_and_maker(
    cfg: Settings,
) -> tuple[AsyncEngine | None, async_sessionmaker[AsyncSession] | None]:
    if not cfg.database_url.strip() or cfg.service_name == "ai_assistant":
        return None, None
    kwargs: dict[str, Any] = {"pool_pre_ping": True}
    if _should_disable_pooling(cfg):
        kwargs["poolclass"] = NullPool
    else:
        kwargs["pool_size"] = 10
        kwargs["max_overflow"] = 20
    built_engine = create_async_engine(cfg.database_url, **kwargs)
    built_maker = async_sessionmaker(
        bind=built_engine,
        class_=AsyncSession,
        expire_on_commit=False,
        autoflush=False,
    )
    return built_engine, built_maker


settings = get_settings()
engine, AsyncSessionLocal = _create_engine_and_maker(settings)
_bound_loop_id: int | None = None


def _current_running_loop_id() -> int | None:
    try:
        return id(asyncio.get_running_loop())
    except RuntimeError:
        return None


def get_session_maker() -> async_sessionmaker[AsyncSession]:
    """Return active async session factory, rebinding safely across event loops."""
    global engine, AsyncSessionLocal, _bound_loop_id

    if AsyncSessionLocal is None or engine is None:
        raise DatabaseDisabledError()

    loop_id = _current_running_loop_id()
    if loop_id is not None and not _should_disable_pooling(get_settings()):
        if _bound_loop_id is not None and _bound_loop_id != loop_id:
            engine, AsyncSessionLocal = _create_engine_and_maker(get_settings())
        _bound_loop_id = loop_id

    if AsyncSessionLocal is None:
        raise DatabaseDisabledError()
    return AsyncSessionLocal


@event.listens_for(Session, "after_begin")
def _apply_session_rls_on_begin(
    sync_session: Session,
    _transaction: SessionTransaction,
    connection: Connection,
) -> None:
    """Re-bind transaction-local PostgreSQL RLS GUCs whenever a new transaction opens."""
    rls_ctx = sync_session.info.get(_RLS_INFO_KEY)
    if rls_ctx:
        connection.execute(text(_RLS_SET_SQL), rls_ctx)


async def apply_rls_context(
    session: AsyncSession,
    *,
    company_id: UUID | None = None,
    branch_ids: Sequence[UUID | str] | None = None,
    bypass_rls: bool = False,
) -> None:
    """Bind transaction-local GUCs consumed by PostgreSQL RLS policies in one roundtrip."""
    if not isinstance(session, AsyncSession):
        return
    rls_ctx: dict[str, Any] = {
        "bypass": "true" if bypass_rls else "false",
        "cid": str(company_id) if company_id is not None else "",
        "bids": ",".join(str(b) for b in branch_ids) if branch_ids else "",
    }
    session.info[_RLS_INFO_KEY] = rls_ctx
    if session.in_transaction():
        await session.execute(text(_RLS_SET_SQL), rls_ctx)


@asynccontextmanager
async def company_wide_rls(session: AsyncSession, company_id: UUID) -> AsyncIterator[None]:
    """Read every branch of one company for a rule check, then restore the caller's scope."""
    real = isinstance(session, AsyncSession)
    previous = session.info.get(_RLS_INFO_KEY) if real else None
    await apply_rls_context(session, company_id=company_id, branch_ids=["*"])
    failed = True
    try:
        yield
        failed = False
    finally:
        if real and previous is None:
            session.info.pop(_RLS_INFO_KEY, None)
        elif previous is not None:
            session.info[_RLS_INFO_KEY] = previous
            # A failed statement has aborted the transaction; do not hide its error.
            if not failed and session.in_transaction():
                await session.execute(text(_RLS_SET_SQL), previous)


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
        finally:
            session.info.pop(_RLS_INFO_KEY, None)


async def get_optional_db() -> AsyncGenerator[AsyncSession | None, None]:
    """Yield an AsyncSession when DB is enabled, or None in DB-less microservice mode."""
    if not get_settings().database_url.strip() or AsyncSessionLocal is None:
        yield None
        return
    async for session in get_db():
        yield session
