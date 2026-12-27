"""Submodule B3.1b — Shared office verification, company/branch updates & hierarchy."""

from __future__ import annotations

from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.connectors.protocols import ConnectorBundle, SharedOfficeRecord, SharedOfficeRequest
from app.connectors.registry import get_connectors
from app.core.auth import CallerIdentity
from app.core.errors import ConflictError, ForbiddenError, NotFoundError, ValidationAppError
from app.core.logging import get_correlation_id
from app.models.h1_org import HrBranches, HrCompanies
from app.models.h5_attendance import HrHolidayCalendars
from app.schemas.org import (
    BranchOut,
    BranchUpdate,
    CompanyOut,
    CompanyStructureOut,
    CompanyUpdate,
    SharedOfficeCreate,
    SharedOfficeOut,
)
from app.services.organisation.setup_scope import (
    can_set_up_any_company,
    load_branch_for_setup,
    resolve_setup_company,
)
from app.services.outbox import enqueue_outbox_event

_COMPANY_WIDE_ROLES = frozenset({
    "OVERALL_ADMIN",
    "HR_ADMIN",
    "CEO",
    "COO",
    "CFO",
    "CTO",
    "BOARD_CHAIRPERSON",
    "BOARD_MEMBER",
})
_WILDCARD_ORG_ID = UUID(int=0)


def is_company_wide_directory_viewer(caller: CallerIdentity) -> bool:
    """Return True if caller has company-wide directory visibility vs branch-scoped."""
    return bool(set(caller.roles) & _COMPANY_WIDE_ROLES)


async def load_branch_in_company(
    session: AsyncSession,
    branch_id: UUID,
    company_id: UUID,
    *,
    for_update: bool = False,
    require_active: bool = False,
) -> HrBranches:
    """Fetch a branch verifying company tenant ownership, optionally locking or requiring ACTIVE."""
    stmt = select(HrBranches).where(
        HrBranches.branch_id == branch_id,
        HrBranches.company_id == company_id,
    )
    if for_update:
        stmt = stmt.with_for_update()
    branch = (await session.execute(stmt)).scalar_one_or_none()
    if branch is None:
        raise NotFoundError("Branch")
    if require_active and branch.branch_status != "ACTIVE":
        raise ConflictError(
            "Branch is not active for employee assignments.",
            code="BRANCH_NOT_ACTIVE",
        )
    return branch


def map_org_integrity_error(exc: IntegrityError) -> ConflictError:
    """Map PostgreSQL unique violations on hr_companies / hr_branches to explicit 409 codes."""
    msg = str(getattr(exc, "orig", exc)).lower()
    if "uq_hr_branches_head_office" in msg:
        return ConflictError(
            "Company already has a Head Office branch.",
            code="HEAD_OFFICE_ALREADY_EXISTS",
        )
    if "office_id" in msg:
        return ConflictError(
            "Shared office_id is already mapped to an HRMS branch.",
            code="OFFICE_ALREADY_MAPPED",
        )
    if "branch_code" in msg:
        return ConflictError("Branch code already exists.", code="BRANCH_CODE_EXISTS")
    if "company_code" in msg or "organisation_id" in msg:
        return ConflictError(
            "Company code or shared organisation_id already exists.",
            code="COMPANY_CONFLICT",
        )
    return ConflictError("Operation conflicts with an existing organisation record.")


def enqueue_branch_event(session: AsyncSession, branch: HrBranches, *, event_type: str) -> None:
    """Emit BranchCreated or BranchChanged carrying authoritative shared office_id (BR-007)."""
    payload: dict[str, Any] = {
        "branch_id": branch.branch_id,
        "company_id": branch.company_id,
        "office_id": branch.office_id,
        "branch_code": branch.branch_code,
        "branch_name": branch.branch_name,
        "is_head_office": branch.is_head_office,
        "reporting_pattern": branch.reporting_pattern,
        "branch_status": branch.branch_status,
    }
    if branch.closed_on is not None:
        payload["closed_on"] = branch.closed_on.isoformat()
    enqueue_outbox_event(
        session,
        aggregate_type="BRANCH",
        aggregate_id=branch.branch_id,
        event_type=event_type,
        payload=payload,
    )


async def validate_shared_office_for_branch(
    connectors: ConnectorBundle | None,
    *,
    office_id: UUID,
    expected_organisation_id: UUID | None = None,
) -> SharedOfficeRecord:
    """Verify office_id exists and is ACTIVE in Shared Platform Core before persistence."""
    bundle = connectors or get_connectors()
    record = await bundle.shared_core.get_office(office_id)
    if record is None:
        raise ValidationAppError(
            f"Shared office {office_id} does not exist in Shared Platform Core.",
            code="INVALID_SHARED_OFFICE",
        )
    if record.office_status != "ACTIVE":
        raise ValidationAppError(
            f"Shared office {office_id} is inactive and cannot be linked.",
            code="INVALID_SHARED_OFFICE",
        )
    if (
        expected_organisation_id is not None
        and record.organisation_id != _WILDCARD_ORG_ID
        and record.organisation_id != expected_organisation_id
    ):
        raise ValidationAppError(
            "Shared office belongs to a different organisation than the target company.",
            code="INVALID_SHARED_OFFICE",
        )
    return record


async def validate_company_holiday_calendar(
    session: AsyncSession, company_id: UUID, holiday_calendar_id: UUID | None
) -> None:
    """Verify optional holiday_calendar_id exists and belongs to the same legal company."""
    if holiday_calendar_id is None:
        return
    cal_company = (
        await session.execute(
            select(HrHolidayCalendars.company_id).where(
                HrHolidayCalendars.holiday_calendar_id == holiday_calendar_id
            )
        )
    ).scalar_one_or_none()
    if cal_company is None:
        raise NotFoundError("Holiday calendar")
    if cal_company != company_id:
        raise ValidationAppError(
            "Holiday calendar does not belong to the target company.",
            code="INVALID_HOLIDAY_CALENDAR",
        )


async def get_company(session: AsyncSession, caller: CallerIdentity, company_id: UUID) -> HrCompanies:
    """Fetch a single legal company the caller may read for setup."""
    scoped_id = resolve_setup_company(caller, company_id)
    company = (
        await session.execute(select(HrCompanies).where(HrCompanies.company_id == scoped_id))
    ).scalar_one_or_none()
    if company is None:
        raise NotFoundError("Company")
    return company


async def update_company(
    session: AsyncSession, caller: CallerIdentity, company_id: UUID, payload: CompanyUpdate
) -> HrCompanies:
    """Update company metadata/status, enforcing Head Office existence before ACTIVE transition."""
    scoped_id = resolve_setup_company(caller, company_id)
    company = (
        await session.execute(
            select(HrCompanies).where(HrCompanies.company_id == scoped_id).with_for_update()
        )
    ).scalar_one_or_none()
    if company is None:
        raise NotFoundError("Company")

    if payload.company_status == "ACTIVE":
        has_ho = (
            await session.execute(
                select(HrBranches.branch_id).where(
                    HrBranches.company_id == company.company_id,
                    HrBranches.is_head_office.is_(True),
                )
            )
        ).scalar_one_or_none()
        if has_ho is None:
            raise ConflictError(
                "Assign a Head Office branch before activating the company.",
                code="HEAD_OFFICE_REQUIRED",
            )

    if payload.legal_name is not None:
        company.legal_name = payload.legal_name
    if payload.payroll_currency is not None:
        company.payroll_currency = payload.payroll_currency
    if payload.company_status is not None:
        company.company_status = payload.company_status

    enqueue_outbox_event(
        session,
        aggregate_type="COMPANY",
        aggregate_id=company.company_id,
        event_type="CompanyChanged",
        payload={
            "company_id": company.company_id,
            "organisation_id": company.organisation_id,
            "company_code": company.company_code,
            "company_status": company.company_status,
        },
    )
    await session.commit()
    await session.refresh(company)
    return company


async def get_company_structure(
    session: AsyncSession, caller: CallerIdentity, company_id: UUID
) -> CompanyStructureOut:
    """Return company metadata, single Head Office, and ABAC-filtered branches."""
    company = await get_company(session, caller, company_id)
    stmt = (
        select(HrBranches)
        .where(HrBranches.company_id == company.company_id)
        .order_by(HrBranches.is_head_office.desc(), HrBranches.branch_code.asc())
    )
    all_branches = list((await session.execute(stmt)).scalars().all())
    if not is_company_wide_directory_viewer(caller) and "BRANCH_MANAGER" in caller.roles:
        allowed = set(caller.assigned_branch_ids)
        all_branches = [b for b in all_branches if b.branch_id in allowed]

    head_office = next((BranchOut.model_validate(b) for b in all_branches if b.is_head_office), None)
    regular = [BranchOut.model_validate(b) for b in all_branches if not b.is_head_office]
    return CompanyStructureOut(
        company=CompanyOut.model_validate(company),
        head_office=head_office,
        branches=regular,
        has_head_office=head_office is not None,
        total_branches=(1 if head_office else 0) + len(regular),
    )


async def get_branch(session: AsyncSession, caller: CallerIdentity, branch_id: UUID) -> HrBranches:
    """Retrieve a single branch verifying setup scope and BRANCH ABAC scope."""
    branch = await load_branch_for_setup(session, caller, branch_id)
    if (
        not is_company_wide_directory_viewer(caller)
        and "BRANCH_MANAGER" in caller.roles
        and branch.branch_id not in caller.assigned_branch_ids
    ):
        raise ForbiddenError("Branch is outside assigned manager scope.", code="OUT_OF_SCOPE")
    return branch


async def update_branch(
    session: AsyncSession,
    caller: CallerIdentity,
    branch_id: UUID,
    payload: BranchUpdate,
    *,
    connectors: ConnectorBundle | None = None,
) -> HrBranches:
    """Update branch details without violating Head Office or shared office invariants."""
    branch = await load_branch_for_setup(session, caller, branch_id, for_update=True)
    if branch.branch_status == "CLOSED":
        raise ConflictError("Closed branch cannot be modified.", code="BRANCH_CLOSED")

    if payload.reporting_pattern is not None:
        if branch.is_head_office and payload.reporting_pattern != "HEAD_OFFICE":
            raise ValidationAppError("Head Office branch must use HEAD_OFFICE reporting_pattern.")
        if not branch.is_head_office and payload.reporting_pattern == "HEAD_OFFICE":
            raise ValidationAppError("Non-Head Office branch cannot use HEAD_OFFICE reporting_pattern.")
        branch.reporting_pattern = payload.reporting_pattern

    if payload.branch_status == "ACTIVE" and branch.branch_status == "PLANNED":
        company_org = await session.scalar(
            select(HrCompanies.organisation_id).where(HrCompanies.company_id == branch.company_id)
        )
        await validate_shared_office_for_branch(
            connectors, office_id=branch.office_id, expected_organisation_id=company_org
        )

    if "holiday_calendar_id" in payload.model_fields_set:
        await validate_company_holiday_calendar(session, branch.company_id, payload.holiday_calendar_id)
        branch.holiday_calendar_id = payload.holiday_calendar_id
    if payload.branch_name is not None:
        branch.branch_name = payload.branch_name
    if payload.opened_on is not None:
        branch.opened_on = payload.opened_on
    if payload.branch_status is not None:
        branch.branch_status = payload.branch_status

    enqueue_branch_event(session, branch, event_type="BranchChanged")
    await session.commit()
    await session.refresh(branch)
    return branch


async def list_shared_offices_with_mapping(
    session: AsyncSession,
    caller: CallerIdentity,
    *,
    company_id: UUID | None = None,
    active_only: bool = True,
    connectors: ConnectorBundle | None = None,
) -> list[SharedOfficeOut]:
    """Query Shared Core offices annotated with HRMS branch mapping status."""
    company = await get_company(session, caller, company_id or caller.company_id)
    bundle = connectors or get_connectors()
    offices = await bundle.shared_core.list_offices(
        organisation_id=company.organisation_id, active_only=active_only
    )
    if not offices:
        return []

    mapped_rows = (
        await session.execute(
            select(HrBranches.office_id, HrBranches.branch_id).where(
                HrBranches.office_id.in_([o.office_id for o in offices])
            )
        )
    ).all()
    mapped = {oid: bid for oid, bid in mapped_rows}
    return [
        SharedOfficeOut(
            office_id=o.office_id,
            organisation_id=o.organisation_id,
            office_code=o.office_code,
            office_name=o.office_name,
            office_status=o.office_status,
            parent_office_id=o.parent_office_id,
            is_mapped_in_hrms=o.office_id in mapped,
            mapped_branch_id=mapped.get(o.office_id),
        )
        for o in offices
    ]


async def request_shared_office(
    session: AsyncSession,
    caller: CallerIdentity,
    payload: SharedOfficeCreate,
    *,
    idempotency_key: str | None = None,
    connectors: ConnectorBundle | None = None,
) -> SharedOfficeOut:
    """Request creation of an authoritative office in Shared Platform Core (HR-FSD-001)."""
    company_id = (
        await session.execute(
            select(HrCompanies.company_id).where(HrCompanies.organisation_id == payload.organisation_id)
        )
    ).scalar_one_or_none()
    if company_id is None or (company_id != caller.company_id and not can_set_up_any_company(caller)):
        raise ForbiddenError("Target organisation_id does not match caller company.", code="TENANT_MISMATCH")
    bundle = connectors or get_connectors()
    rec = await bundle.shared_core.request_office(
        SharedOfficeRequest(
            organisation_id=payload.organisation_id,
            office_code=payload.office_code.strip().upper(),
            office_name=payload.office_name.strip(),
            parent_office_id=payload.parent_office_id,
            correlation_id=get_correlation_id(),
            idempotency_key=idempotency_key or str(uuid4()),
        )
    )
    return SharedOfficeOut(
        office_id=rec.office_id,
        organisation_id=rec.organisation_id,
        office_code=rec.office_code,
        office_name=rec.office_name,
        office_status=rec.office_status,
        parent_office_id=rec.parent_office_id,
        is_mapped_in_hrms=False,
        mapped_branch_id=None,
    )
