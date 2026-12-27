"""Pure-Python deterministic formula-safe PDF 1.4 renderer for published payslips."""

from __future__ import annotations

# @nist si-10 "Neutralize formula prefixes and escape PDF text stream literals"
from datetime import date, datetime
from decimal import Decimal
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.models.h2_employees import HrEmployees
from app.models.h4_lifecycle import HrSeparations
from app.models.h7_payroll import HrPayrollPeriods, HrPayrollResults, HrPayrollRuns, HrPayslips
from app.services.files import save_generated_document

_FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")


def _sanitize_field(value: str) -> str:
    cleaned = "".join(ch if 32 <= ord(ch) <= 126 else "?" for ch in value.strip())
    if cleaned.startswith(_FORMULA_PREFIXES):
        return f"'{cleaned}"
    return cleaned


def _safe_text(value: str) -> str:
    cleaned = _sanitize_field(value)
    return cleaned.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def _build_pdf_document(lines: list[str]) -> bytes:
    stream_cmds = ["BT", "/F1 11 Tf", "50 760 Td", "16 TL"]
    for idx, line in enumerate(lines):
        if idx == 0:
            stream_cmds.append(f"({line}) Tj")
        else:
            stream_cmds.append(f"T* ({line}) Tj")
    stream_cmds.append("ET")
    stream_bytes = "\n".join(stream_cmds).encode("latin-1")

    objects = [
        b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
        (
            b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] "
            b"/Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n"
        ),
        b"4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
        (
            f"5 0 obj\n<< /Length {len(stream_bytes)} >>\nstream\n".encode("latin-1")
            + stream_bytes
            + b"\nendstream\nendobj\n"
        ),
    ]

    header = b"%PDF-1.4\n"
    offsets: list[int] = []
    body = bytearray(header)
    for obj in objects:
        offsets.append(len(body))
        body.extend(obj)

    xref_offset = len(body)
    xref_lines = [f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n"]
    xref_lines.extend(f"{offset:010d} 00000 n \n" for offset in offsets)
    trailer = (
        f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\n"
        f"startxref\n{xref_offset}\n%%EOF\n"
    )
    body.extend("".join(xref_lines).encode("latin-1"))
    body.extend(trailer.encode("latin-1"))
    return bytes(body)


def render_payslip_pdf_bytes(
    *,
    payslip_id: UUID,
    employee_name: str,
    employee_number: str,
    period_start: date,
    period_end: date,
    pay_date: date,
    run_type: str,
    currency_code: str,
    gross_pay: Decimal,
    total_deductions: Decimal,
    net_pay: Decimal,
    paid_days: Decimal,
    lop_days: Decimal,
) -> bytes:
    """Render a deterministic, formula-safe PDF 1.4 payslip artifact."""
    safe_emp_no = _sanitize_field(employee_number)
    safe_emp_name = _sanitize_field(employee_name)
    safe_run_type = _sanitize_field(run_type)
    safe_currency = _sanitize_field(currency_code)
    lines = [
        _safe_text("BTP HRMS - Official Payslip (RESTRICTED_PAYROLL)"),
        _safe_text(f"Payslip ID: {payslip_id}"),
        _safe_text(f"Employee: {safe_emp_no} - {safe_emp_name}"),
        _safe_text(f"Pay Period: {period_start.isoformat()} to {period_end.isoformat()} ({safe_run_type})"),
        _safe_text(f"Pay Date: {pay_date.isoformat()} | Currency: {safe_currency}"),
        _safe_text(f"Paid Days: {paid_days:.2f} | LOP Days: {lop_days:.2f}"),
        _safe_text(f"Gross Earnings: {safe_currency} {gross_pay:.2f}"),
        _safe_text(f"Total Deductions: {safe_currency} {total_deductions:.2f}"),
        _safe_text(f"Net Payable: {safe_currency} {net_pay:.2f}"),
        _safe_text("Classification: RESTRICTED_PAYROLL - Authorized recipient access only."),
    ]
    return _build_pdf_document(lines)


async def _load_employee_payslip_profiles(
    session: AsyncSession, emp_ids: set[UUID]
) -> dict[UUID, tuple[UUID | None, str, str]]:
    if not emp_ids:
        return {}
    rows = (
        await session.execute(
            select(
                HrEmployees.employee_id,
                HrEmployees.user_id,
                HrEmployees.employee_number,
                HrEmployees.first_name,
                HrEmployees.last_name,
            ).where(HrEmployees.employee_id.in_(emp_ids))
        )
    ).all()
    return {
        emp_id: (uid, emp_no, f"{first} {last or ''}".strip())
        for emp_id, uid, emp_no, first, last in rows
    }


async def _mark_fnf_separations_calculated(session: AsyncSession, employee_id: UUID) -> None:
    seps = (
        await session.execute(
            select(HrSeparations).where(
                HrSeparations.employee_id == employee_id,
                HrSeparations.fnf_status == "PENDING",
            )
        )
    ).scalars().all()
    for sep in seps:
        sep.fnf_status = "CALCULATED"


def _store_payslip_pdf_doc(
    caller: CallerIdentity,
    *,
    payslip_id: UUID,
    res_row: HrPayrollResults,
    run_type: str,
    period: HrPayrollPeriods,
    emp_user_id: UUID | None,
    emp_no: str,
    emp_name: str,
) -> UUID:
    pdf_bytes = render_payslip_pdf_bytes(
        payslip_id=payslip_id,
        employee_name=emp_name,
        employee_number=emp_no,
        period_start=period.period_start,
        period_end=period.period_end,
        pay_date=period.pay_date,
        run_type=run_type,
        currency_code=res_row.currency_code,
        gross_pay=res_row.gross_pay,
        total_deductions=res_row.total_deductions,
        net_pay=res_row.net_pay,
        paid_days=res_row.paid_days,
        lop_days=res_row.lop_days,
    )
    return save_generated_document(
        caller,
        filename=f"payslip_{emp_no}_{period.pay_date.isoformat()}.pdf",
        content_type="application/pdf",
        data=pdf_bytes,
        purpose="payslip",
        owner_user_id=emp_user_id or caller.user_id,
        company_id=caller.company_id,
    )


async def publish_payslips_for_run(
    session: AsyncSession,
    *,
    caller: CallerIdentity,
    run: HrPayrollRuns,
    period: HrPayrollPeriods,
    now: datetime,
) -> tuple[int, list[tuple[UUID, UUID]]]:
    """Generate formula-safe PDF payslips, persist blobs, and insert HrPayslips rows."""
    results = (
        await session.execute(select(HrPayrollResults).where(HrPayrollResults.payroll_run_id == run.payroll_run_id))
    ).scalars().all()
    emp_profiles = await _load_employee_payslip_profiles(session, {row.employee_id for row in results})
    payslip_targets: list[tuple[UUID, UUID]] = []
    for res_row in results:
        payslip_id = uuid4()
        uid, emp_no, emp_name = emp_profiles.get(res_row.employee_id, (None, str(res_row.employee_id), "Employee"))
        doc_id = _store_payslip_pdf_doc(
            caller,
            payslip_id=payslip_id,
            res_row=res_row,
            run_type=run.run_type,
            period=period,
            emp_user_id=uid,
            emp_no=emp_no,
            emp_name=emp_name,
        )
        session.add(
            HrPayslips(
                payslip_id=payslip_id,
                payroll_result_id=res_row.payroll_result_id,
                document_id=doc_id,
                published_at=now,
            )
        )
        if uid is not None:
            payslip_targets.append((uid, payslip_id))
        if run.run_type == "FNF":
            await _mark_fnf_separations_calculated(session, res_row.employee_id)
    return len(results), payslip_targets
