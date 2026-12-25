"""Caller identity extraction (Microsoft Entra ID JWT + gated local dev/test header)."""

from __future__ import annotations

# @nist ia-2 "Workforce user authentication via Microsoft Entra ID"
# @nist ia-5 "Cryptographic JWT/JWKS token validation"
import json
from dataclasses import dataclass
from functools import lru_cache
from typing import Any
from uuid import UUID

import jwt
from fastapi import Header, Request

from app.core.config import get_settings
from app.core.errors import UnauthorizedError

DEFAULT_DEV_COMPANY_ID = UUID("00000000-0000-0000-0000-000000000001")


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


@lru_cache(maxsize=2)
def _jwks_client(jwks_url: str) -> jwt.PyJWKClient:
    return jwt.PyJWKClient(jwks_url)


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
    amr = claims.get("amr") or ()
    mfa_claim = bool(claims.get("mfa_verified")) or ("mfa" in amr)
    return CallerIdentity(
        user_id=UUID(str(raw_user_id)),
        company_id=UUID(str(claims.get("company_id") or DEFAULT_DEV_COMPANY_ID)),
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
    """Validate an Entra ID RS256 JWT and extract CallerIdentity."""
    settings = get_settings()
    if not settings.entra_tenant_id or not settings.entra_audience:
        raise UnauthorizedError("Entra ID authentication is not configured.")
    jwks_url = f"https://login.microsoftonline.com/{settings.entra_tenant_id}/discovery/v2.0/keys"
    issuer = f"https://login.microsoftonline.com/{settings.entra_tenant_id}/v2.0"
    try:
        signing_key = _jwks_client(jwks_url).get_signing_key_from_jwt(token)
        claims = jwt.decode(
            token,
            signing_key.key,
            algorithms=["RS256"],
            audience=settings.entra_audience,
            issuer=issuer,
        )
    except (jwt.PyJWTError, ValueError) as exc:
        raise UnauthorizedError(f"Invalid bearer token: {exc}") from exc
    return _identity_from_claims(claims)


def resolve_identity_from_headers(
    authorization: str | None,
    x_dev_identity: str | None,
) -> CallerIdentity:
    """Resolve CallerIdentity from Authorization bearer JWT or gated local dev header."""
    settings = get_settings()
    if authorization and authorization.lower().startswith("bearer "):
        token = authorization.split(" ", 1)[1].strip()
        return decode_entra_token(token)

    if x_dev_identity and settings.app_env in {"development", "test"}:
        try:
            claims = json.loads(x_dev_identity)
        except (json.JSONDecodeError, TypeError) as exc:
            raise UnauthorizedError("Malformed X-Dev-Identity header.") from exc
        return _identity_from_claims(claims)

    raise UnauthorizedError("Missing authentication credentials.")


async def get_caller_identity(
    request: Request,
    authorization: str | None = Header(default=None),
    x_dev_identity: str | None = Header(default=None, alias="X-Dev-Identity"),
) -> CallerIdentity:
    """Resolve authenticated CallerIdentity for FastAPI routes (fail closed if missing)."""
    identity = resolve_identity_from_headers(authorization, x_dev_identity)
    request.state.caller = identity
    return identity
