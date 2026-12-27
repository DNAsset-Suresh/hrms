"""Authentication session resolution, /auth/me aggregation, and dev-persona helpers."""

from __future__ import annotations

from typing import Any
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import DEFAULT_DEV_COMPANY_ID, CallerIdentity
from app.core.config import get_settings
from app.core.crypto import sign_scoped_token
from app.core.errors import ForbiddenError
from app.core.identity_hydration import hydrate_caller_from_db, load_approved_role_mappings
from app.models.h1_org import HrBranches, HrDepartments, HrDesignations, HrReportingLines
from app.models.h2_employees import HrEmployeeAssignments, HrEmployees
from app.pdp.catalogue import ROLE_POLICIES
from app.pdp.rls import apply_caller_rls_context

SESSION_TTL_SECONDS = 43200
from app.schemas.auth import (
    AuthEmployeeSummary,
    AuthMeOut,
    DevPersonaOption,
    DevSessionCreateRequest,
)


def _assert_dev_auth_enabled() -> None:
    settings = get_settings()
    if settings.app_env not in {"development", "test"}:
        raise ForbiddenError("Development persona switching is disabled outside development/test.")


def _collect_role_capabilities(roles: tuple[str, ...], explicit_denies: tuple[str, ...]) -> tuple[list[str], list[str]]:
    perms: set[str] = set()
    classes: set[str] = set()
    for role_code in roles:
        policy = ROLE_POLICIES.get(role_code.upper())
        if policy is None:
            continue
        perms.update(policy.permissions)
        classes.update(policy.allowed_classes)
    classes.difference_update(explicit_denies)
    return sorted(perms), sorted(classes)


async def _fetch_emp_summary_row(
    session: AsyncSession, company_id: UUID, employee_id: UUID
) -> Any:
    return (
        await session.execute(
            select(
                HrEmployees,
                HrEmployeeAssignments.branch_id,
                HrDepartments.department_name,
                HrDesignations.title,
            )
            .outerjoin(
                HrEmployeeAssignments,
                (HrEmployeeAssignments.employee_id == HrEmployees.employee_id)
                & (HrEmployeeAssignments.is_primary.is_(True))
                & (HrEmployeeAssignments.valid_until.is_(None)),
            )
            .outerjoin(HrDepartments, HrDepartments.department_id == HrEmployeeAssignments.department_id)
            .outerjoin(HrDesignations, HrDesignations.designation_id == HrEmployeeAssignments.designation_id)
            .where(HrEmployees.employee_id == employee_id, HrEmployees.company_id == company_id)
            .limit(1)
        )
    ).first()


async def _load_employee_summary_and_reports(
    session: AsyncSession, caller: CallerIdentity
) -> tuple[str | None, AuthEmployeeSummary | None, int]:
    if not isinstance(session, AsyncSession) or caller.employee_id is None:
        return None, None, 0

    await apply_caller_rls_context(session, caller)
    row = await _fetch_emp_summary_row(session, caller.company_id, caller.employee_id)
    summary: AuthEmployeeSummary | None = None
    display_name: str | None = None
    if row is not None:
        emp, branch_id, dept_name, desig_title = row
        full_name = f"{emp.first_name} {emp.last_name or ''}".strip()
        display_name = emp.preferred_name or full_name
        summary = AuthEmployeeSummary(
            employee_id=emp.employee_id,
            employee_number=emp.employee_number,
            full_name=full_name,
            department_name=dept_name,
            designation_title=desig_title,
            employee_status=emp.employee_status,
            branch_id=branch_id,
        )
    reports = (
        await session.execute(
            select(func.count(HrReportingLines.reporting_line_id)).where(
                HrReportingLines.manager_employee_id == caller.employee_id,
                HrReportingLines.valid_until.is_(None),
            )
        )
    ).scalar_one()
    return display_name, summary, reports


async def build_auth_me(session: AsyncSession, caller: CallerIdentity) -> AuthMeOut:
    """Assemble AuthMeOut with resolved permissions, employee summary, and CSRF token."""
    perms, allowed_classes = _collect_role_capabilities(caller.roles, caller.explicit_denies)
    db_name, employee_summary, direct_reports = await _load_employee_summary_and_reports(session, caller)
    display_name = db_name or ", ".join(caller.roles) or str(caller.user_id)
    csrf_token = sign_scoped_token(
        {"user_id": str(caller.user_id)}, scope="csrf", ttl_seconds=SESSION_TTL_SECONDS
    )
    return AuthMeOut(
        user_id=caller.user_id,
        company_id=caller.company_id,
        employee_id=caller.employee_id,
        display_name=display_name,
        roles=list(caller.roles),
        permissions=perms,
        allowed_classes=allowed_classes,
        explicit_denies=list(caller.explicit_denies),
        assigned_branch_ids=list(caller.assigned_branch_ids),
        department_subtree_ids=list(caller.department_subtree_ids),
        team_ids=list(caller.team_ids),
        is_active=caller.is_active,
        mfa_verified=caller.mfa_verified,
        direct_reports=direct_reports,
        csrf_token=csrf_token,
        employee=employee_summary,
    )


async def _fetch_active_dev_personas(
    session: AsyncSession, company_id: UUID, *, limit: int = 50, offset: int = 0
) -> list[DevPersonaOption]:
    await apply_caller_rls_context(
        session,
        CallerIdentity(user_id=UUID(int=0), company_id=company_id, roles=("HR_ADMIN",)),
    )
    rows = (
        await session.execute(
            select(
                HrEmployees,
                HrEmployeeAssignments.branch_id,
                HrDesignations.designation_id,
                HrDesignations.title,
                HrBranches.is_head_office,
            )
            .join(
                HrEmployeeAssignments,
                (HrEmployeeAssignments.employee_id == HrEmployees.employee_id)
                & (HrEmployeeAssignments.is_primary.is_(True))
                & (HrEmployeeAssignments.valid_until.is_(None)),
            )
            .join(HrDesignations, HrDesignations.designation_id == HrEmployeeAssignments.designation_id)
            .join(HrBranches, HrBranches.branch_id == HrEmployeeAssignments.branch_id)
            .where(
                HrEmployees.company_id == company_id,
                HrEmployees.employee_status == "ACTIVE",
                HrEmployees.user_id.is_not(None),
            )
            .order_by(HrEmployees.employee_number.asc())
            .limit(limit)
            .offset(offset)
        )
    ).all()
    personas: list[DevPersonaOption] = []
    for emp, branch_id, desig_id, desig_title, is_head_office in rows:
        assert emp.user_id is not None  # the query filters on it
        personas.append(
            DevPersonaOption(
                user_id=emp.user_id,
                company_id=emp.company_id,
                employee_id=emp.employee_id,
                employee_number=emp.employee_number,
                display_name=f"{emp.first_name} {emp.last_name or ''}".strip(),
                designation_title=desig_title,
                roles=await _dev_persona_roles(session, company_id, desig_id, is_head_office),
                assigned_branch_ids=[branch_id],
            )
        )
    return personas


async def _dev_persona_roles(
    session: AsyncSession, company_id: UUID, designation_id: UUID, is_head_office: bool
) -> list[str]:
    """Take the test sign-in's role from an approved mapping, never from the job title."""
    overrides, _ = await load_approved_role_mappings(
        session,
        company_id=company_id,
        designation_id=designation_id,
        unit_types=("HEAD_OFFICE" if is_head_office else "BRANCH", "ANY"),
    )
    return [o.role_code for o in overrides] or ["EMPLOYEE"]


async def list_dev_personas(
    session: AsyncSession,
    company_id: UUID | None = None,
    *,
    limit: int = 50,
    offset: int = 0,
) -> list[DevPersonaOption]:
    """List seeded dev employees and non-employee Board preset for local dev switching."""
    _assert_dev_auth_enabled()
    target_cid = company_id or DEFAULT_DEV_COMPANY_ID
    personas = (
        await _fetch_active_dev_personas(session, target_cid, limit=limit, offset=offset)
        if isinstance(session, AsyncSession)
        else []
    )
    if offset == 0 and len(personas) < limit:
        personas.append(
            DevPersonaOption(
                user_id=UUID("30000000-0000-0000-0000-000000000999"),
                company_id=target_cid,
                employee_id=None,
                employee_number=None,
                display_name="Board Director (Non-Employee)",
                designation_title="Board Member",
                roles=["BOARD_MEMBER"],
                assigned_branch_ids=[],
            )
        )
    return personas


async def issue_dev_session_cookie(
    session: AsyncSession, payload: DevSessionCreateRequest
) -> tuple[str, AuthMeOut]:
    """Create a signed HttpOnly dev-session cookie & hydrated AuthMeOut in development/test."""
    _assert_dev_auth_enabled()
    base = CallerIdentity(
        user_id=payload.user_id,
        company_id=payload.company_id or DEFAULT_DEV_COMPANY_ID,
        roles=tuple(r.strip().upper() for r in payload.roles),
        mfa_verified=payload.mfa_verified,
    )
    hydrated = await hydrate_caller_from_db(session, base)
    if not hydrated.is_active:
        raise ForbiddenError(
            "Cannot start a session for a separated or inactive employee.",
            code="EXPLICIT_DENY",
        )
    claims: dict[str, Any] = {
        "user_id": str(hydrated.user_id),
        "company_id": str(hydrated.company_id),
        "roles": list(hydrated.roles),
        "employee_id": str(hydrated.employee_id) if hydrated.employee_id else None,
        "assigned_branch_ids": [str(b) for b in hydrated.assigned_branch_ids],
        "department_subtree_ids": [str(d) for d in hydrated.department_subtree_ids],
        "team_ids": [str(t) for t in hydrated.team_ids],
        "is_active": hydrated.is_active,
        "mfa_verified": hydrated.mfa_verified,
        "explicit_denies": list(hydrated.explicit_denies),
    }
    cookie_val = sign_scoped_token(claims, scope="dev-session", ttl_seconds=SESSION_TTL_SECONDS)
    me = await build_auth_me(session, hydrated)
    return cookie_val, me
