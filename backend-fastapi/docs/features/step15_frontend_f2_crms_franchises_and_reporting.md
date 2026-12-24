# Frontend Module F2 — CRMS Persona Grants, Franchises & HR-SCR-16 Executive Reporting (`step15_frontend_f2_crms_franchises_and_reporting`)

- **Release:** Cross-release Frontend Cutover (`HR R1`–`R3`)
- **Source Traceability:** `HR-SCR-02` (Franchises/Territories), `HR-SCR-15` (CRMS Persona Grants), `HR-SCR-16` (Executive Dashboards `group_size >= 5` & Purpose-Logged Exports), `HRMS SRS §8` (`en` / `ta`)

## Submodule Breakdown

### Submodule F2.1 — Typed FastAPI v1 Adapters & Bilingual i18n (`hrmsApi.ts`, `i18n.tsx`)
- Extends `frontend/src/services/hrmsApi.ts` with zero-`any` typed methods for:
  - Franchises & Territories (`fetchFranchises`, `updateFranchiseStatus`)
  - CRMS Persona Catalogue & Grants (`fetchPersonas`, `grantCrmsPersona`, `revokeCrmsPersona`)
  - Executive Summary & Audited Exports (`fetchExecutiveSummary`, `fetchExportJobs`, `createExportJob`, `refreshProjections`)
- Adds bilingual `en` / `ta` strings in `frontend/src/hooks/i18n.tsx` for CRMS Access, Franchises, and `HR-SCR-16`.

### Submodule F2.2 — `HR-SCR-15` CRMS Personas & `HR-SCR-02` Franchises Page (`CrmsAccess.tsx`)
- Creates `frontend/src/pages/CrmsAccess.tsx` (`/crms-access`), displaying the 9 CRMS personas, System/Dept Admin grant workflow (with mandatory `reason`, `employee_id`/`board_member_id`, and `DISTRICT` scope office), and Franchise Agreements/Territories view.
- Registers lazy route in `App.tsx` and navigation entry in `Layout.tsx`.

### Submodule F2.3 — `HR-SCR-16` Executive Summary (`group_size >= 5`) & Audited Exports (`Analytics.tsx`)
- Adds a dedicated `Executive Summary & Audited Exports (HR-SCR-16)` tab in `frontend/src/pages/Analytics.tsx` validating the `<= 366`-day range cap, rendering `group_size < 5` small-cell suppression counts, requiring `purpose` for exports (masked by default), and listing export expiry status (`expires_at`).

## Verification Checklist
- [x] Submodule F2.1: `hrmsApi.ts` exports strictly typed interfaces and fetchers with zero `any`; `i18n.tsx` covers `en`/`ta` labels for `crms.*` & `rep.*`.
- [x] Submodule F2.2: `/crms-access` route registered in `App.tsx` & `Layout.tsx`; mandatory `reason` & subject XOR enforced.
- [x] Submodule F2.3: `Analytics.tsx` enforces `<= 366` days before calling `POST /reports/executive-summary` & `POST /reports/exports` and displays `group_size < 5` suppression badge.
- [x] Frontend build verification: `npm.cmd run typecheck` and `npm.cmd run build` exit `0` (336 modules built in 373ms).
