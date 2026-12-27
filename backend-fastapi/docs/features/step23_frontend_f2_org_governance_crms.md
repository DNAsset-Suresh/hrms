# Feature Doc, Plan & Verification Checklist — Module `F2`: Org Setup, Board, Governance & CRMS Access

> **Skills Applied:** `coding-standards`, `typescript-patterns`, `react-patterns`, `react-testing`, `api-design`, `error-handling`, `modern-security-standards`  
> **Traceability:** `HR-SCR-01`, `02`, `03`, `14`, `15 (CRMS)`, `HR-FR-001`–`007`, `041`–`046`, `053`, `059`–`063`  
> **Baseline / Release Scope:** Spec `v1.3` — **Stage C Frontend Module `F2`**

---

## 1. Purpose & Phased Execution Plan

1. **Phase 1 — Typed Org, Board, Governance & CRMS Adapters:**
   - Create shared query-string helper `frontend/src/services/api/queryString.ts`.
   - Create `frontend/src/services/api/org.ts` covering companies, branches (open/close), departments, teams, designations, grades, positions, solid/dotted reporting lines, org chart + `exportOrgChart` (`json`/`csv`/`svg`), and board members/meetings/documents.
   - Create `frontend/src/services/api/governance.ts` covering sensitivity classes, role policies, non-mutating policy simulation, role mappings CRUD + SoD approval, quarterly recertifications, policy decisions log, restricted access logs, CRMS personas & grants (list/grant/revoke), district offices, and franchises/agreements/territories.
2. **Phase 2 — `Settings.tsx` (`538`L, `22` `any`) & `OrgChart.tsx` Decomposition:**
   - Split `Settings.tsx` into modular `src/features/org/` panels (`CompanyBranchPanel.tsx`, `DepartmentTeamPanel.tsx`, `DesignationPositionPanel.tsx`, `BoardGovernancePanel.tsx` <= 350L each, `0` `any`), retiring legacy Express `/admin/*` calls.
   - Upgrade `OrgChart.tsx` (`HR-SCR-03`) with line-type filters, reporting line create/close controls, and `GET /org/chart/export` downloads.
3. **Phase 3 — `GovernancePolicy.tsx`, `Audit.tsx` & `CrmsAccess.tsx` Integration:**
   - Extend `GovernancePolicy.tsx` with role-mapping proposal & dual-approval UI (enforcing `approver != creator` SoD feedback) and quarterly access recertifications queue (`KEEP`/`REVOKE`).
   - Connect `Audit.tsx` (`6` `any` -> `0` `any`) to `GET /governance/policy-decisions` and `GET /governance/restricted-access-logs`.
   - Connect `CrmsAccess.tsx` to `GET /crms-access/grants` and `POST /crms-access/grants/{grant_id}/revoke`.
4. **Phase 4 — `en`/`ta` i18n, Allowlist Ratchet & Full `F2` Exit Gate:**
   - Add Tamil/English strings, prune `Settings.tsx` & `Audit.tsx` from `standards_allowlist.json`, and run Vitest + MSW + `axe-core` + `typecheck` + `lint` + `build`.

---

## 2. Verification Checklist

### Phase 1 — Typed Adapters & Query Helper
- [x] Create `frontend/src/services/api/queryString.ts`, `frontend/src/services/api/org.ts`, and `frontend/src/services/api/governance.ts` matching FastAPI `/api/v1/{org,board,governance,crms-access,districts,franchises}` schemas verbatim (`0` `any`, `<= 400` lines each).
- [x] Verify MSW contract tests in `frontend/src/test/f2Phase1ApiAdapters.test.tsx` (`RED -> GREEN`).
- [x] Verify `npm.cmd test`, `npm.cmd run typecheck`, `npm.cmd run lint`, and `npm.cmd run build` pass cleanly.

### Phase 2 — `Settings.tsx` & `OrgChart.tsx` Decomposition
- [x] Decompose `frontend/src/pages/Settings.tsx` (`538`L, `22` `any` -> `<= 80`L, `0` `any`) into `frontend/src/features/org/CompanyBranchPanel.tsx`, `DepartmentTeamPanel.tsx`, `DesignationPositionPanel.tsx`, and `BoardGovernancePanel.tsx` (`0` `any`, `<= 280`L each), retiring all legacy Express `/admin/*` calls.
- [x] Upgrade `frontend/src/pages/OrgChart.tsx` (`<= 220`L, `0` `any`) using `services/api/org.ts` & `services/api/governance.ts`: fix `designation_title` field, add `ALL | SOLID | DOTTED` filter, `CSV/JSON/SVG` export actions, and `POST /api/v1/org/reporting-lines` modal.
- [x] Prune `src/pages/Settings.tsx` from both `legacy_frontend_files` and `legacy_frontend_explicit_any` in `backend-fastapi/scripts/standards_allowlist.json`.
- [x] Verify Vitest + MSW + `axe-core` tests in `frontend/src/test/f2Phase2SettingsAndOrgChart.test.tsx` plus `typecheck`, `lint`, and `build`.

### Phase 3 — `GovernancePolicy.tsx`, `Audit.tsx` & `CrmsAccess.tsx`
- [x] Split & enhance `frontend/src/pages/GovernancePolicy.tsx` (`<= 240`L, `0` `any`) + `frontend/src/features/governance/RoleMappingsAndRecertPanel.tsx` (`<= 260`L, `0` `any`) with role-mapping proposal/dual-approval (SoD error display) and quarterly recertifications (`KEEP`/`REVOKE`).
- [x] Rewrite `frontend/src/pages/Audit.tsx` (`6` `any` -> `0` `any`, `<= 190`L) against `GET /api/v1/governance/policy-decisions` and `GET /api/v1/governance/restricted-access-logs`, retiring legacy `/admin/audit`.
- [x] Enhance `frontend/src/pages/CrmsAccess.tsx` (`<= 290`L, `0` `any`) with `GET /api/v1/crms-access/grants`, grant revocation (`POST .../revoke` with mandatory reason), and franchise management.
- [x] Prune `src/pages/Audit.tsx` from `backend-fastapi/scripts/standards_allowlist.json`.
- [x] Verify Vitest + MSW + `axe-core` tests in `frontend/src/test/f2Phase3GovernanceAuditCrms.test.tsx`, plus `typecheck`, `lint`, and `build`.

### Phase 4 — `i18n`, Allowlist Ratchet & Full `F2` Gate
- [x] Add `en`/`ta` localization keys in `frontend/src/hooks/i18n.tsx` for `set.*` (`Settings`) and `audit.*` (`Audit`) and wire `useI18n()` into `Settings.tsx` and `Audit.tsx`.
- [x] Tighten `canViewNav` (`frontend/src/components/layout/navConfig.ts`) for `/governance`, `/crms-access`, `/audit`, and `/settings` using real FastAPI `permissions` checks cleanly across all 12+ R1 roles (`HR_ADMIN`, `OVERALL_ADMIN`, `CTO`, `CFO`, `FINANCIAL_ADMIN`, `LEGAL_ADMIN`, `CEO`, `BOARD_CHAIRPERSON`, `BRANCH_MANAGER`, `DEPARTMENT_HEAD`, `TEAM_LEAD`, `EMPLOYEE`).
- [x] Verify automated 12-role nav/boundary matrix & Tamil localization in `frontend/src/test/f2Phase4I18nAndRoleMatrix.test.tsx` plus full `npm.cmd test`, `typecheck`, `lint`, and `build` exit gate.
