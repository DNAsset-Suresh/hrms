"""TDD suite for Phase D3.1: JWKS key rotation, startup security guard, CSRF & security headers."""

from __future__ import annotations

import json
import threading
from collections.abc import AsyncGenerator, Iterator
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import clear_jwks_cache, decode_entra_token
from app.core.config import Settings, get_settings
from app.core.crypto import sign_scoped_token
from app.core.errors import UnauthorizedError
from app.core.security_guards import validate_production_security
from app.db.session import get_db
from app.main import create_app

_VALID_AES_KEY_B64 = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="


def _generate_rsa_jwk(kid: str) -> tuple[rsa.RSAPrivateKey, dict[str, object]]:
    priv = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    pub_jwk = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(priv.public_key()))
    pub_jwk["kid"] = kid
    pub_jwk["use"] = "sig"
    pub_jwk["alg"] = "RS256"
    return priv, pub_jwk


@contextmanager
def _mock_jwks_server(initial_keys: list[dict[str, object]]) -> Iterator[tuple[str, list[dict[str, object]]]]:
    state: dict[str, list[dict[str, object]]] = {"keys": list(initial_keys)}

    class _Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            body = json.dumps({"keys": state["keys"]}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, format: str, *args: object) -> None:
            return

    server = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        port = server.server_address[1]
        yield f"http://127.0.0.1:{port}/keys", state["keys"]
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)


def _issue_rs256_jwt(
    private_key: rsa.RSAPrivateKey,
    *,
    kid: str,
    issuer: str,
    audience: str,
    exp_delta: timedelta = timedelta(minutes=10),
    oid: str | None = None,
    tid: str | None = None,
) -> str:
    now = datetime.now(UTC)
    payload = {
        "oid": oid or str(uuid4()),
        "tid": tid or str(uuid4()),
        "roles": ["HR_ADMIN"],
        "iss": issuer,
        "aud": audience,
        "iat": int(now.timestamp()),
        "exp": int((now + exp_delta).timestamp()),
        "amr": ["pwd", "mfa"],
    }
    return jwt.encode(payload, private_key, algorithm="RS256", headers={"kid": kid})


def test_entra_jwks_verification_key_rotation_and_rejection(monkeypatch: pytest.MonkeyPatch) -> None:
    priv_v1, jwk_v1 = _generate_rsa_jwk("kid-v1")
    priv_v2, jwk_v2 = _generate_rsa_jwk("kid-v2")
    issuer = "https://login.microsoftonline.com/tenant-test/v2.0"
    audience = "api://btp-hrms-test"
    uid = str(uuid4())
    cid = str(uuid4())

    with _mock_jwks_server([jwk_v1]) as (jwks_url, live_keys):
        monkeypatch.setenv("ENTRA_TENANT_ID", "tenant-test")
        monkeypatch.setenv("ENTRA_AUDIENCE", audience)
        monkeypatch.setenv("ENTRA_ISSUER", issuer)
        monkeypatch.setenv("ENTRA_JWKS_URL", jwks_url)
        monkeypatch.setenv("JWKS_REFRESH_COOLDOWN_SECONDS", "0")
        get_settings.cache_clear()
        clear_jwks_cache()
        try:
            tok_v1 = _issue_rs256_jwt(priv_v1, kid="kid-v1", issuer=issuer, audience=audience, oid=uid, tid=cid)
            caller_v1 = decode_entra_token(tok_v1)
            assert str(caller_v1.user_id) == uid
            assert str(caller_v1.company_id) == cid
            assert caller_v1.mfa_verified is True

            # Simulate Entra signing key rotation without restarting the process.
            live_keys[:] = [jwk_v2]
            tok_v2 = _issue_rs256_jwt(priv_v2, kid="kid-v2", issuer=issuer, audience=audience, oid=uid, tid=cid)
            caller_v2 = decode_entra_token(tok_v2)
            assert str(caller_v2.user_id) == uid

            # Wrong audience, expired token, unknown kid, and HS256 alg confusion must all fail closed.
            bad_aud = _issue_rs256_jwt(priv_v2, kid="kid-v2", issuer=issuer, audience="api://wrong")
            with pytest.raises(UnauthorizedError):
                decode_entra_token(bad_aud)

            expired = _issue_rs256_jwt(
                priv_v2, kid="kid-v2", issuer=issuer, audience=audience, exp_delta=timedelta(minutes=-5)
            )
            with pytest.raises(UnauthorizedError):
                decode_entra_token(expired)

            unknown_kid = _issue_rs256_jwt(priv_v2, kid="kid-missing", issuer=issuer, audience=audience)
            with pytest.raises(UnauthorizedError):
                decode_entra_token(unknown_kid)

            hs256_forged = jwt.encode(
                {"oid": uid, "tid": cid, "iss": issuer, "aud": audience},
                "attacker-secret-32-bytes-minimum!",
                algorithm="HS256",
                headers={"kid": "kid-v2"},
            )
            with pytest.raises(UnauthorizedError):
                decode_entra_token(hs256_forged)
        finally:
            clear_jwks_cache()
            get_settings.cache_clear()


def test_production_startup_security_guard_fails_closed(monkeypatch: pytest.MonkeyPatch) -> None:
    # Missing encryption key in production -> create_app fails closed.
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("HRMS_FIELD_ENCRYPTION_KEY", "")
    get_settings.cache_clear()
    try:
        with pytest.raises(RuntimeError, match="HRMS_FIELD_ENCRYPTION_KEY"):
            create_app("api")
    finally:
        monkeypatch.delenv("HRMS_FIELD_ENCRYPTION_KEY", raising=False)
        monkeypatch.delenv("APP_ENV", raising=False)
        get_settings.cache_clear()

    # Invalid base64 key in production -> fails closed.
    bad_key = Settings(app_env="production", hrms_field_encryption_key="not-valid-base64!")
    with pytest.raises(RuntimeError, match="HRMS_FIELD_ENCRYPTION_KEY"):
        validate_production_security(bad_key)

    # Partial OIDC configuration or insecure http JWKS URI outside dev/test -> fail closed.
    partial_oidc = Settings(
        app_env="production",
        hrms_field_encryption_key=_VALID_AES_KEY_B64,
        entra_tenant_id="tenant-1",
        entra_audience="",
    )
    with pytest.raises(RuntimeError, match="ENTRA_TENANT_ID and ENTRA_AUDIENCE"):
        validate_production_security(partial_oidc)

    insecure_jwks = Settings(
        app_env="production",
        hrms_field_encryption_key=_VALID_AES_KEY_B64,
        entra_tenant_id="tenant-1",
        entra_audience="api://hrms",
        entra_jwks_url="http://insecure.example.com/keys",
    )
    with pytest.raises(RuntimeError, match="https://"):
        validate_production_security(insecure_jwks)

    # Strict OIDC requirement rejects missing tenant/audience in production.
    missing_oidc = Settings(
        app_env="production",
        hrms_field_encryption_key=_VALID_AES_KEY_B64,
    )
    with pytest.raises(RuntimeError, match="ENTRA_TENANT_ID and ENTRA_AUDIENCE"):
        validate_production_security(missing_oidc, require_oidc=True)

    # Valid production security configuration passes cleanly.
    valid_prod = Settings(
        app_env="production",
        hrms_field_encryption_key=_VALID_AES_KEY_B64,
        entra_tenant_id="tenant-1",
        entra_audience="api://hrms",
        entra_jwks_url="https://login.microsoftonline.com/tenant-1/discovery/v2.0/keys",
    )
    validate_production_security(valid_prod, require_oidc=True)


def test_cookie_csrf_enforcement_and_security_headers(
    tmp_path: object, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("LOCAL_UPLOAD_DIR", str(tmp_path))
    get_settings.cache_clear()
    app = create_app("api")
    uid, cid = uuid4(), uuid4()

    fake_emp = SimpleNamespace(
        employee_id=uuid4(),
        employee_number="EMP-0001",
        first_name="Asha",
        last_name="Rao",
        employee_status="ACTIVE",
        company_id=cid,
        user_id=uid,
        work_email="asha@btp.local",
        personal_email=None,
    )
    fake_session = MagicMock()
    fake_session.execute = AsyncMock(
        side_effect=[
            # hydrate employee lookup in dev-session or request
            MagicMock(scalar_one_or_none=lambda: None),
            MagicMock(scalar_one_or_none=lambda: None),
            MagicMock(scalar_one=lambda: 0),
        ]
    )
    fake_session.add = MagicMock()
    fake_session.flush = AsyncMock()
    fake_session.commit = AsyncMock()

    async def _fake_db() -> AsyncGenerator[AsyncSession, None]:
        yield fake_session

    app.dependency_overrides[get_db] = _fake_db
    try:
        client = TestClient(app, raise_server_exceptions=False)
        session_resp = client.post(
            "/api/v1/auth/dev-session",
            json={
                "user_id": str(uid),
                "company_id": str(cid),
                "employee_id": str(fake_emp.employee_id),
                "roles": ["HR_ADMIN"],
            },
        )
        assert session_resp.status_code == 200
        assert session_resp.headers["X-Content-Type-Options"] == "nosniff"
        assert session_resp.headers["X-Frame-Options"] == "DENY"
        assert session_resp.headers["Referrer-Policy"] == "no-referrer"
        assert session_resp.headers["Cache-Control"] == "no-store"
        csrf_token = session_resp.json()["csrf_token"]
        assert csrf_token

        # 1) Cookie-authenticated POST without X-CSRF-Token -> 403 CSRF_INVALID
        no_csrf = client.post(
            "/api/v1/files/upload-url",
            json={"purpose": "document", "filename": "doc.pdf", "contentType": "application/pdf", "size": 5},
        )
        assert no_csrf.status_code == 403
        assert no_csrf.json()["error"]["code"] == "CSRF_INVALID"
        assert "Security token" in no_csrf.json()["error"]["message"]

        # 2) Cookie-authenticated POST with CSRF bound to another user -> 403 CSRF_INVALID
        wrong_user_csrf = sign_scoped_token({"user_id": str(uuid4())}, scope="csrf", ttl_seconds=60)
        bad_csrf = client.post(
            "/api/v1/files/upload-url",
            json={"purpose": "document", "filename": "doc.pdf", "contentType": "application/pdf", "size": 5},
            headers={"X-CSRF-Token": wrong_user_csrf},
        )
        assert bad_csrf.status_code == 403
        assert bad_csrf.json()["error"]["code"] == "CSRF_INVALID"

        # 3) Cookie-authenticated POST with valid CSRF succeeds
        fake_session.execute = AsyncMock(return_value=MagicMock(scalar_one_or_none=lambda: None))
        ok_csrf = client.post(
            "/api/v1/files/upload-url",
            json={"purpose": "document", "filename": "doc.pdf", "contentType": "application/pdf", "size": 5},
            headers={"X-CSRF-Token": csrf_token},
        )
        assert ok_csrf.status_code == 201

        # 4) Production response adds Strict-Transport-Security and rejects X-Dev-Identity
        monkeypatch.setenv("APP_ENV", "production")
        monkeypatch.setenv("HRMS_FIELD_ENCRYPTION_KEY", _VALID_AES_KEY_B64)
        get_settings.cache_clear()
        prod_client = TestClient(create_app("api"), raise_server_exceptions=False)
        health = prod_client.get("/health")
        assert health.status_code == 200
        assert "max-age=" in health.headers["Strict-Transport-Security"]
        assert (
            prod_client.get(
                "/api/v1/auth/me",
                headers={"X-Dev-Identity": json.dumps({"user_id": str(uid), "company_id": str(cid), "roles": ["HR_ADMIN"]})},
            ).status_code
            == 401
        )
    finally:
        app.dependency_overrides.clear()
        monkeypatch.delenv("LOCAL_UPLOAD_DIR", raising=False)
        monkeypatch.delenv("APP_ENV", raising=False)
        monkeypatch.delenv("HRMS_FIELD_ENCRYPTION_KEY", raising=False)
        get_settings.cache_clear()
