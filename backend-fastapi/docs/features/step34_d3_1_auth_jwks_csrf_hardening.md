# Step 34 (`D3.1`): Production Auth Hardening, JWKS Key Rotation, Startup Security Guard & CSRF Parity

## Scope & Requirements
- **Module:** `D3` (Production Hardening, Real Storage & Observability) — **Phase `D3.1`**
- **NIST Controls:** `@nist ia-2` (Entra ID authentication), `@nist ia-5` (Cryptographic RS256/JWKS key rotation & HMAC-SHA256 CSRF verification), `@nist ac-3` (CSRF & dev-bypass denial), `@nist sc-8` (TLS/HSTS transport security & HTTPS JWKS enforcement), `@nist sc-13` (Field encryption key validation).
- **Files Covered:**
  - `backend-fastapi/app/core/config.py`
  - `backend-fastapi/app/core/crypto.py`
  - `backend-fastapi/app/core/auth.py`
  - `backend-fastapi/app/core/security_guards.py`
  - `backend-fastapi/app/main.py`
  - `backend-fastapi/tests/test_d3_1_auth_jwks_csrf_hardening.py`

## Verification Checklist
- [x] Configurable Entra JWKS URL / issuer overrides & thread-safe TTL-cached JWKS resolver with automatic key-rotation (`kid` miss) refresh retry and `clear_jwks_cache()`.
- [x] Production startup fail-closed guard (`validate_production_security`) validating encryption key, HTTPS JWKS URI, and OIDC pairing on `create_app()`.
- [x] Cookie-session CSRF middleware (`X-CSRF-Token` verified via HMAC `scope="csrf"` bound to `user_id`) returning `403 CSRF_INVALID` (`Security token` message matching frontend retry).
- [x] Security response headers (`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Cross-Origin-Opener-Policy: same-origin`, `Cache-Control: no-store`, and `Strict-Transport-Security` outside dev/test).
- [x] Full backend gates pass (`check_coding_standards.py`, `ruff`, `mypy`, `pytest`).
