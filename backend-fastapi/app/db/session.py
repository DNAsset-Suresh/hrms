"""Async SQLAlchemy engine, session dependency, and PostgreSQL RLS context helper."""

from collections.abc import AsyncGenerator
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.core.config import get_settings

settings = get_settings()

engine = create_async_engine(
    settings.database_url,
    pool_pre_ping=True,
    pool_size=10,
    max_overflow=20,
)

AsyncSessionLocal = async_sessionmaker(
    bind=engine,
    class_=AsyncSession,
    expire_on_commit=False,
    autoflush=False,
)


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


async def get_db() -> AsyncGenerator[AsyncSession, None]:
    """Yield an async database session per FastAPI/MCP request."""
    async with AsyncSessionLocal() as session:
        yield session
