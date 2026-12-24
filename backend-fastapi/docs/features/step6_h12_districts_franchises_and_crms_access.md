# Feature Doc, Plan & Verification Checklist — Module `H12`: District Offices, Franchises & CRMS Personas (`TG-07` + `H12` R2)

> **Baseline Reference:** [.agents/skills/coding-standards/SKILL.md](file:///c:/Users/DELL/Downloads/HRMS/.agents/skills/coding-standards/SKILL.md)  
> **Skills Applied:** `coding-standards`, `sdlc-requirements`, `sdlc-api-and-pdp`, `sdlc-mcp-tools`, `sdlc-test-and-release`  
> **Traceability:** `REQ-HR-053`–`063` · `HR-FSD-033`–`036` · `HR-SCR-02, 04, 15` · `Module H12 (7 tables)` · `Flows #5, #10, #21`

---

## 1. Submodule Breakdown & Open `[To confirm]` Boundaries

| Submodule | Tables | Requirements & Acceptance Criteria |
| --- | --- | --- |
| **12.1 District Offices & Field Officers (`HR R1`)** | `hr_branch_districts`, `hr_worker_locations` | `REQ-HR-053`–`057` (`HR-FSD-033`, `034`): Max 1 active branch per `district_code`; assign district manager position (`BranchChanged`); `FRANCHISE_STAFF` + `Field Officer` `base_location` (`GEOGRAPHY(Point)` `[To confirm]`); CRMS availability APIs excluding officers on approved leave or separated (`Flow #10`). |
| **12.2 Franchises, Agreements & Territories (`HR R2 [To confirm]`)** | `hr_franchises`, `franchise_agreements`, `franchise_territories` | `REQ-HR-058` (`HR-FSD-035`): Franchise entity (`organisation_id` XREF), agreement requiring `agreement_document_id` before `ACTIVE`, exclusive `district_code` conflict guard, and `FranchiseChanged` outbox event (`Flow #21`). |
| **12.3 CRMS 9-Persona Grants (`HR R1`)** | `hr_persona_catalogue`, `hr_access_grants` | `REQ-HR-059`–`063` (`HR-FSD-036`): Grant/revoke the 9 CRMS personas via shared catalogue; enforce `grantable_by` (`SYSTEM_ADMIN` vs `DEPARTMENT_ADMIN:<DEPT>` `[To confirm]`), mandatory `reason`, non-employee Board persona (`HR-FR-062` `[To confirm]`), and `RoleGranted`/`RoleRevoked` (`Flow #5`). |
| **12.4 MCP Tool Bundling** | `app/mcp/tools_h12.py` | Expose read-only PDP-gated `districts_list_offices`, `districts_list_available_field_officers`, and `crms_list_persona_catalogue` under `channel='AI'`. |

> [!NOTE]
> `HR-FR-055`, `HR-FR-056`, `HR-FR-058`, `HR-FR-061`, and `HR-FR-062` remain flagged `[To confirm]` per [Artifacts/BTPnDNG_Platform.html](file:///c:/Users/DELL/Downloads/HRMS/Artifacts/BTPnDNG_Platform.html) until CRMS/HRMS boundary sign-off.

---

## 2. Implementation Plan

1. **Schemas (`app/schemas/districts.py`):**
   - Submodule 12.1: `BranchDistrictCreate`/`Out`, `DistrictManagerAssignRequest`, `WorkerLocationUpsert`/`Out`, `CrmsDistrictOfficeOut`, `CrmsFieldOfficerOut`.
   - Submodule 12.2: `FranchiseCreate`/`Out`, `FranchiseAgreementCreate`/`Activate`/`Out`, `FranchiseTerritoryCreate`/`Out`.
   - Submodule 12.3: `PersonaCatalogueOut`, `PersonaGrantCreate`, `PersonaRevokeRequest`, `AccessGrantOut`.
2. **Domain Services (`app/services/districts.py`):**
   - Pure validators: `assert_persona_grant_authorized` (checks `grantable_by` rules for `OVERALL_ADMIN`/`SYSTEM_ADMIN` vs `DEPARTMENT_ADMIN:<DEPT>`), `assert_agreement_activatable` (requires `agreement_document_id` and `valid_to >= valid_from`).
   - DB services for district mapping (rejects duplicate active `district_code`), district manager assignment (`BranchChanged`), field officer base location (`EmployeeJoined` / `EmployeeAssignmentChanged`), CRMS availability query (filters out officers with active overlapping `APPROVED` `hr_leave_requests` or `SEPARATED` status), franchise agreements/exclusive territories (`FranchiseChanged`), and CRMS persona grant/revoke (`RoleGranted`/`RoleRevoked`).
3. **Routers & MCP Tools:**
   - `app/api/v1/districts.py` (`/api/v1/districts/*`, `/api/v1/franchises/*`, `/api/v1/crms-access/*`) mounted in `app/api/v1/__init__.py`.
   - `app/mcp/tools_h12.py` registered in `app/mcp/tools.py`.
4. **Tests (`tests/test_h12_districts.py`):**
   - Validate duplicate active `district_code`, coordinate bounds, agreement document requirement for `ACTIVE`, exclusive territory rules, `grantable_by` authority checks (`SYSTEM_ADMIN` vs `DEPARTMENT_ADMIN`), mandatory `reason`, and `FRANCHISE_STAFF` / Board persona handling.

---

## 3. Verification Checklist

### Code Quality (`coding-standards`)
- [x] Pure authorisation/validation rules (`assert_persona_grant_authorized`, `assert_agreement_activatable`) separated from DB I/O.
- [x] Small single-purpose functions with early returns and shallow nesting.

### Functional & Security (`sdlc-requirements`, `sdlc-api-and-pdp`, `sdlc-mcp-tools`)
- [x] Mapping a `district_code` already covered by another active branch raises `ConflictError`.
- [x] Updating district manager position emits `BranchChanged` (IDs/status only).
- [x] `Field Officer` availability endpoint excludes officers on approved leave or `SEPARATED`.
- [x] Exclusive `franchise_territories` conflicts on the same `district_code` raise `ConflictError`; agreements cannot become `ACTIVE` without `agreement_document_id`.
- [x] CRMS persona grants enforce `grantable_by`, require non-empty `reason`, and emit `RoleGranted`/`RoleRevoked`.
- [x] Static verification passes and `tests/test_h12_districts.py` authored for Python 3.11+ execution.
