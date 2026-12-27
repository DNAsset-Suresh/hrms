# 0017 — Magic-Byte Signature Verification, Download SHA-256 Integrity, Storage Fault Mapping & Upload CSRF Parity

- **Status:** accepted
- **Date:** 2026-12-27
- **Deciders:** HRMS Platform Architecture & Security Audit Team
- **Audit Scope:** Audit Module `A3`, Phase `A3.2` (Shared Document Bridge `/api/v1/files/*`, `BlobStoragePort`, `AzureBlobStorageAdapter`, and Frontend `uploadFile`)

## Context

End-to-end security and resilience auditing of the Shared Document Bridge (`files.py`, `blob_storage.py`, `schemas/files.py`, `api.ts`) uncovered five gaps:

1. **Extension-MIME & Signature Spoofing:** `FileUploadUrlRequest` validated safe characters without verifying extension vs `contentType`, and `store_uploaded_blob` neither required `Content-Type` header presence nor inspected magic bytes (`%PDF-`, PNG, JPEG, UTF-8 CSV), permitting `.html`/`<script>` spoofing inside `application/pdf` slots.
2. **Pre-Buffer Upload Size Exhaustion & Inline Scripting Surface:** `put_file_content_route` buffered the full ASGI body before enforcing `MAX_FILE_BYTES`, and `stream_file_content_route` lacked `Content-Security-Policy: sandbox`.
3. **Unverified Blob Checksums on Stream:** `read_verified_blob` stored `sha256` on upload/generation but streamed blob bytes without verifying the cryptographic digest against metadata.
4. **Upstream Fault Leakage (`SharedCore` & `AzureBlobStorageAdapter`):** `AzureBlobStorageAdapter` leaked raw SDK/connection exceptions instead of typed `503 BLOB_STORAGE_UNAVAILABLE`, and transient `SharedCore` connector failures during `complete_upload_session` / `authorize_and_issue_download_url` caused unhandled `500` responses despite verified local/PG19 audit state.
5. **Frontend Cookie-CSRF Gap on `PUT /files/{id}/content`:** `uploadFile` in `frontend/src/services/api.ts` bypassed `sendWithCsrfRetry`, omitting `X-CSRF-Token`, `credentials: 'same-origin'`, and automatic CSRF refresh retry when authenticated via HttpOnly session cookies.

## Decision

1. Enforce extension-to-MIME mapping (`_ALLOWED_EXTENSIONS_BY_MIME`) in `FileUploadUrlRequest` and magic-byte/UTF-8 signature checks (`_validate_blob_signature`) plus mandatory `Content-Type` matching in `store_uploaded_blob`.
2. Enforce pre-buffer `Content-Length <= MAX_FILE_BYTES` (`413 PAYLOAD_TOO_LARGE`) on `PUT /files/{file_id}/content`, add `Content-Security-Policy: sandbox` on downloads, and verify `hmac.compare_digest(sha256(data), expected_sha)` (`500 CORRUPT_FILE_BLOB`) in `read_verified_blob`.
3. Enforce `HrExportJobs.filters_json["company_id"]` alignment alongside metadata company checks in `_check_export_job_document`.
4. Map upstream `AzureBlobStorageAdapter` failures via `_call_azure` to typed `503 BLOB_STORAGE_UNAVAILABLE`, and isolate non-blocking post-commit `SharedCore` document audit/grant calls behind warning logs.
5. Route step-2 `PUT` uploads in `frontend/src/services/api.ts:uploadFile` through `sendWithCsrfRetry` with `credentials: 'same-origin'` and structured `ApiError` envelope parsing.

## Consequences

- File spoofing, raw `Content-Length` OOM vectors, tampered blobs, and Azure SDK trace leaks are blocked or mapped to typed error envelopes (`413`/`422`/`500`/`503`).
- Browser cookie-authenticated uploads consistently attach and refresh `X-CSRF-Token`.
- Verified via [`test_audit_a3_2_files_blob_security.py`](../../backend-fastapi/tests/test_audit_a3_2_files_blob_security.py) (`292 passed` backend) and [`a3Phase2FileUploadCsrfAudit.test.ts`](../../frontend/src/test/a3Phase2FileUploadCsrfAudit.test.ts) (`28` Vitest files / `70 passed` frontend).
