"""Shared Document Service bridge storing UUID-keyed blobs with PDP sensitivity checks."""

from __future__ import annotations

import hashlib
import hmac
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

from fastapi import status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.connectors.registry import get_connectors
from app.core.auth import CallerIdentity
from app.core.crypto import TokenVerificationError, sign_scoped_token, verify_scoped_token
from app.core.errors import (
    AppError,
    ConflictError,
    ForbiddenError,
    NotFoundError,
    UnauthorizedError,
    ValidationAppError,
)
from app.core.logging import get_correlation_id, get_logger
from app.models.h1_org import HrBoardDocuments, HrBoardMeetings
from app.models.h2_employees import HrEmployeeDocuments, HrEmployees
from app.models.h6_leave import HrLeaveDocuments, HrLeaveRequests
from app.models.h7_payroll import HrPayrollResults, HrPayslips
from app.models.h11_reporting import HrExportJobs
from app.pdp.engine import ResourceContext, evaluate_policy, record_policy_decision
from app.pdp.rls import apply_caller_rls_context
from app.schemas.files import (
    MAX_FILE_BYTES,
    FileCompleteOut,
    FileDownloadOut,
    FileUploadUrlOut,
    FileUploadUrlRequest,
)
from app.services.blob_storage import get_blob_storage
from app.services.employee.sensitive import read_employee_document
from app.services.time.leave_ledger import read_leave_document

_FILE_URL_TTL_SECONDS = 300
logger = get_logger(__name__)

_ACTIVE_HTML_PREFIXES = (b"<script", b"<!doctype html", b"<html", b"<svg")


def _validate_blob_signature(mime_type: str, body: bytes) -> None:
    """Verify binary magic header or non-active UTF-8 CSV content (@nist si-10)."""
    if mime_type == "application/pdf" and not body.startswith(b"%PDF-"):
        raise ValidationAppError("Uploaded content does not match PDF file signature.")
    if mime_type == "image/png" and not body.startswith(b"\x89PNG\r\n\x1a\n"):
        raise ValidationAppError("Uploaded content does not match PNG file signature.")
    if mime_type == "image/jpeg" and not body.startswith(b"\xff\xd8\xff"):
        raise ValidationAppError("Uploaded content does not match JPEG file signature.")
    if mime_type == "text/csv":
        if b"\x00" in body:
            raise ValidationAppError("CSV upload cannot contain binary NUL bytes.")
        try:
            body.decode("utf-8")
        except UnicodeDecodeError as exc:
            raise ValidationAppError("CSV upload must be valid UTF-8 text.") from exc
        lead = body.lstrip().lower()
        if any(lead.startswith(sig) for sig in _ACTIVE_HTML_PREFIXES):
            raise ValidationAppError("CSV upload cannot contain active HTML/script headers.")


@dataclass(frozen=True)
class VerifiedFileContent:
    """Validated file blob ready to stream with safe HTTP headers."""

    data: bytes
    content_type: str
    filename: str


def save_generated_document(
    caller: CallerIdentity,
    *,
    filename: str,
    content_type: str,
    data: bytes,
    purpose: str = "report_export",
    owner_user_id: UUID | None = None,
    company_id: UUID | None = None,
) -> UUID:
    """Persist a verified server-generated export or payslip artifact for signed download."""
    storage = get_blob_storage()
    file_id = uuid4()
    storage.write_blob(file_id, data)
    storage.write_meta(
        file_id,
        {
            "file_id": str(file_id),
            "owner_user_id": str(owner_user_id or caller.user_id),
            "company_id": str(company_id or caller.company_id),
            "purpose": purpose,
            "filename": Path(filename).name,
            "content_type": content_type.split(";", 1)[0].strip().lower(),
            "declared_size": len(data),
            "status": "VERIFIED",
            "sha256": hashlib.sha256(data).hexdigest(),
        },
    )
    return file_id


# @nist si-10 "Restrict upload MIME/size and bind signed UUID storage path"
def create_upload_session(caller: CallerIdentity, payload: FileUploadUrlRequest) -> FileUploadUrlOut:
    """Initialize a PENDING file upload slot and return a short-lived signed upload URL."""
    file_id = uuid4()
    get_blob_storage().write_meta(
        file_id,
        {
            "file_id": str(file_id),
            "owner_user_id": str(caller.user_id),
            "company_id": str(caller.company_id),
            "purpose": payload.purpose,
            "filename": payload.filename,
            "content_type": payload.contentType,
            "declared_size": payload.size,
            "status": "PENDING",
            "sha256": "",
        },
    )
    token = sign_scoped_token(
        {
            "file_id": str(file_id),
            "user_id": str(caller.user_id),
            "content_type": payload.contentType,
        },
        scope="file-upload",
        ttl_seconds=_FILE_URL_TTL_SECONDS,
    )
    return FileUploadUrlOut(
        fileId=file_id,
        uploadUrl=f"/api/v1/files/{file_id}/content",
        headers={"X-Upload-Token": token, "Content-Type": payload.contentType},
    )


def store_uploaded_blob(
    file_id: UUID, upload_token: str | None, body: bytes, content_type: str | None
) -> None:
    """Validate signed upload token & size/MIME bounds, then persist UUID blob."""
    if not upload_token:
        raise UnauthorizedError("Missing upload token.")
    try:
        claims = verify_scoped_token(upload_token, scope="file-upload")
    except TokenVerificationError as exc:
        raise UnauthorizedError(f"Invalid upload token: {exc}") from exc

    if claims.get("file_id") != str(file_id):
        raise ForbiddenError("Upload token does not match file identifier.")

    storage = get_blob_storage()
    meta = storage.read_meta(file_id)
    if meta.get("status") != "PENDING":
        raise ConflictError("Upload slot is no longer pending.")
    if not body or len(body) > MAX_FILE_BYTES:
        raise ValidationAppError("Uploaded file size must be between 1 byte and 10 MiB.")
    declared_size = int(meta.get("declared_size", MAX_FILE_BYTES))
    if len(body) > declared_size:
        raise ValidationAppError("Uploaded content exceeds declared file size.")
    normalized_ct = content_type.split(";", 1)[0].strip().lower() if content_type else ""
    if normalized_ct != meta["content_type"]:
        raise ValidationAppError("Uploaded Content-Type does not match declared file type.")
    _validate_blob_signature(str(meta["content_type"]), body)

    storage.write_blob(file_id, body)
    meta["sha256"] = hashlib.sha256(body).hexdigest()
    meta["actual_size"] = len(body)
    storage.write_meta(file_id, meta)


async def complete_upload_session(caller: CallerIdentity, file_id: UUID) -> FileCompleteOut:
    """Verify uploaded blob existence, mark VERIFIED, and emit SharedCore audit event."""
    storage = get_blob_storage()
    meta = storage.read_meta(file_id)
    if meta.get("owner_user_id") != str(caller.user_id) or meta.get("company_id") != str(caller.company_id):
        raise ForbiddenError("You can only complete your own file upload.")
    if not storage.blob_exists(file_id) or not meta.get("sha256"):
        raise ValidationAppError("File content has not been uploaded.")

    meta["status"] = "VERIFIED"
    storage.write_meta(file_id, meta)
    try:
        await get_connectors().shared_core.write_audit_event(
            actor_user_id=caller.user_id,
            action="file.upload.complete",
            resource_type="SHARED_DOCUMENT",
            resource_id=str(file_id),
            correlation_id=get_correlation_id(),
        )
    except Exception:
        logger.warning("SharedCore file completion audit failed for %s.", file_id, exc_info=True)
    return FileCompleteOut(fileId=file_id, status="VERIFIED", sha256=str(meta["sha256"]))


async def _enforce_board_doc_access(
    session: AsyncSession, caller: CallerIdentity, board_doc: HrBoardDocuments, purpose: str | None
) -> None:
    res = ResourceContext(
        resource_type="BOARD_DOCUMENT",
        company_id=caller.company_id,
        sensitivity_class="BOARD",
        resource_id=board_doc.board_document_id,
        aggregation_level="consolidated",
        domain="consolidated",
    )
    verdict = evaluate_policy(caller, res, "board.documents.view", channel="API", purpose=purpose)
    await record_policy_decision(
        session, caller=caller, resource=res, action="board.documents.view", channel="API", purpose=purpose, result=verdict
    )
    if verdict.decision != "ALLOW":
        await session.commit()
        raise ForbiddenError(verdict.detail, code=verdict.reason_code)


async def _try_authorize_db_document(
    session: AsyncSession, caller: CallerIdentity, file_id: UUID, purpose: str | None
) -> bool:
    await apply_caller_rls_context(session, caller)
    leave_doc = (
        await session.execute(
            select(HrLeaveDocuments)
            .join(HrLeaveRequests, HrLeaveRequests.leave_request_id == HrLeaveDocuments.leave_request_id)
            .join(HrEmployees, HrEmployees.employee_id == HrLeaveRequests.employee_id)
            .where(HrLeaveDocuments.document_id == file_id, HrEmployees.company_id == caller.company_id)
            .limit(1)
        )
    ).scalar_one_or_none()
    if leave_doc is not None:
        await read_leave_document(session, caller, leave_doc.leave_document_id, purpose)
        return True

    emp_doc = (
        await session.execute(
            select(HrEmployeeDocuments)
            .join(HrEmployees, HrEmployees.employee_id == HrEmployeeDocuments.employee_id)
            .where(HrEmployeeDocuments.document_id == file_id, HrEmployees.company_id == caller.company_id)
            .limit(1)
        )
    ).scalar_one_or_none()
    if emp_doc is not None:
        await read_employee_document(session, caller, emp_doc.employee_id, emp_doc.employee_document_id, purpose)
        return True

    board_doc = (
        await session.execute(
            select(HrBoardDocuments)
            .join(HrBoardMeetings, HrBoardMeetings.board_meeting_id == HrBoardDocuments.board_meeting_id)
            .where(HrBoardDocuments.document_id == file_id, HrBoardMeetings.company_id == caller.company_id)
            .limit(1)
        )
    ).scalar_one_or_none()
    if board_doc is not None:
        await _enforce_board_doc_access(session, caller, board_doc, purpose)
        return True
    return False


async def _check_export_job_document(
    session: AsyncSession, caller: CallerIdentity, file_id: UUID, meta: dict[str, Any], purpose: str | None
) -> bool:
    job = (
        await session.execute(select(HrExportJobs).where(HrExportJobs.result_document_id == file_id).limit(1))
    ).scalar_one_or_none()
    if job is None:
        return False
    filter_cid = job.filters_json.get("company_id") if isinstance(job.filters_json, dict) else None
    if (filter_cid is not None and str(filter_cid) != str(caller.company_id)) or meta.get("company_id") != str(caller.company_id):
        raise ForbiddenError("Cross-company document access is denied.")
    if job.job_status == "EXPIRED":
        raise ForbiddenError("Export job artifact has expired.")
    if job.requested_by_user_id != caller.user_id and "HR_ADMIN" not in caller.roles:
        raise ForbiddenError("Only the export requester or HR administrator may download this export.")
    if job.is_unmasked:
        res = ResourceContext(resource_type="HR_EXPORT", company_id=caller.company_id, sensitivity_class="CONFIDENTIAL")
        verdict = evaluate_policy(caller, res, "report.export.unmasked", channel="API", purpose=purpose)
        await record_policy_decision(
            session, caller=caller, resource=res, action="report.export.unmasked", channel="API", purpose=purpose, result=verdict
        )
        if verdict.decision != "ALLOW" or not caller.mfa_verified:
            await session.commit()
            raise ForbiddenError("Unmasked export downloads require MFA step-up and purpose.", code="RESTRICTED_CLASS")
    return True


async def _check_payslip_document(
    session: AsyncSession, caller: CallerIdentity, file_id: UUID, purpose: str | None
) -> bool:
    row = (
        await session.execute(
            select(HrPayslips, HrEmployees)
            .join(HrPayrollResults, HrPayrollResults.payroll_result_id == HrPayslips.payroll_result_id)
            .join(HrEmployees, HrEmployees.employee_id == HrPayrollResults.employee_id)
            .where(HrPayslips.document_id == file_id, HrEmployees.company_id == caller.company_id)
            .limit(1)
        )
    ).first()
    if row is None:
        return False
    payslip, emp = row
    is_owner = (caller.employee_id is not None and caller.employee_id == emp.employee_id) or (
        emp.user_id is not None and emp.user_id == caller.user_id
    )
    action = "payslip.self" if is_owner else "payroll.view"
    res = ResourceContext(
        resource_type="PAYSLIP",
        company_id=caller.company_id,
        sensitivity_class="RESTRICTED_PAYROLL",
        resource_id=payslip.payslip_id,
        owner_employee_id=emp.employee_id,
    )
    verdict = evaluate_policy(caller, res, action, channel="API", purpose=purpose)
    await record_policy_decision(
        session, caller=caller, resource=res, action=action, channel="API", purpose=purpose, result=verdict
    )
    if verdict.decision != "ALLOW":
        await session.commit()
        raise ForbiddenError(verdict.detail, code=verdict.reason_code)
    return True


async def _authorize_linked_document(
    session: AsyncSession, caller: CallerIdentity, file_id: UUID, meta: dict[str, Any], purpose: str | None
) -> None:
    if isinstance(session, AsyncSession):
        if await _try_authorize_db_document(session, caller, file_id, purpose):
            return
        if await _check_payslip_document(session, caller, file_id, purpose):
            return
        if await _check_export_job_document(session, caller, file_id, meta, purpose):
            return
    if meta.get("company_id") != str(caller.company_id):
        raise ForbiddenError("Cross-company document access is denied.")
    if meta.get("owner_user_id") != str(caller.user_id) and "HR_ADMIN" not in caller.roles:
        raise ForbiddenError("Only the uploader or an authorized HR administrator can access unlinked files.")


# @nist ac-3 "Enforce sensitivity-aware PDP checks before issuing signed file download URL"
async def authorize_and_issue_download_url(
    session: AsyncSession, caller: CallerIdentity, file_id: UUID, purpose: str | None
) -> FileDownloadOut:
    """Authorize caller against linked HRMS sensitivity rules and issue signed download URL."""
    storage = get_blob_storage()
    meta = storage.read_meta(file_id)
    if meta.get("status") != "VERIFIED" or not storage.blob_exists(file_id):
        raise NotFoundError("Verified file")

    await _authorize_linked_document(session, caller, file_id, meta, purpose)
    try:
        await get_connectors().shared_core.create_document_grant(
            file_id, caller.user_id, purpose=purpose or "authorized-download"
        )
    except Exception:
        logger.warning("SharedCore document grant dispatch failed for %s.", file_id, exc_info=True)
    token = sign_scoped_token(
        {"file_id": str(file_id), "user_id": str(caller.user_id)},
        scope="file-download",
        ttl_seconds=_FILE_URL_TTL_SECONDS,
    )
    return FileDownloadOut(
        fileId=file_id,
        url=f"/api/v1/files/{file_id}/content?token={token}",
        expiresInSeconds=_FILE_URL_TTL_SECONDS,
    )


def read_verified_blob(file_id: UUID, token: str) -> VerifiedFileContent:
    """Verify short-lived download token and load verified file bytes for streaming."""
    try:
        claims = verify_scoped_token(token, scope="file-download")
    except TokenVerificationError as exc:
        raise UnauthorizedError(f"Invalid download token: {exc}") from exc

    if claims.get("file_id") != str(file_id):
        raise ForbiddenError("Download token does not match requested file.")

    storage = get_blob_storage()
    meta = storage.read_meta(file_id)
    if meta.get("status") != "VERIFIED" or not storage.blob_exists(file_id):
        raise NotFoundError("Verified file")
    data = storage.read_blob(file_id)
    expected_sha = str(meta.get("sha256") or "")
    actual_sha = hashlib.sha256(data).hexdigest()
    if expected_sha and not hmac.compare_digest(actual_sha, expected_sha):
        raise AppError(
            "Stored file failed cryptographic integrity verification.",
            code="CORRUPT_FILE_BLOB",
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        )
    return VerifiedFileContent(
        data=data,
        content_type=str(meta["content_type"]),
        filename=str(meta["filename"]),
    )
