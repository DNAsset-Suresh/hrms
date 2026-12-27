"""Spatial compatibility layer for PostGIS GEOGRAPHY(Point,4326) and native PostgreSQL POINT."""

from __future__ import annotations

from typing import Any

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.types import UserDefinedType


class SpatialPoint(UserDefinedType[Any]):
    """Column type compatible with PostGIS GEOGRAPHY(Point,4326) and native PostgreSQL POINT."""

    cache_ok = True

    def get_col_spec(self, **_kw: Any) -> str:
        return "geography(POINT,4326)"


async def is_postgis_installed(session: AsyncSession) -> bool:
    """Detect whether PostGIS is active on the connected PostgreSQL server."""
    if not isinstance(session, AsyncSession):
        return True
    result = await session.execute(
        text("SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'postgis')")
    )
    return bool(result.scalar_one_or_none())
