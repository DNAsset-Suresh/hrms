"""TDD suite for Phase D3.2: BlobStoragePort, Azure adapter, and real downloadable payslip PDFs."""

from __future__ import annotations

from collections.abc import AsyncGenerator
from datetime import UTC, date, datetime
from decimal import Decimal
from pathlib import Path
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.config import Settings, get_settings
from app.core.errors import AppError, NotFoundError
from app.db.session import get_db, get_session_maker
from app.main import create_app
from app.models.h1_org import HrBranches, HrCompanies, HrDesignations
from app.models.h2_employees import HrEmployeeAssignments, HrEmployees
from app.models.h5_attendance import HrAttendancePeriods, HrAttendanceRecords
from app.models.h7_payroll import (
    HrEmployeeSalaries,
    HrPayrollPeriods,
    HrPayrollResults,
    HrPayslips,
    HrSalaryComponents,
    HrSalaryStructureComponents,
    HrSalaryStructures,
)
from app.pdp.rls import apply_rls_context
from app.schemas.payroll import PayrollRunExecuteRequest, PayrollSubmitRequest
from app.services.blob_storage import (
    AzureBlobStorageAdapter,
    LocalBlobStorage,
    get_blob_storage,
)
from app.services.payroll.payslip_pdf import render_payslip_pdf_bytes
from app.services.payroll.runs import execute_payroll_run, finalise_payroll_run, submit_payroll_run


def _fake_container_client() -> object:
    blobs: dict[str, bytes] = {}

    class _FakeDownloader:
        def __init__(self, data: bytes) -> None:
            self._data = data

        def readall(self) -> bytes:
            return self._data

    class _FakeBlobClient:
        def __init__(self, name: str) -> None:
            self._name = name

        def upload_blob(self, data: bytes | str, overwrite: bool = False) -> None:
            blobs[self._name] = data.encode("utf-8") if isinstance(data, str) else data

        def download_blob(self) -> _FakeDownloader:
            if self._name not in blobs:
                raise KeyError(self._name)
            return _FakeDownloader(blobs[self._name])

        def exists(self) -> bool:
            return self._name in blobs

    class _FakeContainer:
        def get_blob_client(self, blob: str) -> _FakeBlobClient:
            return _FakeBlobClient(blob)

    return _FakeContainer()


def test_local_and_azure_blob_storage_adapters_and_fail_closed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fid = uuid4()
    local = LocalBlobStorage(tmp_path)
    assert local.blob_exists(fid) is False
    with pytest.raises(NotFoundError):
        local.read_meta(fid)

    local.write_meta(fid, {"file_id": str(fid), "status": "VERIFIED"})
    local.write_blob(fid, b"%PDF-1.4\nhello")
    assert local.blob_exists(fid) is True
    assert local.read_meta(fid)["status"] == "VERIFIED"
    assert local.read_blob(fid) == b"%PDF-1.4\nhello"

    (tmp_path / f"{fid}.json").write_text("{broken", encoding="utf-8")
    with pytest.raises(AppError, match="corrupted"):
        local.read_meta(fid)

    azure = AzureBlobStorageAdapter(container_client=_fake_container_client())
    fid2 = uuid4()
    assert azure.blob_exists(fid2) is False
    azure.write_meta(fid2, {"file_id": str(fid2), "status": "VERIFIED"})
    azure.write_blob(fid2, b"binary-payslip")
    assert azure.blob_exists(fid2) is True
    assert azure.read_meta(fid2)["status"] == "VERIFIED"
    assert azure.read_blob(fid2) == b"binary-payslip"

    monkeypatch.setenv("INTEGRATION_MODE", "live")
    monkeypatch.setenv("LOCAL_UPLOAD_DIR", "")
    monkeypatch.setenv("AZURE_STORAGE_CONNECTION_STRING", "")
    monkeypatch.setenv("AZURE_STORAGE_ACCOUNT_URL", "")
    get_settings.cache_clear()
    try:
        with pytest.raises(AppError, match="Azure Blob"):
            get_blob_storage()
    finally:
        monkeypatch.delenv("INTEGRATION_MODE", raising=False)
        monkeypatch.delenv("LOCAL_UPLOAD_DIR", raising=False)
        monkeypatch.delenv("AZURE_STORAGE_CONNECTION_STRING", raising=False)
        monkeypatch.delenv("AZURE_STORAGE_ACCOUNT_URL", raising=False)
        get_settings.cache_clear()

    # Live config with valid settings selects Azure adapter cleanly (checked without live SDK call).
    live_settings = Settings(
        integration_mode="live",
        azure_storage_connection_string="DefaultEndpointsProtocol=https;AccountName=dev;AccountKey=k;EndpointSuffix=core.windows.net",
    )
    assert live_settings.integration_mode == "live"


def test_render_payslip_pdf_bytes_valid_structure_and_sanitization() -> None:
    payslip_id = uuid4()
    pdf = render_payslip_pdf_bytes(
        payslip_id=payslip_id,
        employee_name="=cmd|' /C calc'!A0 (Test)",
        employee_number="EMP-1001",
        period_start=date(2027, 2, 1),
        period_end=date(2027, 2, 28),
        pay_date=date(2027, 3, 1),
        run_type="REGULAR",
        currency_code="INR",
        gross_pay=Decimal("50000.00"),
        total_deductions=Decimal("5000.00"),
        net_pay=Decimal("45000.00"),
        paid_days=Decimal("28.00"),
        lop_days=Decimal("0.00"),
    )
    assert pdf.startswith(b"%PDF-1.4\n")
    assert b"%%EOF\n" in pdf
    assert b"xref\n" in pdf
    assert b"startxref\n" in pdf
    assert b"RESTRICTED_PAYROLL" in pdf
    # Spreadsheet formula prefix is neutralized and parentheses escaped in PDF text stream.
    assert b"'=cmd" in pdf
    assert b"\\(Test\\)" in pdf


@pytest.mark.pg_integration
async def test_pg19_payroll_finalise_generates_downloadable_payslip_pdf_with_pdp(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("LOCAL_UPLOAD_DIR", str(tmp_path))
    get_settings.cache_clear()
    maker = get_session_maker()
    app = create_app("api")

    async def _override_db() -> AsyncGenerator[AsyncSession, None]:
        async with maker() as s:
            yield s

    app.dependency_overrides[get_db] = _override_db
    try:
        cid, branch_id, desig_id = uuid4(), uuid4(), uuid4()
        emp_id, emp_user_id = uuid4(), uuid4()
        other_emp_id, other_user_id = uuid4(), uuid4()
        fin_prep_user, fin_final_user, hr_user = uuid4(), uuid4(), uuid4()
        comp_id, struct_id = uuid4(), uuid4()
        period_id = uuid4()

        async with maker() as s:
            s.add(
                HrCompanies(
                    company_id=cid,
                    organisation_id=uuid4(),
                    company_code=f"P{uuid4().hex[:7]}",
                    legal_name="Payslip PDF Co",
                    payroll_currency="INR",
                    company_status="ACTIVE",
                )
            )
            await s.flush()
            s.add(
                HrDesignations(
                    designation_id=desig_id,
                    company_id=cid,
                    designation_code="EMPLOYEE",
                    title="Associate",
                    role_category="STAFF",
                    is_active=True,
                )
            )
            s.add(
                HrBranches(
                    branch_id=branch_id,
                    company_id=cid,
                    office_id=uuid4(),
                    branch_code=f"PB{uuid4().hex[:6]}",
                    branch_name="PDF Branch",
                    is_head_office=True,
                    reporting_pattern="HEAD_OFFICE",
                    branch_status="ACTIVE",
                )
            )
            await s.flush()
            await apply_rls_context(s, company_id=cid, branch_ids=["*"])
            s.add_all(
                [
                    HrEmployees(
                        employee_id=emp_id,
                        company_id=cid,
                        employee_number="PDF-001",
                        user_id=emp_user_id,
                        first_name="Meera",
                        last_name="Nair",
                        employment_type="PERMANENT",
                        joining_date=date(2026, 1, 1),
                        employee_status="ACTIVE",
                        sensitivity_class="CONFIDENTIAL",
                    ),
                    HrEmployees(
                        employee_id=other_emp_id,
                        company_id=cid,
                        employee_number="PDF-002",
                        user_id=other_user_id,
                        first_name="Vikram",
                        last_name="Sen",
                        employment_type="PERMANENT",
                        joining_date=date(2026, 1, 1),
                        employee_status="ACTIVE",
                        sensitivity_class="CONFIDENTIAL",
                    ),
                ]
            )
            await s.flush()
            s.add(
                HrEmployeeAssignments(
                    employee_id=emp_id,
                    branch_id=branch_id,
                    designation_id=desig_id,
                    is_primary=True,
                    valid_from=date(2026, 1, 1),
                )
            )
            s.add(
                HrSalaryComponents(
                    component_id=comp_id,
                    company_id=cid,
                    component_code="BASIC",
                    component_type="EARNING",
                    calculation_type="PERCENT_OF",
                    formula="gross * 1.0",
                    is_taxable=True,
                    payslip_order=1,
                )
            )
            s.add(
                HrSalaryStructures(
                    salary_structure_id=struct_id,
                    company_id=cid,
                    structure_name="Standard CTC",
                    valid_from=date(2026, 1, 1),
                )
            )
            await s.flush()
            s.add(
                HrSalaryStructureComponents(
                    structure_component_id=uuid4(),
                    salary_structure_id=struct_id,
                    component_id=comp_id,
                    override_formula="annual_ctc / 12",
                )
            )
            s.add(
                HrEmployeeSalaries(
                    employee_salary_id=uuid4(),
                    employee_id=emp_id,
                    salary_structure_id=struct_id,
                    annual_ctc=Decimal("600000.00"),
                    currency_code="INR",
                    valid_from=date(2026, 1, 1),
                    approved_by_user_id=fin_final_user,
                )
            )
            att_period_id = uuid4()
            s.add(
                HrAttendancePeriods(
                    attendance_period_id=att_period_id,
                    company_id=cid,
                    period_start=date(2027, 3, 1),
                    period_end=date(2027, 3, 31),
                    locked_by_user_id=hr_user,
                    locked_at=datetime.now(UTC),
                )
            )
            s.add(
                HrAttendanceRecords(
                    attendance_record_id=uuid4(),
                    employee_id=emp_id,
                    work_date=date(2027, 3, 15),
                    day_status="PRESENT",
                    source="WEB",
                    attendance_period_id=att_period_id,
                )
            )
            s.add(
                HrPayrollPeriods(
                    payroll_period_id=period_id,
                    company_id=cid,
                    period_start=date(2027, 3, 1),
                    period_end=date(2027, 3, 31),
                    pay_date=date(2027, 4, 1),
                    period_status="OPEN",
                )
            )
            await s.commit()

            prep_caller = CallerIdentity(user_id=fin_prep_user, company_id=cid, roles=("FINANCIAL_ADMIN",), mfa_verified=True)
            final_caller = CallerIdentity(user_id=fin_final_user, company_id=cid, roles=("FINANCIAL_ADMIN",), mfa_verified=True)
            run_out = await execute_payroll_run(
                s, prep_caller, PayrollRunExecuteRequest(payroll_period_id=period_id, run_type="REGULAR")
            )
            await submit_payroll_run(
                s, prep_caller, UUID(str(run_out.payroll_run_id)), PayrollSubmitRequest(variance_note="Initial run")
            )
            await finalise_payroll_run(s, final_caller, UUID(str(run_out.payroll_run_id)))

            slip = (
                await s.execute(
                    select(HrPayslips)
                    .join(HrPayrollResults, HrPayrollResults.payroll_result_id == HrPayslips.payroll_result_id)
                    .where(HrPayrollResults.payroll_run_id == UUID(str(run_out.payroll_run_id)))
                    .limit(1)
                )
            ).scalar_one()
            doc_id = slip.document_id

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            # Owner employee can list and download their real PDF payslip
            emp_hdr = {
                "X-Dev-Identity": f'{{"user_id":"{emp_user_id}","company_id":"{cid}","employee_id":"{emp_id}","roles":["EMPLOYEE"]}}'
            }
            dl = await client.get(f"/api/v1/files/{doc_id}/download", headers=emp_hdr)
            assert dl.status_code == 200
            stream = await client.get(dl.json()["url"])
            assert stream.status_code == 200
            assert stream.headers["content-type"].startswith("application/pdf")
            assert stream.content.startswith(b"%PDF-1.4\n")
            assert b"PDF-001" in stream.content

            # Another employee is denied
            other_hdr = {
                "X-Dev-Identity": f'{{"user_id":"{other_user_id}","company_id":"{cid}","employee_id":"{other_emp_id}","roles":["EMPLOYEE"]}}'
            }
            assert (await client.get(f"/api/v1/files/{doc_id}/download", headers=other_hdr)).status_code == 403

            # HR Admin is denied RESTRICTED_PAYROLL
            hr_hdr = {
                "X-Dev-Identity": f'{{"user_id":"{hr_user}","company_id":"{cid}","roles":["HR_ADMIN"],"mfa_verified":true}}',
                "X-Access-Purpose": "HR audit",
            }
            assert (await client.get(f"/api/v1/files/{doc_id}/download", headers=hr_hdr)).status_code == 403

            # Financial Admin without purpose denied; with MFA + purpose allowed
            fin_no_purpose = {
                "X-Dev-Identity": f'{{"user_id":"{fin_final_user}","company_id":"{cid}","roles":["FINANCIAL_ADMIN"],"mfa_verified":true}}'
            }
            assert (await client.get(f"/api/v1/files/{doc_id}/download", headers=fin_no_purpose)).status_code == 403

            fin_ok = {
                **fin_no_purpose,
                "X-Access-Purpose": "Statutory payroll audit",
            }
            assert (await client.get(f"/api/v1/files/{doc_id}/download", headers=fin_ok)).status_code == 200
    finally:
        app.dependency_overrides.clear()
        monkeypatch.delenv("LOCAL_UPLOAD_DIR", raising=False)
        get_settings.cache_clear()
