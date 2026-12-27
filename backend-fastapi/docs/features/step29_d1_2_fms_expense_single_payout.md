# Feature Doc, Plan & Verification Checklist — Module `D1`, Phase `D1.2`: FMS `ExpenseApproved` Idempotent Consumption

> **Skills Applied:** `coding-standards`, `error-handling`, `api-design`, `database-standards`, `modern-security-standards`, `event-driven-standards`  
> **Traceability:** `HR-FR-035`, `HR-FSD-026`, Integration Flow `#20`, Stage D — Module `D1`, Phase `D1.2`

---

## 1. Purpose & Design

- **Defect Fixed:** `_sum_pending_fms_reimbursements` in `app/services/payroll/calculator.py` previously summed every `HrInboxEvent(event_type="ExpenseApproved")` unconditionally across every payroll run, double-paying approved expense reimbursements on subsequent runs.
- **Schema (`alembic/versions/0004_r1_inbox_consumptions.py`, `app/models/outbox.py`):**
  - Create RLS-protected ledger table `hr_inbox_event_consumptions` (`consumption_id`, `message_id` FK -> `hr_inbox_events`, `consumer_name`, `company_id` FK -> `hr_companies`, `payroll_run_id` FK -> `hr_payroll_runs`, `consumed_at`) with unique constraint `(message_id, consumer_name)` enforcing database-level single consumption even under concurrent payroll runs.
  - Preserves original `HrInboxEvent` rows untouched so `H11` `EXPENSE_TOTAL` reporting (`refresh_exports.py`) stays intact.
- **Service Logic (`app/services/payroll/fms_reimbursements.py`, `app/services/payroll/calculator.py`):**
  - Select unconsumed `ExpenseApproved` inbox events via `~EXISTS(hr_inbox_event_consumptions)` locked with `.with_for_update()`.
  - Enforce tenant `company_id` matching when `payload.company_id` is present, validate `Decimal` amounts cleanly, and record `HrInboxEventConsumption` + `message_ids` in `FMS_REIMB` `calculation_basis` inside the same payroll run transaction.

## 2. Verification Checklist

- [x] New TDD test `tests/test_d1_2_fms_reimbursement_consumption.py` failed (`RED`: `run2.gross_total == Decimal('101200.00') != Decimal('100000.00')`) before fix.
- [x] Alembic `0004_r1_inbox_consumptions` applies cleanly (`alembic upgrade head` -> `0004_r1_inbox_consumptions (head)`).
- [x] `consume_pending_fms_reimbursements` pays approved expense in Run #1 once (`FMS_REIMB` + `HrInboxEventConsumption`), Run #2 computes `0.00` extra reimbursement (`Decimal('100000.00')`), cross-company payloads & `DIRECT_BANK` routes are excluded, DB unique constraint blocks duplicates (`IntegrityError`), and `refresh_reporting_projections` still reports `EXPENSE_TOTAL`.
- [x] `check_coding_standards.py` (`0` violations), `ruff`, `mypy` (`143` source files, `0` issues), and full `uv run pytest -v` (`236 passed in 21.75s`) pass with `0` failures.
