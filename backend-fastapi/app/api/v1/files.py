"""Shared Document Service bridge routes (/api/v1/files/*)."""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, Header, Query, Request, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity, get_caller_identity
from app.core.errors import AppError
from app.db.session import get_db
from app.pdp.dependencies import require_any_pdp
from app.pdp.engine import PdpDecisionResult
from app.schemas.files import (
    MAX_FILE_BYTES,
    FileCompleteOut,
    FileDownloadOut,
    FileUploadUrlOut,
    FileUploadUrlRequest,
)
from app.services import files as file_service

router = APIRouter(prefix="/files", tags=["files"])


@router.post("/upload-url", response_model=FileUploadUrlOut, status_code=status.HTTP_201_CREATED)
async def create_file_upload_url_route(
    payload: FileUploadUrlRequest,
    response: Response,
    caller: CallerIdentity = Depends(get_caller_identity),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            (
                "self.update",
                "employee.lifecycle.manage",
                "leave.self",
                "recruitment.manage",
                "onboarding.manage",
                "org.configure",
            ),
            resource_type="SHARED_DOCUMENT",
            self_scoped=True,
        )
    ),
) -> FileUploadUrlOut:
    """Create a pending upload slot and signed upload URL for documents or certificates."""
    created = file_service.create_upload_session(caller, payload)
    response.headers["Location"] = f"/api/v1/files/{created.fileId}"
    return created


@router.put("/{file_id}/content", status_code=status.HTTP_204_NO_CONTENT)
async def put_file_content_route(
    file_id: UUID,
    request: Request,
    x_upload_token: str | None = Header(default=None, alias="X-Upload-Token"),
    content_type: str | None = Header(default=None, alias="Content-Type"),
) -> Response:
    """Store uploaded file bytes validated against signed X-Upload-Token and MIME/size limits."""
    raw_len = request.headers.get("content-length")
    if raw_len is not None:
        try:
            if int(raw_len) > MAX_FILE_BYTES:
                raise AppError(
                    f"Uploaded content exceeds {MAX_FILE_BYTES} byte limit.",
                    code="PAYLOAD_TOO_LARGE",
                    status_code=status.HTTP_413_CONTENT_TOO_LARGE,
                )
        except ValueError:
            pass
    body = await request.body()
    file_service.store_uploaded_blob(file_id, x_upload_token, body, content_type)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/{file_id}/complete", response_model=FileCompleteOut)
async def complete_file_upload_route(
    file_id: UUID,
    caller: CallerIdentity = Depends(get_caller_identity),
) -> FileCompleteOut:
    """Verify and finalize an uploaded file slot."""
    return await file_service.complete_upload_session(caller, file_id)


@router.get("/{file_id}/download", response_model=FileDownloadOut)
async def get_file_download_url_route(
    file_id: UUID,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    x_access_purpose: str | None = Header(default=None, alias="X-Access-Purpose", max_length=500),
) -> FileDownloadOut:
    """Enforce document sensitivity PDP rules and issue a short-lived signed download URL."""
    return await file_service.authorize_and_issue_download_url(session, caller, file_id, x_access_purpose)


@router.get("/{file_id}/content")
async def stream_file_content_route(
    file_id: UUID,
    token: str = Query(min_length=10, max_length=2048),
) -> Response:
    """Stream verified file content validated via HMAC download token."""
    verified = file_service.read_verified_blob(file_id, token)
    return Response(
        content=verified.data,
        media_type=verified.content_type,
        headers={
            "Content-Disposition": f'attachment; filename="{verified.filename}"',
            "Content-Security-Policy": "sandbox",
            "X-Content-Type-Options": "nosniff",
        },
    )
