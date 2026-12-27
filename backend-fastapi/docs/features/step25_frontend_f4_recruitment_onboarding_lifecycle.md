# Feature Doc, Plan & Verification Checklist — Module `F4`: Recruitment, Onboarding, Separations & Lifecycles

> **Skills Applied:** `coding-standards`, `typescript-patterns`, `api-design`, `error-handling`, `react-patterns`, `react-testing`, `modern-security-standards`  
> **Traceability:** `HR-SCR-06`, `HR-SCR-07`, `HR-SCR-08`, `HR-FR-013`–`020`, `HR-FSD-010`–`013`, `SRS §2.2` (no AI candidate scoring)  
> **Baseline / Release Scope:** Spec `v1.3` — **Stage C Frontend Module `F4`**

---

## 1. Purpose & Phased Execution Plan

1. **Phase 1 — Typed Talent, Onboarding & Lifecycle Adapters (`src/services/api/talent.ts` & `lifecycle.ts`):**
   - Strictly typed API adapters for `/api/v1/talent/*` (requisitions, approvals, candidates, applications, interviews, offers, offer acceptance), `/api/v1/onboarding/*` (checklist templates, checklists, item completion with evidence document, joiner activation, probation alerts & decisions), and `/api/v1/lifecycle/*` (effective-dated mover events, approvals, apply, separations, LEAVER exit execution, F&F status transitions).
   - Zero `any`, `readonly` DTOs matching Pydantic v2 schemas verbatim (`<= 300` lines each).
2. **Phase 2 — `Planning.tsx`, `Interviews.tsx` & `Recruitment.tsx` (`2010`L, `62` `any`) Decomposition:**
   - Replace legacy Express endpoints (`ResumeUploadTab.tsx`, `CoolingSettingsPanel.tsx`, `InterviewsTab.tsx`, `AssignedInterviewsPanel.tsx`) and client-side scoring with modular `features/recruitment/` panels (`<= 350`L, `0` `any`) backed by `/api/v1/talent/*`, `/api/v1/org/*`, and `/api/v1/files/*`.
3. **Phase 3 — `Onboarding.tsx` (`661`L, `27` `any`) Refactor & Probation Console:**
   - Decompose into `features/onboarding/` panels (`ChecklistTemplatesPanel.tsx`, `JoinerChecklistsPanel.tsx`, `ProbationDecisionsPanel.tsx`), wired to `/api/v1/onboarding/*`.
4. **Phase 4 — `Offboarding.tsx` (`350`L, `17` `any`), `ExitDetailModal.tsx` (`847`L, `28` `any`), Lifecycles, `en`/`ta` i18n & Exit Gate:**
   - Build lifecycle movers (`TRANSFER`, `PROMOTION`, `CONFIRMATION`, arrears flagging) + separation LEAVER `<= 1h` revocation + F&F settlement flow, add `en`/`ta` i18n keys, prune all `F4` entries from `standards_allowlist.json`, and pass all verification gates.

---

## 2. Verification Checklist

### Phase 1 — Typed Talent, Onboarding & Lifecycle Adapters
- [x] Create `frontend/src/services/api/talent.ts` (`<= 300`L, `0` `any`) covering all `/api/v1/talent/*` and `/api/v1/onboarding/*` endpoints & DTOs.
- [x] Create `frontend/src/services/api/lifecycle.ts` (`<= 180`L, `0` `any`) covering all `/api/v1/lifecycle/*` mover & separation endpoints & DTOs.
- [x] Verify Vitest + MSW contract tests in `frontend/src/test/f4Phase1TalentAndLifecycleAdapters.test.tsx` (`RED -> GREEN`), plus `npm.cmd test`, `npm.cmd run typecheck`, `npm.cmd run lint`, and `npm.cmd run build`.

### Phase 2 — `Planning.tsx`, `Interviews.tsx` & `Recruitment.tsx` Decomposition
- [x] Rewire `frontend/src/pages/Planning.tsx` (`<= 160`L, `0` `any`) to derive real-time departmental filled/vacant positions & requisition headcount from `/api/v1/org/{positions,departments,branches}` and `/api/v1/talent/requisitions`.
- [x] Rewire `frontend/src/features/recruitment/AssignedInterviewsPanel.tsx` (`246`L, `7` `any` -> `<= 190`L, `0` `any`) & `frontend/src/pages/Interviews.tsx` (`0` `any`) to `/api/v1/talent/interviews`, `/applications`, and `/candidates`.
- [x] Decompose `frontend/src/pages/Recruitment.tsx` (`2010`L, `62` `any` -> `<= 120`L, `0` `any`) into `features/recruitment/{RequisitionsPanel.tsx,CandidatesAndPipelinePanel.tsx,InterviewsTab.tsx,OffersPanel.tsx}` (`<= 280`L each, `0` `any`) backed by `/api/v1/talent/*` and `/api/v1/files/*`.
- [x] Retire client-side candidate scoring (`SRS §2.2`), legacy `ResumeUploadTab.tsx`, `CoolingSettingsPanel.tsx`, and `SetupLinkNotice.tsx`.
- [x] Prune `Recruitment.tsx`, `InterviewsTab.tsx`, `ResumeUploadTab.tsx`, `AssignedInterviewsPanel.tsx`, and `CoolingSettingsPanel.tsx` from `backend-fastapi/scripts/standards_allowlist.json`.
- [x] Verify Vitest + MSW + `axe-core` tests in `frontend/src/test/f4Phase2RecruitmentPlanningAndInterviews.test.tsx`, plus full `npm.cmd test`, `typecheck`, `lint`, and `build`.

### Phase 3 — `Onboarding.tsx` & Probation Console
- [x] Decompose `frontend/src/pages/Onboarding.tsx` (`661`L, `27` `any` -> `<= 120`L, `0` `any`) into `frontend/src/features/onboarding/{JoinerChecklistsPanel.tsx,ProbationDecisionsPanel.tsx,ChecklistTemplatesPanel.tsx}` (`<= 270`L each, `0` `any`) backed by `/api/v1/onboarding/*` and `/api/v1/files/*`.
- [x] Support both `/onboarding` and `/onboarding/:employeeId` routes plus role-scoped `Joining Checklist` view for `EMPLOYEE` callers.
- [x] Prune `src/pages/Onboarding.tsx` from both `legacy_frontend_files` and `legacy_frontend_explicit_any` in `backend-fastapi/scripts/standards_allowlist.json`.
- [x] Verify Vitest + MSW + `axe-core` tests in `frontend/src/test/f4Phase3OnboardingAndProbation.test.tsx`, plus full `npm.cmd test`, `typecheck`, `lint`, and `build`.

### Phase 4 — `Offboarding.tsx`, `ExitDetailModal.tsx`, Lifecycles, `i18n` & Exit Gate
- [x] Decompose & rewire `frontend/src/pages/Offboarding.tsx` (`350`L, `17` `any` -> `<= 250`L, `0` `any`), `frontend/src/features/offboarding/ExitDetailModal.tsx` (`847`L, `28` `any` -> `<= 240`L, `0` `any`), and new `frontend/src/features/offboarding/LifecycleMoversPanel.tsx` (`<= 260`L, `0` `any`) exclusively to FastAPI `/api/v1/lifecycle/*`, `/api/v1/onboarding/checklists`, and `/api/v1/org/*`.
- [x] Enforce clearance gate (`409 CLEARANCE_INCOMPLETE` alert), `<= 1h` LEAVER SLA indicator, F&F status transitions (`CALCULATED` / `PAID`), and backdated mover `arrears_required` indicators.
- [x] Add `en` / `ta` translations in `frontend/src/hooks/i18n.tsx` for `Planning`, `Recruitment`, `Interviews`, `Onboarding`, and `Offboarding` (`plan.*`, `rec.*`, `int.*`, `ob.*`, `off.*`).
- [x] Prune `src/pages/Offboarding.tsx` and `src/features/offboarding/ExitDetailModal.tsx` from `backend-fastapi/scripts/standards_allowlist.json` (zero `F4` entries remaining).
- [x] Verify Vitest + MSW + `axe-core` tests in `frontend/src/test/f4Phase4OffboardingLifecyclesAndI18n.test.tsx`, plus full `npm.cmd test`, `typecheck`, `lint`, and `build`.
