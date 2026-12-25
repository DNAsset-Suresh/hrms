"""Employee Master, Sensitive PII Encryption, Bank Tokens & Self-Service package (Module H2)."""

from app.services.employee.directory import (
    create_assignment,
    create_employee,
    enforce_employee_access,
    get_employee_profile,
    load_employee_and_primary_assignment,
    to_employee_out,
)
from app.services.employee.self_service import (
    MAX_EMERGENCY_CONTACTS,
    add_self_contact,
    decide_change_request,
    enforce_emergency_contact_limit,
    submit_change_request,
)
from app.services.employee.sensitive import (
    add_bank_account,
    list_masked_statutory_ids,
    read_employee_document,
    register_employee_document,
    unmask_statutory_id,
    upsert_statutory_id,
)

__all__ = [
    "MAX_EMERGENCY_CONTACTS",
    "add_bank_account",
    "add_self_contact",
    "create_assignment",
    "create_employee",
    "decide_change_request",
    "enforce_emergency_contact_limit",
    "enforce_employee_access",
    "get_employee_profile",
    "list_masked_statutory_ids",
    "load_employee_and_primary_assignment",
    "read_employee_document",
    "register_employee_document",
    "submit_change_request",
    "to_employee_out",
    "unmask_statutory_id",
    "upsert_statutory_id",
]
