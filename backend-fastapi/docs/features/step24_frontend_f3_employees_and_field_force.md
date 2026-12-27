# Feature Doc, Plan & Verification Checklist — Module `F3`: Employee Master, Profiles, Statutory Unmask & Field Force

> **Skills Applied:** `coding-standards`, `typescript-patterns`, `react-patterns`, `react-testing`, `api-design`, `error-handling`, `modern-security-standards`  
> **Traceability:** `HR-SCR-04`, `HR-FR-008`–`012`, `055`, `056`, `HR-FSD-007`–`009`, `034`  
> **Baseline / Release Scope:** Spec `v1.3` — **Stage C Frontend Module `F3`**

---

## 1. Purpose & Phased Execution Plan

1. **Phase 1 — Typed Employee Master & Field Force Adapters (`src/services/api/employees.ts`):**
   - Strictly typed API adapters for `/api/v1/employees` (`listEmployees`, `listEmployeeOptions`, `createEmployee`, `getEmployee`), `/assignments`, `/statutory-ids` (+ `/unmask` with purpose/MFA), `/bank-accounts`, `/documents` (+ `X-Access-Purpose`), `/change-requests` (+ `/decide` SoD), and `/districts/field-officers` + `base-location` + `/franchises/{id}/staff` (`0` `any`, `<= 350` lines).
2. **Phase 2 — Decompose `Employees.tsx` (`1216`L, `23` `any`):**
   - Extract `src/features/employees/` (`EmployeeDirectoryTable.tsx`, `CreateEmployeeModal.tsx`, `ChangeRequestsQueue.tsx`, `<= 350`L each, `0` `any`) backed exclusively by `/api/v1/employees*` and `/api/v1/org/*`.
3. **Phase 3 — Decompose `EmployeeProfiles.tsx` (`912`L, `21` `any`):**
   - Extract `EmployeeAssignmentsPanel.tsx`, `StatutoryAndBankPanel.tsx` (masked by default; purpose modal + MFA unmask audit), and `EmployeeDocumentsPanel.tsx` (`uploadFile` + `openFile` with `X-Access-Purpose`).
4. **Phase 4 — `WorkLocations.tsx` (`311`L, `4` `any`), `AccountManagement.tsx` (`751`L, `21` `any`), `en`/`ta` i18n & Allowlist Ratchet:**
   - Rewire `WorkLocations.tsx` to `/districts/offices` & `/districts/field-officers/*`, replace `AccountManagement.tsx` Express provisioning with read-only Shared Core provisioning view, prune `F3` entries from `standards_allowlist.json`, and pass all gates.

---

## 2. Verification Checklist

### Phase 1 — Typed Employee & Field Force Adapters
- [x] Create `frontend/src/services/api/employees.ts` matching `backend-fastapi/app/api/v1/employees.py`, `schemas/employees.py`, and `districts.py` field-officer contracts verbatim (`0` `any`, `<= 350` lines).
- [x] Verify MSW contract tests in `frontend/src/test/f3Phase1EmployeesAdapters.test.tsx` (`RED -> GREEN`).
- [x] Verify `npm.cmd test`, `npm.cmd run typecheck`, `npm.cmd run lint`, and `npm.cmd run build` pass cleanly.

### Phase 2 — Decompose `Employees.tsx`
- [x] Decompose `frontend/src/pages/Employees.tsx` (`1216`L, `23` `any` -> `<= 120`L, `0` `any`) into `frontend/src/features/employees/EmployeeDirectoryTable.tsx`, `CreateEmployeeModal.tsx`, `ChangeRequestsQueue.tsx`, and typed compatibility `legacyEmployeeFields.ts` (`0` `any`).
- [x] Retire legacy Express `/admin/*`, client `pdf-lib` & DOCX XML parsers from `Employees.tsx`, wiring directly to `/api/v1/employees*` and `/api/v1/org/*`.
- [x] Prune `src/pages/Employees.tsx` from both `legacy_frontend_files` and `legacy_frontend_explicit_any` in `backend-fastapi/scripts/standards_allowlist.json`.
- [x] Verify Vitest + MSW + `axe-core` tests in `frontend/src/test/f3Phase2EmployeesDirectory.test.tsx`, plus `typecheck`, `lint`, and `build`.

### Phase 3 — Decompose `EmployeeProfiles.tsx`
- [x] Decompose `frontend/src/pages/EmployeeProfiles.tsx` (`912`L, `21` `any` -> `<= 160`L, `0` `any`) into `frontend/src/features/employees/EmployeeAssignmentsPanel.tsx`, `StatutoryAndBankPanel.tsx` (masked by default; purpose modal + MFA unmask audit), and `EmployeeDocumentsPanel.tsx` (`uploadFile` + `openFile` with `X-Access-Purpose`), retiring all legacy Express/base64 photo hacks.
- [x] Prune `src/pages/EmployeeProfiles.tsx` from both `legacy_frontend_files` and `legacy_frontend_explicit_any` in `backend-fastapi/scripts/standards_allowlist.json`.
- [x] Verify Vitest + MSW + `axe-core` tests in `frontend/src/test/f3Phase3EmployeeProfiles.test.tsx`, plus `typecheck`, `lint`, and `build`.

### Phase 4 — `WorkLocations.tsx`, `AccountManagement.tsx`, `i18n` & Exit Gate
- [x] Rewire `frontend/src/pages/WorkLocations.tsx` (`328`L, `4` `any` -> `<= 220`L, `0` `any`) + extracted `frontend/src/features/employees/FieldForceModals.tsx` exclusively to FastAPI `/api/v1/districts/offices`, `/api/v1/districts/mappings`, `/api/v1/districts/field-officers`, `/api/v1/districts/field-officers/{id}/base-location`, `/api/v1/franchises`, `/api/v1/franchises/{id}/staff`, and `/api/v1/org/branches`.
- [x] Replace legacy Express provisioning in `frontend/src/features/accounts/AccountManagement.tsx` (`751`L, `21` `any` -> `<= 140`L, `0` `any`) with a read-only Shared Core provisioning & CRMS access governance overview backed by `/api/v1/crms-access/personas` & `/api/v1/crms-access/grants`.
- [x] Remove orphaned `frontend/src/features/employees/legacyEmployeeFields.ts` and its re-export in `frontend/src/pages/Employees.tsx`.
- [x] Add `en` / `ta` translations in `frontend/src/hooks/i18n.tsx` for `Employees`, `EmployeeProfiles`, `WorkLocations`, and `AccountManagement` (`loc.*`, `emp.*`, `prof.*`, `acct.*`).
- [x] Prune `src/features/accounts/AccountManagement.tsx` and `src/pages/WorkLocations.tsx` from `backend-fastapi/scripts/standards_allowlist.json`.
- [x] Verify Vitest + MSW + `axe-core` tests in `frontend/src/test/f3Phase4WorkLocationsAccountsAndI18n.test.tsx`, plus full `npm.cmd test`, `typecheck`, `lint`, and `build`.
