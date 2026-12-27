# Step 35 (`D3.2`): `BlobStoragePort`, Azure Blob Adapter & Real Downloadable Payslip PDF Artifacts

## Scope & Requirements
- **Module:** `D3` (Production Hardening, Real Storage & Observability) — **Phase `D3.2`**
- **NIST Controls:** `@nist ac-3` (Enforce `RESTRICTED_PAYROLL` owner/admin PDP + purpose/MFA gate on payslip document downloads), `@nist au-2` (Record policy decisions on payslip downloads), `@nist si-10` (Formula-safe & PDF-escaped payslip artifact rendering + MIME/size bounds), `@nist sc-13` (Integrity SHA-256 verification and short-lived HMAC download tokens).
- **Files Covered:**
  - `backend-fastapi/app/core/config.py`
  - `backend-fastapi/app/services/blob_storage.py`
  - `backend-fastapi/app/services/files.py`
  - `backend-fastapi/app/services/payroll/payslip_pdf.py`
  - `backend-fastapi/app/services/payroll/runs.py`
  - `backend-fastapi/tests/test_d3_2_blob_storage_and_payslips.py`

## Verification Checklist
- [x] `BlobStoragePort` protocol + `LocalBlobStorage` (`LOCAL_UPLOAD_DIR` / `.dev_uploads`) + `AzureBlobStorageAdapter` (`integration_mode == "live"`).
- [x] Deterministic, pure-Python formula-safe PDF 1.4 renderer (`render_payslip_pdf_bytes`) producing valid `%PDF-1.4` / `%%EOF` artifacts with escaped PDF strings and neutralized spreadsheet prefixes (`=`, `+`, `-`, `@`).
- [x] `finalise_payroll_run` persists real generated PDF documents via `save_generated_document` and binds their genuine `document_id` onto `HrPayslips`.
- [x] `files.py` authorizes `HrPayslips` downloads through `evaluate_policy` (`payslip.self` for employee owner; `payroll.view` with `RESTRICTED_PAYROLL` purpose + MFA for authorized Finance admins) and logs `hr_policy_decisions`.
- [x] Full backend gates pass (`check_coding_standards.py`, `ruff`, `mypy`, `pytest`).
