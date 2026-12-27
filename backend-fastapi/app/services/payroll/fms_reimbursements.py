"""Idempotent FMS ExpenseApproved reimbursement consumption for payroll runs (D1.2)."""

from __future__ import annotations

import logging
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from typing import Any
from uuid import UUID

from sqlalchemy import Select, exists, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ValidationAppError
from app.models.outbox import HrInboxEvent, HrInboxEventConsumption
from app.services.statutory import TWO_DP, ZERO

logger = logging.getLogger(__name__)

FMS_EXPENSE_PAYROLL_CONSUMER = "PAYROLL_EXPENSE_REIMB"


def _build_pending_expense_stmt(employee_id: UUID) -> Select[HrInboxEvent]:
    already_consumed = exists(
        select(HrInboxEventConsumption.message_id).where(
            HrInboxEventConsumption.message_id == HrInboxEvent.message_id,
            HrInboxEventConsumption.consumer_name == FMS_EXPENSE_PAYROLL_CONSUMER,
        )
    )
    return (
        select(HrInboxEvent)
        .where(
            HrInboxEvent.event_type == "ExpenseApproved",
            HrInboxEvent.payload["employee_id"].astext == str(employee_id),
            HrInboxEvent.payload["reimbursement_route"].astext == "PAYROLL",
            ~already_consumed,
        )
        .order_by(HrInboxEvent.processed_at.asc(), HrInboxEvent.message_id.asc())
        .with_for_update()
    )


def _parse_expense_amount(payload: dict[str, Any]) -> Decimal:
    try:
        amount = Decimal(str(payload.get("approved_amount", "0.00")))
    except InvalidOperation as exc:
        raise ValidationAppError("Malformed approved_amount in FMS reimbursement event.") from exc
    if amount < ZERO:
        raise ValidationAppError("Negative approved_amount in FMS reimbursement event.")
    return amount


def _matches_target_reimbursement(
    data: dict[str, Any], target_emp: str, company_id: UUID | None
) -> bool:
    if data.get("employee_id") != target_emp or data.get("reimbursement_route") != "PAYROLL":
        return False
    payload_cid = data.get("company_id")
    # @nist ac-3 "Enforce tenant isolation when inbound payload carries company_id"
    if company_id is not None and payload_cid is not None and str(payload_cid) != str(company_id):
        logger.warning(
            "Skipping cross-tenant ExpenseApproved event for employee=%s (payload company=%s, caller company=%s)",
            target_emp,
            payload_cid,
            company_id,
        )
        return False
    return True


async def consume_pending_fms_reimbursements(
    session: AsyncSession,
    employee_id: UUID,
    *,
    company_id: UUID | None = None,
    payroll_run_id: UUID | None = None,
) -> tuple[Decimal, list[str]]:
    """Sum unconsumed FMS ExpenseApproved payroll reimbursements and record consumption."""
    inbox_rows = (await session.execute(_build_pending_expense_stmt(employee_id))).scalars().all()
    target_emp = str(employee_id)
    validated: list[tuple[str | None, Decimal]] = []

    for row in inbox_rows:
        data = row.payload or {}
        if not _matches_target_reimbursement(data, target_emp, company_id):
            continue
        validated.append((getattr(row, "message_id", None), _parse_expense_amount(data)))

    total = ZERO
    consumed_ids: list[str] = []
    for msg_id, amount in validated:
        total += amount
        if msg_id and company_id is not None and payroll_run_id is not None:
            session.add(
                HrInboxEventConsumption(
                    message_id=msg_id,
                    consumer_name=FMS_EXPENSE_PAYROLL_CONSUMER,
                    company_id=company_id,
                    payroll_run_id=payroll_run_id,
                )
            )
            consumed_ids.append(msg_id)

    return total.quantize(TWO_DP, rounding=ROUND_HALF_UP), consumed_ids
