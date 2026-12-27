# Feature Doc, Plan & Verification Checklist — Module `D2`, Phase `D2.1`: Lifecycle & Payroll `ConnectorBundle` Wiring

> **Skills Applied:** `coding-standards`, `error-handling`, `api-design`, `database-standards`, `modern-security-standards`, `event-driven-standards`, `compliance-standards`  
> **Traceability:** `HR-FR-021`, `HR-FR-033`, `HR-FR-061`, Flows `#5`, `#10`, `#19`, `#23`, `#24`, Stage D — Module `D2`, Phase `D2.1`

---

## 1. Purpose & Design

- **Gap Closed:** `apply_lifecycle_event` (`MOVER`), `execute_leaver_exit` (`LEAVER <= 1h`), and `finalise_payroll_run` previously queued transactional `hr_outbox_events` only, without triggering real-time `ConnectorBundle` dispatches (`shared_core`, `crms`, `fms`, `sales_notify`) when executed via FastAPI endpoints or direct service calls.
- **Lifecycle Connectors (`app/services/lifecycle/connectors.py`, `transfers.py`, `separations.py`, `api/v1/lifecycle.py`):**
  - Inject optional `connectors: ConnectorBundle | None = None` (`Depends(get_connectors)` in FastAPI routes).
  - After atomic DB commit of DB mutations + `hr_outbox_events`:
    - `apply_lifecycle_event`: dispatches `shared_core.submit_access_request` (`MOVER`), `crms.publish_persona_delta` (revoke old branch + activate new branch district deltas), `shared_core.write_audit_event`, and `sales_notify.send_notification`.
    - `execute_leaver_exit`: dispatches `shared_core.submit_access_request` (`LEAVER` with `<= 1h` SLA deadline), `crms.publish_persona_delta` (`REVOKED`), `crms.notify_officer_availability` (`SEPARATED`), and `shared_core.write_audit_event`.
- **Payroll Finalisation Connectors (`app/services/payroll/runs.py`, `api/v1/payroll.py`):**
  - Inject optional `connectors: ConnectorBundle | None = None` into `finalise_payroll_run`.
  - After atomic DB commit (`FINALISED` + payslips + `PayrollFinalised` outbox): dispatch `fms.notify_payroll_finalised`, reference-only `sales_notify.send_notification` (`HR_PAYSLIP_PUBLISHED`, zero PII/salary values), and `shared_core.write_audit_event`.
- **Resilience (`error-handling` & `event-driven-standards`):** Connector network exceptions after DB commit log contextual warnings with correlation IDs and leave the durable outbox rows intact for worker retry.

## 2. Verification Checklist

- [x] TDD RED `tests/test_d2_1_connector_wiring.py` failed (`TypeError: got an unexpected keyword argument 'connectors'`) before implementation.
- [x] `apply_lifecycle_event`, `execute_leaver_exit`, and `finalise_payroll_run` accept `connectors` (`Depends(get_connectors)` on routes) and emit `shared_core`, `crms`, `fms`, and reference-only `sales_notify` calls cleanly with zero PII/salary leakage.
- [x] Outbox durability holds when a connector raises `UpstreamUnavailableError` post-commit (`PayrollFinalised` outbox row + `FINALISED` run remain committed).
- [x] `check_coding_standards.py` (`0` violations), `ruff` (`All checks passed!`), `mypy` (`145` source files, `0` issues), and `uv run pytest -v` (`240 passed in 38.40s`) pass cleanly.
