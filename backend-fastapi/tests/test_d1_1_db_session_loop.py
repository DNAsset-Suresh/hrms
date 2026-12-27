"""Regression tests for multi-loop async session isolation (Phase D1.1)."""

from __future__ import annotations

import asyncio
from uuid import uuid4

import pytest
from sqlalchemy import text

from app.core.auth import CallerIdentity
from app.db.session import get_session_maker, ping_database
from app.mcp.guardrails import bind_mcp_caller
from app.mcp.tools_org_emp import employees_directory_options


@pytest.mark.pg_integration
def test_get_session_maker_survives_sequential_closed_event_loops() -> None:
    """Running queries across back-to-back asyncio.run() loops must never hit Event loop is closed."""

    async def _ping_once() -> int:
        maker = get_session_maker()
        async with maker() as session:
            await ping_database(session)
            val = (await session.execute(text("SELECT 1"))).scalar_one()
            return int(val)

    assert asyncio.run(_ping_once()) == 1
    assert asyncio.run(_ping_once()) == 1


@pytest.mark.pg_integration
def test_mcp_guardrails_work_after_prior_closed_loop() -> None:
    """MCP tools calling get_session_maker() succeed even after an earlier loop opened and closed."""

    async def _warm_pool() -> None:
        maker = get_session_maker()
        async with maker() as session:
            await ping_database(session)

    async def _call_mcp() -> dict[str, object]:
        caller = CallerIdentity(user_id=uuid4(), company_id=uuid4(), roles=("EMPLOYEE",), employee_id=uuid4())
        with bind_mcp_caller(caller):
            return await employees_directory_options(limit=5)

    asyncio.run(_warm_pool())
    res = asyncio.run(_call_mcp())
    assert res["allowed"] is True
