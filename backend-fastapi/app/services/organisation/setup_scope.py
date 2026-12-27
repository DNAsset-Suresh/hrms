"""Which company an organisation-setup request may act on (HR-FSD-001, ADR-0024)."""

from __future__ import annotations

from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.errors import ForbiddenError, NotFoundError
from app.models.h1_org import HrBranches
from app.pdp.engine import ResourceContext, evaluate_policy


# @nist ac-3 "Enforce strict tenant company boundary on org reads and mutations"
def enforce_caller_company_scope(caller: CallerIdentity, target_company_id: UUID | None) -> UUID:
    """Reject cross-tenant company overrides and return the scoped caller company UUID."""
    if target_company_id is not None and target_company_id != caller.company_id:
        raise ForbiddenError(
            "Cannot access or modify organisation records for another company.",
            code="TENANT_MISMATCH",
        )
    return target_company_id or caller.company_id


# @nist ac-6 "Only the Overall Admin configuration role crosses companies, for setup records only"
def can_set_up_any_company(caller: CallerIdentity) -> bool:
    """Return True for an Overall Admin the policy engine still allows to configure organisation."""
    if "OVERALL_ADMIN" not in caller.roles:
        return False
    own_company = ResourceContext(resource_type="COMPANY", company_id=caller.company_id, domain="config")
    return evaluate_policy(caller, own_company, "org.configure").decision == "ALLOW"


def resolve_setup_company(caller: CallerIdentity, target_company_id: UUID | None) -> UUID:
    """Scope a company or branch setup request; other records must not use this."""
    if target_company_id is not None and can_set_up_any_company(caller):
        return target_company_id
    return enforce_caller_company_scope(caller, target_company_id)


async def load_branch_for_setup(
    session: AsyncSession, caller: CallerIdentity, branch_id: UUID, *, for_update: bool = False
) -> HrBranches:
    """Fetch a branch for setup, reporting an out-of-scope branch as not found."""
    stmt = select(HrBranches).where(HrBranches.branch_id == branch_id)
    if not can_set_up_any_company(caller):
        stmt = stmt.where(HrBranches.company_id == caller.company_id)
    if for_update:
        stmt = stmt.with_for_update()
    branch = (await session.execute(stmt)).scalar_one_or_none()
    if branch is None:
        raise NotFoundError("Branch")
    return branch
