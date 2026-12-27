"""Production fail-closed startup validation, HTTP security headers, and cookie CSRF guard."""

from __future__ import annotations

# @nist ac-3 "Enforce CSRF validation and production bypass denial"
# @nist ia-5 "Cryptographic verification of CSRF tokens bound to active session"
# @nist sc-8 "Transport security headers (HSTS, nosniff, frame denial, HTTPS JWKS)"
# @nist sc-13 "Startup validation of cryptographic field encryption key"
import hmac

from fastapi import Request, Response
from fastapi.responses import JSONResponse

from app.core.auth import DEV_SESSION_COOKIE_NAME
from app.core.config import Settings
from app.core.crypto import TokenVerificationError, validate_field_encryption_key, verify_scoped_token
from app.core.logging import get_correlation_id

_DEV_ENVIRONMENTS = frozenset({"development", "test"})
_MUTATING_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})
_CSRF_EXEMPT_PATHS = frozenset({
    "/api/v1/auth/dev-session",
    "/api/v1/auth/logout",
    "/api/v1/auth/login",
})
_COOKIE_MAX_AGE_SECONDS = 43200


def validate_production_security(settings: Settings, *, require_oidc: bool | None = None) -> None:
    """Fail closed at startup when non-dev environments have missing or insecure auth/crypto settings."""
    if settings.app_env in _DEV_ENVIRONMENTS:
        return

    try:
        validate_field_encryption_key(
            settings.hrms_field_encryption_key, app_env=settings.app_env
        )
    except ValueError as exc:
        raise RuntimeError(str(exc)) from exc

    has_tenant = bool(settings.entra_tenant_id.strip())
    has_audience = bool(settings.entra_audience.strip())
    strict_oidc = settings.require_oidc_in_prod if require_oidc is None else require_oidc
    if has_tenant != has_audience or (strict_oidc and (not has_tenant or not has_audience)):
        raise RuntimeError(
            "Both ENTRA_TENANT_ID and ENTRA_AUDIENCE must be configured outside development/test."
        )

    for uri_label, uri_value in (
        ("ENTRA_JWKS_URL", settings.entra_jwks_url),
        ("ENTRA_ISSUER", settings.entra_issuer),
    ):
        cleaned = uri_value.strip()
        if cleaned and not cleaned.startswith("https://"):
            raise RuntimeError(f"{uri_label} must use https:// outside development/test.")


def apply_security_headers(response: Response, corr_id: str, settings: Settings) -> None:
    """Attach correlation ID and defense-in-depth browser security headers."""
    response.headers["X-Correlation-ID"] = corr_id or get_correlation_id()
    response.headers["Cache-Control"] = "no-store"
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["Cross-Origin-Opener-Policy"] = "same-origin"
    if settings.app_env not in _DEV_ENVIRONMENTS:
        response.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"


def _csrf_error_response() -> JSONResponse:
    return JSONResponse(
        status_code=403,
        content={
            "error": {
                "code": "CSRF_INVALID",
                "message": "Missing or invalid Security token (CSRF).",
                "correlation_id": get_correlation_id(),
            }
        },
    )


def validate_cookie_csrf_request(request: Request, settings: Settings) -> JSONResponse | None:
    """Require valid signed X-CSRF-Token on mutating API calls authenticated via session cookie."""
    if request.method.upper() not in _MUTATING_METHODS:
        return None
    path = request.url.path
    if not path.startswith("/api/") or path in _CSRF_EXEMPT_PATHS:
        return None

    auth_header = request.headers.get("Authorization", "")
    if auth_header.lower().startswith("bearer "):
        return None
    if settings.app_env in _DEV_ENVIRONMENTS and request.headers.get("X-Dev-Identity"):
        return None

    dev_cookie = request.cookies.get(DEV_SESSION_COOKIE_NAME)
    if not dev_cookie or settings.app_env not in _DEV_ENVIRONMENTS:
        return None

    try:
        cookie_claims = verify_scoped_token(dev_cookie, scope="dev-session")
    except TokenVerificationError:
        # Let downstream auth dependency raise HTTP 401 for tampered/expired session cookies.
        return None

    csrf_header = request.headers.get("X-CSRF-Token")
    if not csrf_header:
        return _csrf_error_response()
    try:
        csrf_claims = verify_scoped_token(csrf_header, scope="csrf")
    except TokenVerificationError:
        return _csrf_error_response()

    expected_uid = str(cookie_claims.get("user_id", ""))
    csrf_uid = str(csrf_claims.get("user_id", ""))
    if not expected_uid or not hmac.compare_digest(csrf_uid, expected_uid):
        return _csrf_error_response()
    if int(csrf_claims.get("exp", 0)) - int(cookie_claims.get("exp", 0)) > _COOKIE_MAX_AGE_SECONDS:
        return _csrf_error_response()
    return None
