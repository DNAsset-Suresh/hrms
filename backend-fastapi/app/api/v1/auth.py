"""Authentication session, /auth/me hydration, and gated dev-persona switcher routes."""

from __future__ import annotations

from fastapi import APIRouter, Depends, Query, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import DEV_SESSION_COOKIE_NAME, CallerIdentity, get_caller_identity
from app.core.config import get_settings
from app.core.security_guards import revoke_session_token
from app.db.session import get_db
from app.schemas.auth import AuthMeOut, DevPersonaOption, DevSessionCreateRequest, LogoutOut
from app.services.auth_session import (
    SESSION_TTL_SECONDS,
    build_auth_me,
    issue_dev_session_cookie,
    list_dev_personas,
)

router = APIRouter(prefix="/auth", tags=["auth"])


@router.get("/me", response_model=AuthMeOut)
async def get_auth_me_route(
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
) -> AuthMeOut:
    """Return authenticated, DB-hydrated caller identity, permissions, and CSRF token."""
    return await build_auth_me(session, caller)


@router.get("/dev-personas", response_model=list[DevPersonaOption])
async def list_dev_personas_route(
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    session: AsyncSession = Depends(get_db),
) -> list[DevPersonaOption]:
    """List seeded dev employees/board personas (strictly gated to development/test)."""
    return await list_dev_personas(session, limit=limit, offset=offset)


@router.post("/dev-session", response_model=AuthMeOut)
async def create_dev_session_route(
    payload: DevSessionCreateRequest,
    response: Response,
    session: AsyncSession = Depends(get_db),
) -> AuthMeOut:
    """Issue a signed HttpOnly dev-session cookie in development/test mode."""
    cookie_val, me = await issue_dev_session_cookie(session, payload)
    response.set_cookie(
        key=DEV_SESSION_COOKIE_NAME,
        value=cookie_val,
        httponly=True,
        secure=get_settings().app_env not in {"development", "test"},
        samesite="lax",
        max_age=SESSION_TTL_SECONDS,
        path="/",
    )
    return me


@router.post("/logout", response_model=LogoutOut)
async def logout_route(request: Request, response: Response) -> LogoutOut:
    """Revoke any active development session cookie server-side and clear browser cookie."""
    revoke_session_token(request.cookies.get(DEV_SESSION_COOKIE_NAME), ttl_seconds=SESSION_TTL_SECONDS)
    response.delete_cookie(key=DEV_SESSION_COOKIE_NAME, path="/")
    return LogoutOut(logged_out=True)
