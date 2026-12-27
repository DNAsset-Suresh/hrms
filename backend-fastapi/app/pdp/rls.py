"""Caller-aware PostgreSQL Row-Level Security (RLS) resolution and binding."""

from __future__ import annotations

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.db.session import apply_rls_context
from app.pdp.catalogue import ROLE_POLICIES

_COMPANY_WIDE_SCOPES: frozenset[str] = frozenset({
    "COMPANY",
    "CONSOLIDATED",
    "CONFIG_ONLY",
    "TECHNOLOGY",
})


# @nist ac-3 "Map caller roles and branch attributes deterministically to PostgreSQL RLS scope"
def resolve_rls_branch_tokens(caller: CallerIdentity) -> list[str]:
    """Resolve branch tokens (`['*']` or assigned branch UUIDs) for PostgreSQL RLS."""
    for role in caller.roles:
        policy = ROLE_POLICIES.get(role.upper())
        if policy is None:
            continue
        if policy.scope in _COMPANY_WIDE_SCOPES:
            return ["*"]
        if policy.scope == "DEPARTMENT_SUBTREE" and not caller.assigned_branch_ids:
            return ["*"]
    return [str(branch_id) for branch_id in caller.assigned_branch_ids]


async def apply_caller_rls_context(
    session: AsyncSession,
    caller: CallerIdentity,
    *,
    bypass_rls: bool = False,
) -> None:
    """Bind caller tenant company_id and branch scope to the PostgreSQL session."""
    await apply_rls_context(
        session,
        company_id=caller.company_id,
        branch_ids=resolve_rls_branch_tokens(caller),
        bypass_rls=bypass_rls,
    )
