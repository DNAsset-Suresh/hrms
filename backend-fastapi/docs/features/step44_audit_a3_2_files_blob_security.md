# Step 44 — Audit Module A3, Phase A3.2: Shared Document Bridge, BlobStoragePort & File Security

**Scope:** Enterprise API, Authorization & Resilience Audit — Phase `A3.2` (`/api/v1/files/*`, `BlobStoragePort`, `LocalBlobStorage`, `AzureBlobStorageAdapter`, signed upload/download HMAC flows, magic-byte/extension spoofing, SHA-256 tamper verification, `SharedCore` & Azure SDK outage containment, and frontend `uploadFile` cookie-CSRF parity).

## TDD Verification Checklist

- [x] **Extension & Magic-Byte Signature Validation (`schemas/files.py`, `services/files.py`):**
  - Reject mismatched extension vs `contentType` (e.g., `payload.html` / `shell.js` declared as `application/pdf`) with `422`.
  - Reject spoofed binary signatures (HTML/JS or random bytes uploaded as `application/pdf` or `image/png`) and require matching `Content-Type` header on `PUT /{file_id}/content` (`422`).
- [x] **Pre-Buffer Memory DoS & Download Security Headers (`api/v1/files.py`):**
  - Enforce `Content-Length <= MAX_FILE_BYTES` before reading full body in `put_file_content_route` (`413`).
  - Include `Content-Security-Policy: sandbox` and `X-Content-Type-Options: nosniff` on `/api/v1/files/{file_id}/content` stream responses.
- [x] **SHA-256 Blob Integrity & Export Company Binding (`services/files.py`):**
  - `read_verified_blob` verifies SHA-256 digest against stored metadata (`500 CORRUPT_FILE_BLOB` on blob tampering/corruption).
  - `_check_export_job_document` verifies `HrExportJobs.company_id == caller.company_id` directly in DB query.
- [x] **Storage & Connector Fault Containment (`services/blob_storage.py`, `services/files.py`):**
  - `AzureBlobStorageAdapter` translates upstream SDK exceptions into typed `503 BLOB_STORAGE_UNAVAILABLE` without leaking SDK stack/secrets.
  - `complete_upload_session` and `authorize_and_issue_download_url` degrade gracefully (warning log + non-blocking) when optional `SharedCore` audit/grant connector raises transiently.
- [x] **Frontend Cookie-CSRF Parity (`frontend/src/services/api.ts`):**
  - `uploadFile` sends `PUT /files/{file_id}/content` with `X-CSRF-Token`, `credentials: 'same-origin'`, and stale-CSRF auto-refresh retry via `sendWithCsrfRetry`.
- [x] **Full Verification Gates:**
  - Backend: `check_coding_standards.py` (`0` violations), `ruff check .` (clean), `mypy app scripts` (`151` files clean), `uv run pytest -v` (`292 passed in 74.54s`).
  - Frontend: `npm run lint` (`0` new violations), `npm run typecheck`, `npm run build` (`240ms`), `npm test` (`28` files / `70 passed in 24.43s`) (`ADR-0017` recorded).
