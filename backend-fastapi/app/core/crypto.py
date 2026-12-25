"""Field-level BYTEA AES-256-GCM encryption, SHA-256 hashing, and identifier masking."""

from __future__ import annotations

# @nist sc-13 "Cryptographic protection for statutory & compensation fields at rest"
import base64
import hashlib
import os

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from app.core.config import get_settings

_NONCE_BYTES = 12


def _resolve_key_bytes(key_b64: str | None = None) -> bytes:
    settings = get_settings()
    raw = (key_b64 if key_b64 is not None else settings.hrms_field_encryption_key).strip()
    if raw:
        key = base64.b64decode(raw)
        if len(key) != 32:
            raise ValueError("HRMS_FIELD_ENCRYPTION_KEY must decode to exactly 32 bytes (AES-256).")
        return key
    if settings.app_env not in {"development", "test"}:
        raise RuntimeError("HRMS_FIELD_ENCRYPTION_KEY is required outside development/test.")
    # Deterministic local-only fallback key so dev/test never hardcodes a real secret.
    return hashlib.sha256(b"btp-hrms-local-dev-only-key").digest()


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
