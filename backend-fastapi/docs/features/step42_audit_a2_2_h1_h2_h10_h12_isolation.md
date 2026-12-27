# Step 42 — Audit Module A2, Phase A2.2: H1, H2, H10 & H12 Tenant Isolation, Encryption, SoD & Audit Trails

**Scope:** Enterprise API, Authorization & Resilience Audit — Phase A2.2 (`H1` Organisation & Board, `H2` Employees/Sensitive/Self-Service, `H10` Governance & AI Proxy, `H12` Districts/Franchises/CRMS Personas).

## TDD Verification Checklist

- [x] **H1 Tenant Read/Write Isolation (`org.py`, `entities.py`, `positions.py`, `board.py`):**
  - `GET /api/v1/org/companies` scoped strictly to `caller.company_id`.
  - `GET /api/v1/org/branches|designations|grades?company_id=<OTHER>` rejected with `403 TENANT_MISMATCH`.
  - `POST /api/v1/org/branches|departments|designations|grades|positions` and `/board/members|meetings` reject `payload.company_id != caller.company_id` with `403 TENANT_MISMATCH`.
  - `create_position` and `create_reporting_line` validate all referenced entities belong to `caller.company_id`.
- [x] **H12 Franchise Organisation Isolation & Field Officer / CRMS ABAC (`districts.py`, `franchises.py`, `personas.py`):**
  - `create_franchise`, `list_franchises`, `update_franchise_status`, `create_franchise_agreement`, `activate_franchise_agreement`, `end_franchise_agreement`, `add_franchise_territory`, `list_franchise_staff` enforce caller company's `organisation_id`.
  - `upsert_worker_base_location` enforces branch-scoped employee access (`BRANCH_MANAGER` of Branch A blocked from updating Branch B officer -> `403`).
  - `_grant_employee_persona` enforces branch scope when non-admin department admin grants non-district persona.
- [x] **H10 Governance & AI Proxy Protection (`governance.py`):**
  - `POST /api/v1/governance/ai-interactions` rejects inactive or roleless callers (`403`) and blocks referencing another user's `decision_id`.
  - Dual-control role-mapping approval (`SOD_VIOLATION` -> `403`) and recertification self-decision (`SOD_VIOLATION` -> `403`) verified live on PG19.
- [x] **H2 Sensitive Encryption, Existence-Oracle Prevention & SoD (`sensitive.py`, `self_service.py`):**
  - `unmask_statutory_id` evaluates `hr.statutory.unmask` PDP before existence check so unauthorized/no-MFA callers get `403` + `hr_policy_decisions` `DENY` instead of `404` oracle.
  - All H2 write paths (`upsert_statutory_id`, `add_bank_account`, `register_employee_document`) apply `apply_caller_rls_context`.
  - PG19 end-to-end check confirms AES-256-GCM ciphertext hides plaintext PAN, duplicate hash -> `409`, MFA + purpose unmask writes `HrPolicyDecisions` + `HrRestrictedAccessLog`, and change-request self-decision returns `403 SOD_VIOLATION`.
- [x] **Full Verification Gates:**
  - `python scripts/check_coding_standards.py` (`0` violations), `ruff check .` (clean), `mypy app scripts` (`0` issues across `151` files), and full `uv run pytest -v` (`287 passed in 111.79s`) pass cleanly after refactor (`ADR-0015` recorded).
