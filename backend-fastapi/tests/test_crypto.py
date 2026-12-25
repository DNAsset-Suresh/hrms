"""Tests for BYTEA field encryption, SHA-256 duplicate hashes, masking, and log scrubbing."""

import base64
import os

import pytest
from cryptography.exceptions import InvalidTag

from app.core.crypto import decrypt_field, encrypt_field, mask_identifier, sha256_hash
from app.core.logging import redact_text, scrub_mapping


def test_encrypt_decrypt_roundtrip() -> None:
    key_b64 = base64.b64encode(os.urandom(32)).decode("ascii")
    blob = encrypt_field("ABCDE1234F", key_b64=key_b64)
    assert isinstance(blob, bytes)
    assert b"ABCDE1234F" not in blob
    assert decrypt_field(blob, key_b64=key_b64) == "ABCDE1234F"


def test_tampered_ciphertext_is_rejected() -> None:
    key_b64 = base64.b64encode(os.urandom(32)).decode("ascii")
    blob = bytearray(encrypt_field("1994-05-12", key_b64=key_b64))
    blob[-1] ^= 0xFF
    with pytest.raises(InvalidTag):
        decrypt_field(bytes(blob), key_b64=key_b64)


def test_sha256_hash_normalizes_case_and_whitespace() -> None:
    assert sha256_hash(" abcde1234f ") == sha256_hash("ABCDE1234F")
    assert len(sha256_hash("ABCDE1234F")) == 64


def test_mask_identifier_preserves_only_suffix() -> None:
    assert mask_identifier("ABCDE1234F") == "XXXXXX234F"
    assert mask_identifier("4321") == "XXXX"
    assert mask_identifier("") == ""


def test_redact_and_scrub_hide_sensitive_values() -> None:
    scrubbed = scrub_mapping({"pan": "ABCDE1234F", "note": "PAN ABCDE1234F UAN 100200300400", "ok": 1})
    assert scrubbed["pan"] == "[REDACTED]"
    assert "ABCDE1234F" not in scrubbed["note"]
    assert "100200300400" not in scrubbed["note"]
    assert scrubbed["ok"] == 1
    assert "[REDACTED_PAN]" in redact_text("ABCDE1234F")
