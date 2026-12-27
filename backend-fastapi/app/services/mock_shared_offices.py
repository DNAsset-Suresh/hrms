"""PostgreSQL records behind the mock Shared Core office master (INTEGRATION_MODE=mock only)."""

from __future__ import annotations

from functools import lru_cache
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.connectors.protocols import SharedOfficeRecord, SharedOfficeRequest
from app.core.config import get_settings
from app.models.mock_shared_offices import MockSharedOffices


@lru_cache
def _sessions(database_url: str) -> async_sessionmaker[AsyncSession]:
    """Use unpooled connections: callers already hold one from the request pool, which could run dry."""
    return async_sessionmaker(create_async_engine(database_url, poolclass=NullPool), expire_on_commit=False)


def _open_session() -> AsyncSession:
    return _sessions(get_settings().database_url)()


def _to_record(row: MockSharedOffices) -> SharedOfficeRecord:
    return SharedOfficeRecord(
        office_id=row.office_id,
        organisation_id=row.organisation_id,
        office_code=row.office_code,
        office_name=row.office_name,
        office_status="ACTIVE" if row.office_status == "ACTIVE" else "INACTIVE",
        parent_office_id=row.parent_office_id,
    )


class PgMockOfficeStore:
    """Read and add mock offices in its own transaction, as a separate system would."""

    async def get_office(self, office_id: UUID) -> SharedOfficeRecord | None:
        async with _open_session() as session:
            row = await session.get(MockSharedOffices, office_id)
            return _to_record(row) if row is not None else None

    async def list_offices(
        self, *, organisation_id: UUID | None = None, active_only: bool = True
    ) -> list[SharedOfficeRecord]:
        stmt = select(MockSharedOffices).order_by(MockSharedOffices.office_code, MockSharedOffices.office_id)
        if organisation_id is not None:
            stmt = stmt.where(MockSharedOffices.organisation_id == organisation_id)
        if active_only:
            stmt = stmt.where(MockSharedOffices.office_status == "ACTIVE")
        async with _open_session() as session:
            return [_to_record(row) for row in (await session.execute(stmt)).scalars()]

    async def request_office(self, req: SharedOfficeRequest) -> SharedOfficeRecord:
        """Add the office, or return the one already held for this organisation and code."""
        code = req.office_code.strip().upper()
        async with _open_session() as session:
            await session.execute(
                insert(MockSharedOffices)
                .values(
                    organisation_id=req.organisation_id,
                    office_code=code,
                    office_name=req.office_name.strip(),
                    parent_office_id=req.parent_office_id,
                )
                .on_conflict_do_nothing(constraint="uq_mock_shared_offices_org_code")
            )
            await session.commit()
            row = (
                await session.execute(
                    select(MockSharedOffices).where(
                        MockSharedOffices.organisation_id == req.organisation_id,
                        MockSharedOffices.office_code == code,
                    )
                )
            ).scalar_one()
            return _to_record(row)
