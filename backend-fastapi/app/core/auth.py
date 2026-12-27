"""Caller identity extraction (Microsoft Entra ID JWT + gated local dev/test header)."""

from __future__ import annotations

# @nist ia-2 "Workforce user authentication via Microsoft Entra ID"
# @nist ia-5 "Cryptographic JWT/JWKS token validation"
import inspect
import json
import threading
import time
from dataclasses import dataclass
from typing import Any
from uuid import UUID

import jwt
from fastapi import Header, Request, status

from app.core.config import get_settings
from app.core.crypto import TokenVerificationError, verify_scoped_token
from app.core.errors import AppError, UnauthorizedError

DEFAULT_DEV_COMPANY_ID = UUID("00000000-0000-0000-0000-000000000001")
DEV_SESSION_COOKIE_NAME = "hrms_dev_session"


@dataclass(frozen=True)
class RoleMappingOverride:
    """Approved hr_role_mappings override hydrated from PostgreSQL."""

    role_code: str
    scope_code: str
    allowed_classes: tuple[str, ...]
    denied_classes: tuple[str, ...]
    version_no: int = 1


@dataclass(frozen=True)
class CallerIdentity:
    """Immutable authenticated subject attributes evaluated by the central PDP."""

    user_id: UUID
    company_id: UUID
    roles: tuple[str, ...]
    employee_id: UUID | None = None
    assigned_branch_ids: tuple[UUID, ...] = ()
    department_subtree_ids: tuple[UUID, ...] = ()
    team_ids: tuple[UUID, ...] = ()
    is_active: bool = True
    mfa_verified: bool = False
    explicit_denies: tuple[str, ...] = ()
    role_mapping_overrides: tuple[RoleMappingOverride, ...] = ()


_JWKS_LOCK = threading.Lock()
_JWKS_CLIENTS: dict[tuple[str, int, float], jwt.PyJWKClient] = {}
_JWKS_LAST_REFRESH: dict[str, float] = {}


def clear_jwks_cache() -> None:
    """Clear all cached Entra JWKS clients (used on forced key refresh and tests)."""
    with _JWKS_LOCK:
        _JWKS_CLIENTS.clear()
        _JWKS_LAST_REFRESH.clear()


def _get_jwks_client(jwks_url: str, ttl_seconds: int, cooldown_seconds: float) -> jwt.PyJWKClient:
    key = (jwks_url, max(ttl_seconds, 1), max(cooldown_seconds, 0.0))
    with _JWKS_LOCK:
        client = _JWKS_CLIENTS.get(key)
        if client is None:
            client = jwt.PyJWKClient(
                jwks_url,
                cache_keys=True,
                max_cached_keys=16,
                cache_jwk_set=True,
                lifespan=key[1],
                timeout=5.0,
                cooldown_duration=key[2],
            )
            _JWKS_CLIENTS[key] = client
        return client


def _resolve_signing_key(
    jwks_url: str, token: str, ttl_seconds: int, cooldown_seconds: float
) -> jwt.PyJWK:
    client = _get_jwks_client(jwks_url, ttl_seconds, cooldown_seconds)
    try:
        return client.get_signing_key_from_jwt(token)
    except jwt.PyJWKClientError:
        now = time.monotonic()
        with _JWKS_LOCK:
            last = _JWKS_LAST_REFRESH.get(jwks_url, float("-inf"))
            if now - last < max(cooldown_seconds, 0.0):
                raise
            _JWKS_LAST_REFRESH[jwks_url] = now
            for cached_key in [k for k in _JWKS_CLIENTS if k[0] == jwks_url]:
                _JWKS_CLIENTS.pop(cached_key, None)
        refreshed = _get_jwks_client(jwks_url, ttl_seconds, cooldown_seconds)
        return refreshed.get_signing_key_from_jwt(token)


def _to_uuid_tuple(raw: Any) -> tuple[UUID, ...]:
    if not raw:
        return ()
    return tuple(UUID(str(item)) for item in raw)


def _identity_from_claims(claims: dict[str, Any]) -> CallerIdentity:
    raw_user_id = claims.get("oid") or claims.get("sub") or claims.get("user_id")
    if not raw_user_id:
        raise UnauthorizedError("Token missing subject/user identifier.")
    raw_roles = claims.get("roles") or ()
    if isinstance(raw_roles, str):
        raw_roles = (raw_roles,)
    elif not isinstance(raw_roles, (list, tuple)):
        raise UnauthorizedError("Token roles claim has invalid type.")
    amr = claims.get("amr") or ()
    if not isinstance(amr, (list, tuple)):
        amr = ()
    mfa_claim = bool(claims.get("mfa_verified")) or ("mfa" in amr)
    return CallerIdentity(
        user_id=UUID(str(raw_user_id)),
        company_id=UUID(str(claims.get("company_id") or claims.get("tid") or DEFAULT_DEV_COMPANY_ID)),
        roles=tuple(str(r).upper() for r in raw_roles),
        employee_id=UUID(str(claims["employee_id"])) if claims.get("employee_id") else None,
        assigned_branch_ids=_to_uuid_tuple(claims.get("assigned_branch_ids")),
        department_subtree_ids=_to_uuid_tuple(claims.get("department_subtree_ids")),
        team_ids=_to_uuid_tuple(claims.get("team_ids")),
        is_active=bool(claims.get("is_active", True)),
        mfa_verified=mfa_claim,
        explicit_denies=tuple(str(x) for x in (claims.get("explicit_denies") or ())),
    )


def decode_entra_token(token: str) -> CallerIdentity:
    """Validate an Entra ID RS256 JWT (with JWKS rotation) and extract CallerIdentity."""
    settings = get_settings()
    if not settings.entra_tenant_id or not settings.entra_audience:
        raise UnauthorizedError("Entra ID authentication is not configured.")
    jwks_url = (
        settings.entra_jwks_url.strip()
        or f"https://login.microsoftonline.com/{settings.entra_tenant_id}/discovery/v2.0/keys"
    )
    issuer = (
        settings.entra_issuer.strip()
        or f"https://login.microsoftonline.com/{settings.entra_tenant_id}/v2.0"
    )
    try:
        signing_key = _resolve_signing_key(
            jwks_url,
            token,
            settings.jwks_cache_ttl_seconds,
            settings.jwks_refresh_cooldown_seconds,
        )
        claims = jwt.decode(
            token,
            signing_key.key,
            algorithms=["RS256"],
            audience=settings.entra_audience,
            issuer=issuer,
            options={"require": ["exp", "iss", "aud"]},
        )
    except (jwt.PyJWTError, ValueError) as exc:
        raise UnauthorizedError(f"Invalid bearer token: {exc}") from exc
    return _identity_from_claims(claims)


def resolve_identity_from_headers(
    authorization: str | None,
    x_dev_identity: str | None,
    *,
    dev_cookie: str | None = None,
) -> CallerIdentity:
    """Resolve CallerIdentity from Authorization bearer JWT, dev header, or signed dev cookie."""
    from app.core.security_guards import is_session_token_revoked

    settings = get_settings()
    if authorization and authorization.lower().startswith("bearer "):
        token = authorization.split(" ", 1)[1].strip()
        return decode_entra_token(token)

    if settings.app_env in {"development", "test"}:
        if x_dev_identity:
            try:
                claims = json.loads(x_dev_identity)
                if not isinstance(claims, dict):
                    raise UnauthorizedError("Malformed X-Dev-Identity header.")
                return _identity_from_claims(claims)
            except (json.JSONDecodeError, TypeError, ValueError) as exc:
                raise UnauthorizedError("Malformed X-Dev-Identity header.") from exc
        if dev_cookie:
            if is_session_token_revoked(dev_cookie):
                raise UnauthorizedError("Development session has been revoked.")
            try:
                cookie_claims = verify_scoped_token(dev_cookie, scope="dev-session")
                return _identity_from_claims(cookie_claims)
            except (TokenVerificationError, TypeError, ValueError) as exc:
                raise UnauthorizedError(f"Invalid development session cookie: {exc}") from exc

    raise UnauthorizedError("Missing authentication credentials.")


def _resolve_db_override(request: Request, session_mod: Any) -> Any:
    overrides = getattr(request.app, "dependency_overrides", {})
    override = overrides.get(session_mod.get_db)
    if override is not None:
        return override
    for dep, target in overrides.items():
        if getattr(dep, "__module__", None) == "app.db.session" and getattr(dep, "__name__", None) == "get_db":
            return target
    return None


async def _hydrate_from_request_db(request: Request, base: CallerIdentity) -> CallerIdentity:
    from sqlalchemy.ext.asyncio import AsyncSession

    import app.db.session as session_mod
    from app.core.identity_hydration import hydrate_caller_from_db

    override = _resolve_db_override(request, session_mod)
    if override is not None:
        dep_val: Any = override()
        if inspect.isasyncgen(dep_val):
            try:
                try:
                    sess = await anext(dep_val)
                except StopAsyncIteration as exc:
                    raise AppError(
                        "Database dependency yielded no session.",
                        code="DB_DEPENDENCY_EMPTY",
                        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                    ) from exc
                return await hydrate_caller_from_db(sess, base) if isinstance(sess, AsyncSession) else base
            finally:
                await dep_val.aclose()
        if inspect.isawaitable(dep_val):
            sess = await dep_val
            return await hydrate_caller_from_db(sess, base) if isinstance(sess, AsyncSession) else base
        return await hydrate_caller_from_db(dep_val, base) if isinstance(dep_val, AsyncSession) else base

    if session_mod.AsyncSessionLocal is not None:
        session_maker = session_mod.get_session_maker()
        async with session_maker() as sess:
            return await hydrate_caller_from_db(sess, base)
    return base


async def get_caller_identity(
    request: Request,
    authorization: str | None = Header(default=None),
    x_dev_identity: str | None = Header(default=None, alias="X-Dev-Identity"),
) -> CallerIdentity:
    """Resolve and DB-hydrate authenticated CallerIdentity (fail closed if missing)."""
    dev_cookie = request.cookies.get(DEV_SESSION_COOKIE_NAME)
    base = resolve_identity_from_headers(authorization, x_dev_identity, dev_cookie=dev_cookie)
    identity = await _hydrate_from_request_db(request, base)
    request.state.caller = identity
    return identity
