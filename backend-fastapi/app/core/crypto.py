"""Field-level BYTEA AES-256-GCM encryption, SHA-256 hashing, and identifier masking."""

from __future__ import annotations

# @nist sc-13 "Cryptographic protection for statutory & compensation fields at rest"
import base64
import binascii
import hashlib
import hmac
import json
import os
import time
from typing import Any

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from app.core.config import get_settings

_NONCE_BYTES = 12


def _resolve_key_bytes(key_b64: str | None = None, *, app_env: str | None = None) -> bytes:
    settings = get_settings()
    active_env = app_env if app_env is not None else settings.app_env
    raw = (key_b64 if key_b64 is not None else settings.hrms_field_encryption_key).strip()
    if raw:
        try:
            key = base64.b64decode(raw, validate=True)
        except (binascii.Error, ValueError) as exc:
            raise ValueError("HRMS_FIELD_ENCRYPTION_KEY is not valid base64.") from exc
        if len(key) != 32:
            raise ValueError("HRMS_FIELD_ENCRYPTION_KEY must decode to exactly 32 bytes (AES-256).")
        return key
    if active_env not in {"development", "test"}:
        raise RuntimeError("HRMS_FIELD_ENCRYPTION_KEY is required outside development/test.")
    # Deterministic local-only fallback key so dev/test never hardcodes a real secret.
    return hashlib.sha256(b"btp-hrms-local-dev-only-key").digest()


def validate_field_encryption_key(key_b64: str | None = None, *, app_env: str | None = None) -> None:
    """Validate that the configured field encryption key resolves to 32 bytes (fails closed in prod)."""
    _resolve_key_bytes(key_b64, app_env=app_env)


def encrypt_field(plaintext: str, *, key_b64: str | None = None) -> bytes:
    """Encrypt a UTF-8 field value into BYTEA (12-byte nonce || AES-GCM ciphertext+tag)."""
    key = _resolve_key_bytes(key_b64)
    nonce = os.urandom(_NONCE_BYTES)
    ciphertext = AESGCM(key).encrypt(nonce, plaintext.encode("utf-8"), None)
    return nonce + ciphertext


def decrypt_field(blob: bytes, *, key_b64: str | None = None) -> str:
    """Decrypt a BYTEA encrypted field produced by encrypt_field."""
    if len(blob) <= _NONCE_BYTES:
        raise ValueError("Encrypted payload is malformed or truncated.")
    key = _resolve_key_bytes(key_b64)
    nonce = blob[:_NONCE_BYTES]
    ciphertext = blob[_NONCE_BYTES:]
    plaintext_bytes = AESGCM(key).decrypt(nonce, ciphertext, None)
    return plaintext_bytes.decode("utf-8")


def sha256_hash(value: str) -> str:
    """Compute canonical uppercase-trimmed SHA-256 hex digest (CHAR(64)) for duplicate checks."""
    normalized = value.strip().upper().encode("utf-8")
    return hashlib.sha256(normalized).hexdigest()


def mask_identifier(value: str | None, *, visible_suffix: int = 4) -> str:
    """Mask statutory or bank identifiers, leaving only the trailing characters visible."""
    if not value:
        return ""
    cleaned = value.strip()
    if len(cleaned) <= visible_suffix:
        return "X" * len(cleaned)
    return ("X" * (len(cleaned) - visible_suffix)) + cleaned[-visible_suffix:]


class TokenVerificationError(ValueError):
    """Raised when a signed HMAC token is malformed, expired, or has wrong scope."""


def _derive_hmac_key(scope: str) -> bytes:
    return hmac.new(_resolve_key_bytes(), scope.encode("utf-8"), hashlib.sha256).digest()


# @nist ia-5 "HMAC-SHA256 scoped short-lived token signing for dev sessions and file URLs"
def sign_scoped_token(payload: dict[str, Any], *, scope: str, ttl_seconds: int = 300) -> str:
    """Sign a compact base64url JSON payload with expiry and domain-separated scope."""
    envelope = dict(payload)
    envelope["exp"] = int(time.time()) + ttl_seconds
    raw_json = json.dumps(envelope, sort_keys=True, separators=(",", ":")).encode("utf-8")
    body_b64 = base64.urlsafe_b64encode(raw_json).decode("ascii").rstrip("=")
    sig = hmac.new(_derive_hmac_key(scope), body_b64.encode("ascii"), hashlib.sha256).digest()
    sig_b64 = base64.urlsafe_b64encode(sig).decode("ascii").rstrip("=")
    return f"{body_b64}.{sig_b64}"


def verify_scoped_token(token: str, *, scope: str) -> dict[str, Any]:
    """Verify HMAC signature and expiry of a scoped token, returning its claims."""
    if not token or "." not in token:
        raise TokenVerificationError("Malformed token.")
    body_b64, sig_b64 = token.split(".", 1)
    expected_sig = hmac.new(_derive_hmac_key(scope), body_b64.encode("ascii"), hashlib.sha256).digest()
    expected_b64 = base64.urlsafe_b64encode(expected_sig).decode("ascii").rstrip("=")
    if not hmac.compare_digest(sig_b64, expected_b64):
        raise TokenVerificationError("Invalid token signature.")
    padded = body_b64 + "=" * (-len(body_b64) % 4)
    try:
        data: dict[str, Any] = json.loads(base64.urlsafe_b64decode(padded))
    except (ValueError, json.JSONDecodeError) as exc:
        raise TokenVerificationError("Corrupt token payload.") from exc
    if int(data.get("exp", 0)) < int(time.time()):
        raise TokenVerificationError("Token expired.")
    return data
