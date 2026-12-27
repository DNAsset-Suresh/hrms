# Step 40 (`Audit A1.2`): Auth, Session Revocation, CSRF Parity & Edge-Case Payload Audit

## Audit Findings & Scope (`2026-12-27`)
- **Defect 1 (Fixed in A1.2 — Medium/High):** `resolve_identity_from_headers` allowed non-dict JSON (`[1,2]`) or non-UUID / non-iterable claim values inside `X-Dev-Identity` to raise unhandled `ValueError` / `AttributeError` (`500 INTERNAL_ERROR`) instead of `401 UNAUTHORIZED`.
- **Defect 2 (Fixed in A1.2 — High):** Replaying a captured `hrms_dev_session` cookie after `POST /api/v1/auth/logout` remained accepted for the full 12-hour TTL. Added server-side TTL-bounded session digest revocation (`revoke_session_token` / `is_session_token_revoked`) invoked on logout.
- **Defect 3 (Fixed in A1.2 — Medium):** Non-binary JSON routes lacked a request body size limit, leaving FastAPI vulnerable to oversized JSON DoS. Added `max_request_body_bytes` (`1 MiB` default, exempting `PUT /api/v1/files/*/content` binary uploads) returning structured `413 PAYLOAD_TOO_LARGE`.
- **Verified Boundaries:** Malformed JSON `422`, disallowed HTTP method `405`, mid-session separated employee lockout `403`, cookie CSRF mismatch `403 CSRF_INVALID`, production startup guard fail-closed, and zero stack-trace leakage.

## Verification Checklist
- [x] Malformed/non-dict/bad-UUID `X-Dev-Identity` returns `401 UNAUTHORIZED` (`never 500`).
- [x] `POST /api/v1/auth/logout` revokes active session cookie server-side; replaying it returns `401 UNAUTHORIZED`.
- [x] Oversized JSON request body (`> max_request_body_bytes`) returns `413 PAYLOAD_TOO_LARGE`, while `/api/v1/files/*/content` supports up to `10 MiB`.
- [x] Malformed JSON returns `422`, disallowed methods return `405`, separated users fail `403`.
- [x] Full backend gates pass (`check_coding_standards.py`, `ruff`, `mypy`, `pytest`) + `docs/PROJECT_CONTEXT.md` + `ADR-0014`.
