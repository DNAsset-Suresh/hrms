"""Phase A3.2 Enterprise API Audit — File Bridge Security, Integrity & Outage Containment."""

from __future__ import annotations

from collections.abc import AsyncGenerator
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.connectors.registry import get_connectors
from app.core.config import get_settings
from app.core.errors import AppError
from app.db.session import get_db
from app.main import create_app
from app.services.blob_storage import AzureBlobStorageAdapter

COMPANY_ID = uuid4()
USER_ID = uuid4()


def _dev_headers(*, user_id: str | None = None, roles: list[str] | None = None) -> dict[str, str]:
    uid = user_id or str(USER_ID)
    role_list = roles or ["HR_ADMIN"]
    return {
        "X-Dev-Identity": (
            f'{{"user_id":"{uid}","company_id":"{COMPANY_ID}","roles":{role_list!r},'
            f'"mfa_verified":true}}'
        ).replace("'", '"')
    }


def test_a3_2_rejects_extension_mime_mismatch_magic_byte_spoof_and_oversized_content_length(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("LOCAL_UPLOAD_DIR", str(tmp_path))
    get_settings.cache_clear()
    app = create_app("api")
    fake_session = MagicMock()
    fake_session.execute = AsyncMock(return_value=SimpleNamespace(scalar_one_or_none=lambda: None))
    fake_session.add = MagicMock()
    fake_session.commit = AsyncMock()

    async def _fake_db() -> AsyncGenerator[AsyncSession, None]:
        yield fake_session

    app.dependency_overrides[get_db] = _fake_db
    try:
        client = TestClient(app, raise_server_exceptions=False)
        hdrs = _dev_headers()

        # 1) HTML filename masquerading as application/pdf -> 422
        ext_spoof = client.post(
            "/api/v1/files/upload-url",
            json={"purpose": "document", "filename": "xss.html", "contentType": "application/pdf", "size": 64},
            headers=hdrs,
        )
        assert ext_spoof.status_code == 422

        # 2) Valid .pdf slot, then upload HTML/JS payload pretending to be PDF -> 422
        slot = client.post(
            "/api/v1/files/upload-url",
            json={"purpose": "document", "filename": "report.pdf", "contentType": "application/pdf", "size": 64},
            headers=hdrs,
        )
        assert slot.status_code == 201
        upload_url = slot.json()["uploadUrl"]
        upload_hdrs = slot.json()["headers"]

        # Content-Length exceeding 10 MiB fails immediately (413)
        too_big = client.put(
            upload_url,
            content=b"%PDF-1.4\n",
            headers={**upload_hdrs, "Content-Length": str(11 * 1024 * 1024)},
        )
        assert too_big.status_code == 413

        # Missing Content-Type fails (422)
        no_ct = client.put(
            upload_url,
            content=b"%PDF-1.4\nhello",
            headers={"X-Upload-Token": upload_hdrs["X-Upload-Token"]},
        )
        assert no_ct.status_code == 422

        # Magic-byte spoof (<script> inside application/pdf) -> 422
        script_spoof = client.put(
            upload_url,
            content=b"<script>alert(1)</script>",
            headers=upload_hdrs,
        )
        assert script_spoof.status_code == 422
    finally:
        app.dependency_overrides.clear()
        monkeypatch.delenv("LOCAL_UPLOAD_DIR", raising=False)
        get_settings.cache_clear()


def test_a3_2_blob_tamper_csp_headers_and_shared_core_outage_containment(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("LOCAL_UPLOAD_DIR", str(tmp_path))
    get_settings.cache_clear()
    app = create_app("api")
    fake_session = MagicMock()
    fake_session.execute = AsyncMock(return_value=SimpleNamespace(scalar_one_or_none=lambda: None))
    fake_session.add = MagicMock()
    fake_session.commit = AsyncMock()

    async def _fake_db() -> AsyncGenerator[AsyncSession, None]:
        yield fake_session

    app.dependency_overrides[get_db] = _fake_db

    # Fault-inject SharedCore audit/grant methods
    bundle = get_connectors()
    orig_audit = bundle.shared_core.write_audit_event
    orig_grant = bundle.shared_core.create_document_grant

    async def _boom(*args, **kwargs):
        raise RuntimeError("SharedCore temporarily down")

    bundle.shared_core.write_audit_event = _boom  # type: ignore[method-assign]
    bundle.shared_core.create_document_grant = _boom  # type: ignore[method-assign]

    try:
        client = TestClient(app, raise_server_exceptions=False)
        hdrs = _dev_headers()
        pdf_bytes = b"%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF"
        init = client.post(
            "/api/v1/files/upload-url",
            json={"purpose": "document", "filename": "clean.pdf", "contentType": "application/pdf", "size": len(pdf_bytes)},
            headers=hdrs,
        )
        assert init.status_code == 201
        fid = init.json()["fileId"]
        assert client.put(init.json()["uploadUrl"], content=pdf_bytes, headers=init.json()["headers"]).status_code == 204

        # SharedCore failure does NOT fail complete or download-url after DB/blob verification
        comp = client.post(f"/api/v1/files/{fid}/complete", headers=hdrs)
        assert comp.status_code == 200
        assert comp.json()["status"] == "VERIFIED"

        dl = client.get(f"/api/v1/files/{fid}/download", headers=hdrs)
        assert dl.status_code == 200
        stream_ok = client.get(dl.json()["url"])
        assert stream_ok.status_code == 200
        assert stream_ok.headers["content-security-policy"] == "sandbox"
        assert stream_ok.headers["x-content-type-options"] == "nosniff"

        # Tamper blob bytes on disk -> SHA-256 mismatch detected cleanly with 500 CORRUPT_FILE_BLOB
        (tmp_path / f"{fid}.bin").write_bytes(b"%PDF-1.4\ntampered")
        tampered = client.get(dl.json()["url"])
        assert tampered.status_code == 500
        assert tampered.json()["error"]["code"] == "CORRUPT_FILE_BLOB"
    finally:
        bundle.shared_core.write_audit_event = orig_audit  # type: ignore[method-assign]
        bundle.shared_core.create_document_grant = orig_grant  # type: ignore[method-assign]
        app.dependency_overrides.clear()
        monkeypatch.delenv("LOCAL_UPLOAD_DIR", raising=False)
        get_settings.cache_clear()


def test_a3_2_azure_blob_adapter_maps_sdk_failures_to_503() -> None:
    broken_blob_client = MagicMock()
    broken_blob_client.exists.side_effect = ConnectionError("tcp reset to core.windows.net secret-host")
    broken_blob_client.upload_blob.side_effect = ConnectionError("timeout")
    broken_container = MagicMock()
    broken_container.get_blob_client.return_value = broken_blob_client

    adapter = AzureBlobStorageAdapter(container_client=broken_container)
    fid = uuid4()
    with pytest.raises(AppError) as err_info:
        adapter.write_blob(fid, b"data")
    assert err_info.value.status_code == 503
    assert err_info.value.code == "BLOB_STORAGE_UNAVAILABLE"
    assert "secret-host" not in err_info.value.message

    with pytest.raises(AppError) as read_err:
        adapter.blob_exists(fid)
    assert read_err.value.status_code == 503
    assert read_err.value.code == "BLOB_STORAGE_UNAVAILABLE"
