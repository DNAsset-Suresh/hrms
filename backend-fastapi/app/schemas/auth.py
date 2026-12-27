"""Pydantic v2 schemas for authentication, session hydration, and dev personas."""

from __future__ import annotations

from uuid import UUID

from pydantic import BaseModel, Field


class AuthEmployeeSummary(BaseModel):
    employee_id: UUID
    employee_number: str
    full_name: str
    department_name: str | None
    designation_title: str | None
    employee_status: str
    branch_id: UUID | None


class AuthMeOut(BaseModel):
    user_id: UUID
    company_id: UUID
    employee_id: UUID | None
    display_name: str
    roles: list[str]
    permissions: list[str]
    allowed_classes: list[str]
    explicit_denies: list[str]
    assigned_branch_ids: list[UUID]
    department_subtree_ids: list[UUID]
    team_ids: list[UUID]
    is_active: bool
    mfa_verified: bool
    direct_reports: int
    csrf_token: str
    employee: AuthEmployeeSummary | None


class DevPersonaOption(BaseModel):
    user_id: UUID
    company_id: UUID
    employee_id: UUID | None
    employee_number: str | None
    display_name: str
    designation_title: str | None
    roles: list[str]
    assigned_branch_ids: list[UUID]


class DevSessionCreateRequest(BaseModel):
    user_id: UUID
    company_id: UUID | None = None
    roles: list[str] = Field(min_length=1, max_length=5)
    mfa_verified: bool = False


class LogoutOut(BaseModel):
    logged_out: bool = True
