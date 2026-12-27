"""Submodule B3.1 — Companies and branches (Module H1)."""

from __future__ import annotations

from datetime import date
from uuid import UUID

from sqlalchemy import or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.connectors.protocols import ConnectorBundle
from app.core.auth import CallerIdentity
from app.core.errors import ConflictError, NotFoundError, ValidationAppError
from app.db.session import apply_rls_context
from app.models.h1_org import HrBranches, HrCompanies
from app.models.h2_employees import HrEmployeeAssignments
from app.schemas.org import BranchCreate, CompanyCreate
from app.services.organisation.setup_scope import (
    load_branch_for_setup,
    resolve_setup_company,
)
from app.services.organisation.shared_offices import (
    enqueue_branch_event,
    map_org_integrity_error,
    validate_company_holiday_calendar,
    validate_shared_office_for_branch,
)
from app.services.outbox import enqueue_outbox_event


async def _flush_initial_head_office(
    session: AsyncSession,
    caller_user_id: UUID,
    company: HrCompanies,
    payload: CompanyCreate,
) -> None:
    if payload.head_office is None:
        return
    ho = payload.head_office
    ho_branch = HrBranches(
        company_id=company.company_id,
        office_id=ho.office_id,
        branch_code=ho.branch_code.strip().upper(),
        branch_name=ho.branch_name.strip(),
        is_head_office=True,
        reporting_pattern="HEAD_OFFICE",
        opened_on=ho.opened_on,
        branch_status="ACTIVE",
        created_by_user_id=caller_user_id,
    )
    session.add(ho_branch)
    try:
        await session.flush()
    except IntegrityError as exc:
        await session.rollback()
        raise map_org_integrity_error(exc) from None
    enqueue_branch_event(session, ho_branch, event_type="BranchCreated")


async def _commit_org_changes(session: AsyncSession) -> None:
    try:
        await session.commit()
    except IntegrityError as exc:
        await session.rollback()
        raise map_org_integrity_error(exc) from None


async def _validate_company_create(
    session: AsyncSession, payload: CompanyCreate, connectors: ConnectorBundle | None
) -> None:
    if payload.head_office is not None:
        if payload.head_office.holiday_calendar_id is not None:
            raise ValidationAppError(
                "Cannot reference an existing holiday calendar when creating a new company.",
                code="INVALID_HOLIDAY_CALENDAR",
            )
        await validate_shared_office_for_branch(
            connectors,
            office_id=payload.head_office.office_id,
            expected_organisation_id=payload.organisation_id,
        )
    code = payload.company_code.upper()
    existing = (
        await session.execute(
            select(HrCompanies).where(
                (HrCompanies.company_code == code)
                | (HrCompanies.organisation_id == payload.organisation_id)
            )
        )
    ).scalar_one_or_none()
    if existing is not None:
        raise ConflictError("Company code or shared organisation_id already exists.", code="COMPANY_CONFLICT")


async def create_company(
    session: AsyncSession,
    caller: CallerIdentity,
    payload: CompanyCreate,
    *,
    connectors: ConnectorBundle | None = None,
) -> HrCompanies:
    """Create a legal company, optionally provisioning its initial Head Office atomically."""
    await _validate_company_create(session, payload, connectors)
    company = HrCompanies(
        organisation_id=payload.organisation_id,
        company_code=payload.company_code.upper(),
        legal_name=payload.legal_name,
        payroll_currency=payload.payroll_currency.upper(),
        company_status="ACTIVE" if payload.head_office is not None else "PLANNED",
        created_by_user_id=caller.user_id,
    )
    session.add(company)
    await session.flush()
    enqueue_outbox_event(
        session,
        aggregate_type="COMPANY",
        aggregate_id=company.company_id,
        event_type="CompanyCreated",
        payload={
            "company_id": company.company_id,
            "organisation_id": company.organisation_id,
            "company_code": company.company_code,
            "company_status": company.company_status,
        },
    )
    await _flush_initial_head_office(session, caller.user_id, company, payload)
    await _commit_org_changes(session)
    await session.refresh(company)
    return company


async def list_companies(
    session: AsyncSession,
    *,
    company_id: UUID | None = None,
    first_company_id: UUID | None = None,
    limit: int = 100,
    offset: int = 0,
) -> list[HrCompanies]:
    """List one company or all of them, with `first_company_id` leading the page."""
    stmt = select(HrCompanies).order_by(
        (HrCompanies.company_id == first_company_id).desc(), HrCompanies.company_code.asc()
    )
    if company_id is not None:
        stmt = stmt.where(HrCompanies.company_id == company_id)
    return list((await session.execute(stmt.limit(limit).offset(offset))).scalars().all())


async def _assert_branch_uniqueness(session: AsyncSession, payload: BranchCreate) -> None:
    if payload.is_head_office:
        existing_ho = (
            await session.execute(
                select(HrBranches.branch_id).where(
                    HrBranches.company_id == payload.company_id,
                    HrBranches.is_head_office.is_(True),
                )
            )
        ).scalar_one_or_none()
        if existing_ho is not None:
            raise ConflictError("Company already has a Head Office branch.", code="HEAD_OFFICE_ALREADY_EXISTS")

    dup_office = (
        await session.execute(
            select(HrBranches.branch_id).where(HrBranches.office_id == payload.office_id)
        )
    ).scalar_one_or_none()
    if dup_office is not None:
        raise ConflictError("Shared office_id is already mapped to an HRMS branch.", code="OFFICE_ALREADY_MAPPED")

    dup_code = (
        await session.execute(
            select(HrBranches.branch_id).where(HrBranches.branch_code == payload.branch_code.upper())
        )
    ).scalar_one_or_none()
    if dup_code is not None:
        raise ConflictError("Branch code already exists.", code="BRANCH_CODE_EXISTS")


async def _insert_branch_locked(
    session: AsyncSession, caller: CallerIdentity, company: HrCompanies, payload: BranchCreate
) -> HrBranches:
    await _assert_branch_uniqueness(session, payload)
    branch = HrBranches(
        company_id=payload.company_id,
        office_id=payload.office_id,
        branch_code=payload.branch_code.upper(),
        branch_name=payload.branch_name,
        is_head_office=payload.is_head_office,
        reporting_pattern=payload.reporting_pattern,
        holiday_calendar_id=payload.holiday_calendar_id,
        opened_on=payload.opened_on,
        branch_status=payload.branch_status,
        created_by_user_id=caller.user_id,
    )
    session.add(branch)
    if payload.is_head_office and company.company_status == "PLANNED":
        company.company_status = "ACTIVE"
    try:
        await session.flush()
    except IntegrityError as exc:
        await session.rollback()
        raise map_org_integrity_error(exc) from None
    enqueue_branch_event(session, branch, event_type="BranchCreated")
    await _commit_org_changes(session)
    await session.refresh(branch)
    return branch


async def create_branch(
    session: AsyncSession,
    caller: CallerIdentity,
    payload: BranchCreate,
    *,
    connectors: ConnectorBundle | None = None,
) -> HrBranches:
    """Create a branch mapped to active shared office_id and enqueue BranchCreated outbox event."""
    resolve_setup_company(caller, payload.company_id)
    company_org = (
        await session.execute(
            select(HrCompanies.organisation_id).where(HrCompanies.company_id == payload.company_id)
        )
    ).scalar_one_or_none()
    if company_org is None:
        raise NotFoundError("Company")

    await validate_shared_office_for_branch(
        connectors, office_id=payload.office_id, expected_organisation_id=company_org
    )
    await validate_company_holiday_calendar(session, payload.company_id, payload.holiday_calendar_id)

    company = (
        await session.execute(
            select(HrCompanies).where(HrCompanies.company_id == payload.company_id).with_for_update()
        )
    ).scalar_one_or_none()
    if company is None:
        raise NotFoundError("Company")
    return await _insert_branch_locked(session, caller, company, payload)


async def close_branch(
    session: AsyncSession, caller: CallerIdentity, branch_id: UUID, closed_on: date
) -> HrBranches:
    """Close a non-Head-Office branch after verifying no active employees remain."""
    branch = await load_branch_for_setup(session, caller, branch_id, for_update=True)
    if branch.is_head_office:
        raise ConflictError(
            "Active Head Office branch cannot be closed.",
            code="HEAD_OFFICE_CLOSURE_FORBIDDEN",
        )
    if branch.opened_on is not None and closed_on < branch.opened_on:
        raise ValidationAppError("closed_on cannot precede branch opened_on date.")

    # Assignments are row-secured by company, so look them up as the branch's company.
    await apply_rls_context(session, company_id=branch.company_id, branch_ids=["*"])
    active_assignment = (
        await session.execute(
            select(HrEmployeeAssignments.assignment_id)
            .where(
                HrEmployeeAssignments.branch_id == branch_id,
                or_(
                    HrEmployeeAssignments.valid_until.is_(None),
                    HrEmployeeAssignments.valid_until >= date.today(),
                ),
            )
            .limit(1)
        )
    ).scalar_one_or_none()
    if active_assignment is not None:
        raise ConflictError(
            "Cannot close a branch that still has active assigned employees.",
            code="BRANCH_HAS_ACTIVE_EMPLOYEES",
        )

    branch.branch_status = "CLOSED"
    branch.closed_on = closed_on
    enqueue_branch_event(session, branch, event_type="BranchChanged")
    await session.commit()
    await session.refresh(branch)
    return branch


async def list_branches(
    session: AsyncSession,
    company_id: UUID,
    *,
    branch_status: str | None = None,
    allowed_branch_ids: tuple[UUID, ...] | None = None,
    limit: int = 100,
    offset: int = 0,
) -> list[HrBranches]:
    """List company branches with deterministic ordering, ABAC filtering, and pagination."""
    stmt = select(HrBranches).where(HrBranches.company_id == company_id)
    if branch_status is not None:
        stmt = stmt.where(HrBranches.branch_status == branch_status)
    if allowed_branch_ids is not None:
        if not allowed_branch_ids:
            return []
        stmt = stmt.where(HrBranches.branch_id.in_(allowed_branch_ids))
    stmt = stmt.order_by(HrBranches.is_head_office.desc(), HrBranches.branch_code.asc())
    return list((await session.execute(stmt.limit(limit).offset(offset))).scalars().all())
