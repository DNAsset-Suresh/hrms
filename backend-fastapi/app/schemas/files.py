"""Pydantic v2 schemas for Shared Document Service bridge (/api/v1/files/*)."""

from __future__ import annotations

import re
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field, field_validator, model_validator

FilePurpose = Literal[
    "receipt",
    "resume",
    "document",
    "case",
    "logo",
    "work_report",
    "exit",
    "medical",
    "board",
]

ALLOWED_FILE_MIME_TYPES: frozenset[str] = frozenset({
    "application/pdf",
    "image/jpeg",
    "image/png",
    "text/csv",
})
_ALLOWED_EXTENSIONS_BY_MIME: dict[str, frozenset[str]] = {
    "application/pdf": frozenset({".pdf"}),
    "image/jpeg": frozenset({".jpg", ".jpeg"}),
    "image/png": frozenset({".png"}),
    "text/csv": frozenset({".csv"}),
}
MAX_FILE_BYTES = 10 * 1024 * 1024
_SAFE_FILENAME_PATTERN = re.compile(r"^[A-Za-z0-9._ -]{1,200}$")


class FileUploadUrlRequest(BaseModel):
    purpose: FilePurpose
    filename: str = Field(min_length=1, max_length=200)
    contentType: str = Field(min_length=3, max_length=120)
    size: int = Field(ge=1, le=MAX_FILE_BYTES)

    @field_validator("filename")
    @classmethod
    def sanitize_filename(cls, raw: str) -> str:
        cleaned = raw.strip()
        if "/" in cleaned or "\\" in cleaned or ".." in cleaned or not _SAFE_FILENAME_PATTERN.match(cleaned):
            raise ValueError("Invalid filename characters.")
        return cleaned

    @field_validator("contentType")
    @classmethod
    def validate_mime_type(cls, raw: str) -> str:
        normalized = raw.strip().lower()
        if normalized not in ALLOWED_FILE_MIME_TYPES:
            raise ValueError("Unsupported file content type.")
        return normalized

    @model_validator(mode="after")
    def validate_extension_matches_mime(self) -> FileUploadUrlRequest:
        dot_idx = self.filename.rfind(".")
        ext = self.filename[dot_idx:].lower() if dot_idx > 0 else ""
        allowed_exts = _ALLOWED_EXTENSIONS_BY_MIME.get(self.contentType, frozenset())
        if ext not in allowed_exts:
            raise ValueError("File extension does not match declared contentType.")
        return self


class FileUploadUrlOut(BaseModel):
    fileId: UUID
    uploadUrl: str
    headers: dict[str, str]


class FileCompleteOut(BaseModel):
    fileId: UUID
    status: Literal["VERIFIED"]
    sha256: str


class FileDownloadOut(BaseModel):
    fileId: UUID
    url: str
    expiresInSeconds: int
