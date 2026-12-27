"""Shared identity uniqueness and safe query helpers for employee and talent services."""

from __future__ import annotations

from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ConflictError
from app.models.h2_employees import HrEmployees


def escape_like_pattern(raw: str) -> str:
    """Escape SQL LIKE wildcards so search strings match literally."""
    return raw.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


async def assert_unique_employee_identity(
    session: AsyncSession,
    *,
    company_id: UUID,
    employee_number: str,
    user_id: UUID | None,
) -> None:
    """Ensure employee_number and active shared user_id are unique within a company."""
    dup_emp_no = (
        await session.execute(
            select(HrEmployees.employee_id).where(
                HrEmployees.company_id == company_id,
                HrEmployees.employee_number == employee_number,
            )
        )
    ).scalar_one_or_none()
    if dup_emp_no is not None:
        raise ConflictError("Employee number already exists in this company.")

    if user_id is None:
        return
    dup_user = (
        await session.execute(
            select(HrEmployees.employee_id).where(
                HrEmployees.company_id == company_id,
                HrEmployees.user_id == user_id,
                HrEmployees.employee_status != "SEPARATED",
            )
        )
    ).scalar_one_or_none()
    if dup_user is not None:
        raise ConflictError("Shared user_id is already linked to an active employee in this company.")
