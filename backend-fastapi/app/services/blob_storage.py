"""Blob storage abstraction with LocalBlobStorage and AzureBlobStorageAdapter."""

from __future__ import annotations

# @nist sc-13 "Integrity-verified document blob storage for local dev and Azure Blob"
import importlib
import json
from pathlib import Path
from typing import Any, Protocol
from uuid import UUID

from fastapi import status

from app.core.config import get_settings
from app.core.errors import AppError, NotFoundError

_AZURE_UNCONFIGURED_MSG = (
    "Azure Blob storage is not configured; set AZURE_STORAGE_CONNECTION_STRING "
    "or AZURE_STORAGE_ACCOUNT_URL when INTEGRATION_MODE=live."
)


class BlobStoragePort(Protocol):
    """Persistence contract for UUID-keyed document metadata and binary payloads."""

    def write_meta(self, file_id: UUID, meta: dict[str, Any]) -> None: ...
    def read_meta(self, file_id: UUID) -> dict[str, Any]: ...
    def write_blob(self, file_id: UUID, data: bytes) -> None: ...
    def read_blob(self, file_id: UUID) -> bytes: ...
    def blob_exists(self, file_id: UUID) -> bool: ...


def _parse_corrupt_meta(raw: str | bytes, exc: Exception) -> AppError:
    return AppError(
        "Stored file metadata is corrupted.",
        code="CORRUPT_FILE_METADATA",
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
    )


class LocalBlobStorage:
    """Filesystem blob storage adapter backed by LOCAL_UPLOAD_DIR or .dev_uploads."""

    def __init__(self, root: Path) -> None:
        self._root = root
        self._root.mkdir(parents=True, exist_ok=True)

    def _meta_path(self, file_id: UUID) -> Path:
        return self._root / f"{file_id}.json"

    def _blob_path(self, file_id: UUID) -> Path:
        return self._root / f"{file_id}.bin"

    def write_meta(self, file_id: UUID, meta: dict[str, Any]) -> None:
        self._meta_path(file_id).write_text(json.dumps(meta, sort_keys=True), encoding="utf-8")

    def read_meta(self, file_id: UUID) -> dict[str, Any]:
        path = self._meta_path(file_id)
        if not path.is_file():
            raise NotFoundError("File")
        try:
            data: dict[str, Any] = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            raise _parse_corrupt_meta("", exc) from exc
        return data

    def write_blob(self, file_id: UUID, data: bytes) -> None:
        self._blob_path(file_id).write_bytes(data)

    def read_blob(self, file_id: UUID) -> bytes:
        path = self._blob_path(file_id)
        if not path.is_file():
            raise NotFoundError("Verified file")
        return path.read_bytes()

    def blob_exists(self, file_id: UUID) -> bool:
        return self._blob_path(file_id).is_file()


class AzureBlobStorageAdapter:
    """Azure Blob Storage adapter supporting connection string or Managed Identity account URL."""

    def __init__(
        self,
        *,
        connection_string: str = "",
        account_url: str = "",
        container_name: str = "hrms-documents",
        container_client: Any | None = None,
    ) -> None:
        self._connection_string = connection_string.strip()
        self._account_url = account_url.strip()
        self._container_name = container_name
        self._container_client = container_client

    def _client(self) -> Any:
        if self._container_client is not None:
            return self._container_client
        if not self._connection_string and not self._account_url:
            raise AppError(
                _AZURE_UNCONFIGURED_MSG,
                code="BLOB_STORAGE_UNCONFIGURED",
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        try:
            blob_mod = importlib.import_module("azure.storage.blob")
            if self._connection_string:
                service = blob_mod.BlobServiceClient.from_connection_string(self._connection_string)
            else:
                identity_mod = importlib.import_module("azure.identity")
                service = blob_mod.BlobServiceClient(
                    account_url=self._account_url,
                    credential=identity_mod.DefaultAzureCredential(),
                )
            self._container_client = service.get_container_client(self._container_name)
        except ImportError as exc:
            raise AppError(
                "Azure Blob SDK (azure-storage-blob) is not installed.",
                code="BLOB_STORAGE_UNCONFIGURED",
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            ) from exc
        return self._container_client

    def _get_blob_client(self, blob_name: str) -> Any:
        return self._client().get_blob_client(blob=blob_name)

    def _call_azure(self, op: Any) -> Any:
        try:
            return op()
        except AppError:
            raise
        except Exception as exc:
            raise AppError(
                "Document storage backend is temporarily unavailable.",
                code="BLOB_STORAGE_UNAVAILABLE",
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            ) from exc

    def write_meta(self, file_id: UUID, meta: dict[str, Any]) -> None:
        payload = json.dumps(meta, sort_keys=True).encode("utf-8")
        self._call_azure(lambda: self._get_blob_client(f"{file_id}.json").upload_blob(payload, overwrite=True))

    def read_meta(self, file_id: UUID) -> dict[str, Any]:
        client = self._get_blob_client(f"{file_id}.json")
        if not self._call_azure(client.exists):
            raise NotFoundError("File")
        raw = self._call_azure(lambda: client.download_blob().readall())
        try:
            data: dict[str, Any] = json.loads(raw.decode("utf-8"))
        except (KeyError, ValueError, UnicodeDecodeError) as exc:
            raise _parse_corrupt_meta("", exc) from exc
        return data

    def write_blob(self, file_id: UUID, data: bytes) -> None:
        self._call_azure(lambda: self._get_blob_client(f"{file_id}.bin").upload_blob(data, overwrite=True))

    def read_blob(self, file_id: UUID) -> bytes:
        client = self._get_blob_client(f"{file_id}.bin")
        if not self._call_azure(client.exists):
            raise NotFoundError("Verified file")
        return bytes(self._call_azure(lambda: client.download_blob().readall()))

    def blob_exists(self, file_id: UUID) -> bool:
        return bool(self._call_azure(lambda: self._get_blob_client(f"{file_id}.bin").exists()))


def get_blob_storage() -> BlobStoragePort:
    """Resolve the active BlobStoragePort adapter from application settings."""
    settings = get_settings()
    local_dir = settings.local_upload_dir.strip()
    if settings.integration_mode == "live" and not local_dir:
        conn = settings.azure_storage_connection_string.strip()
        url = settings.azure_storage_account_url.strip()
        if not conn and not url:
            raise AppError(
                _AZURE_UNCONFIGURED_MSG,
                code="BLOB_STORAGE_UNCONFIGURED",
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        return AzureBlobStorageAdapter(
            connection_string=conn,
            account_url=url,
            container_name=settings.azure_storage_container,
        )
    root = Path(local_dir) if local_dir else Path(__file__).resolve().parents[2] / ".dev_uploads"
    return LocalBlobStorage(root)
