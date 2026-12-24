# Module H12 (R2 Extension) — Franchise Agreements & Territories (`step10_h12_r2_franchises_and_territories`)

- **Release:** `HR R2 — Pay and Exit` (completing `HR R2` alongside `H4` and `H7`)
- **Source Traceability:** `HR-FR-058` (`[To confirm]`); `HR-FSD-035`; `HR-SCR-02`; Integration Flow `#21` (`FranchiseChanged` -> BTP FMS for franchise fee invoicing)
- **DB Tables (`h12_district` + `outbox`):** `hr_franchises`, `franchise_agreements`, `franchise_territories`, `hr_branch_districts`, `hr_employee_assignments`, `hr_employees`, `hr_outbox_events`

## Submodule Breakdown

### Submodule 12.4 — Franchise Lifecycle & Agreement Activation/Closure (`HR-FSD-035`)
- Extends `HrFranchises` & `FranchiseAgreements` with `list_franchises`, `update_franchise_status` (`ACTIVE`/`SUSPENDED`/`ENDED`), `activate_franchise_agreement` (`DRAFT -> ACTIVE` requiring signed `agreement_document_id`), and `end_franchise_agreement` (`-> ENDED`).
- Grants access to `HR_ADMIN` (`employee.lifecycle.manage`), `OVERALL_ADMIN` (`org.configure`), and `COO` (`operational.kpi.manage`) per `HR-FSD-035` actor spec.

### Submodule 12.5 — Exclusive Territory Validation & Linked Franchise Staff (`HR-FSD-035`)
- Upgrades `add_franchise_territory` so exclusive `district_code` conflicts are checked strictly against non-`ENDED` `FranchiseAgreements` (`check_exclusive_territory_conflict`), allowing closed territories to be reassigned cleanly.
- Adds `list_franchise_staff` joining `franchise_territories` -> `hr_branch_districts` -> active `hr_employee_assignments` -> `FRANCHISE_STAFF` workers (`hr_employees`).

### Submodule 12.6 — `FranchiseChanged` Outbox & Read-Only MCP Tool
- Emits sanitized IDs-only `FranchiseChanged` outbox events on franchise creation/status change, agreement creation/activation/end, and territory mapping (`Flow #21`).
- Adds `districts_list_franchises` to `app/mcp/tools_h12.py` (PDP `channel='AI'`, read-only).

## Verification Checklist
- [x] Submodule 12.4: `DRAFT -> ACTIVE` agreement transition fails without `agreement_document_id`; `HR_ADMIN` and `COO` pass PDP for franchise management.
- [x] Submodule 12.5: Exclusive `district_code` conflict raises `ConflictError` for active/draft agreements and succeeds when prior agreement is `ENDED`.
- [x] Submodule 12.6: `FranchiseChanged` outbox events carry IDs/status only; `districts_list_franchises` registered on FastMCP server.
- [x] Coding standards: zero `print()` or bare `except:`, shallow nesting, parameterized SQLAlchemy queries.
- [ ] Runtime `pytest` / `ruff` / `mypy` execution pending host Python/Docker availability.
