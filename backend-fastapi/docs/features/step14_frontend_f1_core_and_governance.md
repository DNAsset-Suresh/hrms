# Frontend Module F1 — FastAPI Adapter, English/Tamil i18n & New BTP Governance/AI/Org/FMS Screens (`step14_frontend_f1_core_and_governance`)

- **Release:** Cross-release Frontend Cutover (`HR R1`–`R3`)
- **Source Traceability:** `HR-SCR-03`, `HR-SCR-12 (FMS-SCR-09)`, `HR-SCR-14`, `HR-SCR-15`, `HRMS SRS §8` (English + Tamil localization, WCAG 2.2 AA)

## Submodule Breakdown

### Submodule F1.1 — Vite FastAPI Proxy & Strict FastAPI Client (`vite.config.ts`, `api.ts`, `hrmsApi.ts`)
- Redirects Vite dev/preview proxy from legacy Express port `5000` to FastAPI `http://localhost:8000` (`VITE_API_TARGET` override supported).
- Extends `frontend/src/services/api.ts` with in-memory bearer/dev-identity header support (zero `localStorage` storage of PII or credentials).
- Adds strictly typed `frontend/src/services/hrmsApi.ts` wrappers for FastAPI v1 endpoints (`/governance/*`, `/ai/*`, `/org/*`, `/districts/*`, `/payroll/fms-projections`, `/reports/*`).

### Submodule F1.2 — Bilingual English & Tamil (`en` / `ta`) i18n Provider (`i18n.tsx`)
- Creates `I18nProvider` + `useI18n()` in `frontend/src/hooks/i18n.tsx` updating `<html lang="en|ta">` and persisting only the UI language preference (`hrms-lang`).
- Adds an accessible `EN | தமிழ்` switcher into `Layout.tsx` topbar.

### Submodule F1.3 — `HR-SCR-14`, `HR-SCR-15` & `HR-SCR-03` Pages
- `frontend/src/pages/GovernancePolicy.tsx` (`HR-SCR-14`): Sensitivity classes (`hr_sensitivity_classes`), role boundary matrix (`ROLE_POLICIES`), and interactive Policy Test Harness (`POST /api/v1/governance/policy-test`).
- `frontend/src/pages/AiAssistant.tsx` (`HR-SCR-15`): `1–2000` char prompt UI calling `POST /api/v1/ai/chat`, displaying PDP decision/reason class, sources, `HIGH_IMPACT_ACTION` UI guidance, and redacted history (`GET /api/v1/ai/interactions`).
- `frontend/src/pages/OrgChart.tsx` (`HR-SCR-03`): Organisation branches, solid vs dotted reporting lines (`GET /api/v1/org/chart`), and CRMS district offices (`GET /api/v1/districts/offices`).

### Submodule F1.4 — `HR-SCR-12` (`FMS-SCR-09`) Embedded Expense Boundary
- Updates `frontend/src/pages/Expenses.tsx` with the BTP FMS boundary banner and read-only HRMS projection view (`GET /api/v1/payroll/fms-projections`), enforcing `H8 -> F5` ownership separation.

## Verification Checklist
- [x] Submodule F1.1: `vite.config.ts` targets port `8000`; `hrmsApi.ts` contains strictly typed contracts with zero `any`.
- [x] Submodule F1.2: `EN | தமிழ்` toggle updates `document.documentElement.lang` and localizes core/new screen headings.
- [x] Submodule F1.3: `/governance`, `/ai-assistant`, and `/org-chart` lazy-loaded in `App.tsx` and reachable in `Layout.tsx`.
- [x] Submodule F1.4: `Expenses.tsx` embeds `FMS-SCR-09` boundary guidance and HRMS projection preview.
- [x] Frontend build verification: `npm.cmd run typecheck` and `npm.cmd run build` exit `0` (335 modules built in 1.61s).
