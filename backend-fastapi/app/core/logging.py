"""Correlation-ID context, PII/secret redaction, and structured logging."""

from __future__ import annotations

import logging
import re
from contextvars import ContextVar
from typing import Any
from uuid import uuid4

_correlation_id_var: ContextVar[str] = ContextVar("correlation_id", default="none")

_SENSITIVE_KEYS = frozenset({
    "password",
    "secret",
    "token",
    "authorization",
    "cookie",
    "pan",
    "uan",
    "esic",
    "aadhaar",
    "bank_account",
    "account_number",
    "annual_ctc",
    "salary",
})

_PAN_PATTERN = re.compile(r"\b[A-Z]{5}[0-9]{4}[A-Z]\b")
_AADHAAR_OR_UAN_PATTERN = re.compile(r"\b\d{12}\b")
_BEARER_PATTERN = re.compile(r"\bBearer\s+[A-Za-z0-9._-]{8,}", re.IGNORECASE)


def get_correlation_id() -> str:
    """Return the active request/task correlation ID."""
    return _correlation_id_var.get()


def set_correlation_id(correlation_id: str | None = None) -> str:
    """Bind a correlation ID into the current async context."""
    value = correlation_id.strip() if correlation_id and correlation_id.strip() else str(uuid4())
    _correlation_id_var.set(value)
    return value


def redact_text(text: str) -> str:
    """Redact common statutory identifiers (PAN, UAN/Aadhaar) and Bearer tokens from free text."""
    if not text:
        return text
    step1 = _PAN_PATTERN.sub("[REDACTED_PAN]", text)
    step2 = _AADHAAR_OR_UAN_PATTERN.sub("[REDACTED_ID]", step1)
    return _BEARER_PATTERN.sub("Bearer [REDACTED]", step2)


def scrub_mapping(payload: Any) -> Any:
    """Return an immutable copy of nested dicts/lists with sensitive keys scrubbed."""
    if isinstance(payload, dict):
        return {
            k: ("[REDACTED]" if k.lower() in _SENSITIVE_KEYS else scrub_mapping(v))
            for k, v in payload.items()
        }
    if isinstance(payload, list):
        return [scrub_mapping(item) for item in payload]
    if isinstance(payload, str):
        return redact_text(payload)
    return payload


def get_logger(name: str) -> logging.Logger:
    """Return a configured logger without duplicate handlers."""
    logger = logging.getLogger(name)
    if not logger.handlers:
        handler = logging.StreamHandler()
        formatter = logging.Formatter(
            "%(asctime)s level=%(levelname)s logger=%(name)s msg=%(message)s"
        )
        handler.setFormatter(formatter)
        logger.addHandler(handler)
        logger.setLevel(logging.INFO)
    return logger
