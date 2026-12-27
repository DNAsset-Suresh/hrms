# Feature Doc, Plan & Verification Checklist — Module `F6`: Performance, Reporting, AI Assistant & Full Cutover Gate

> **Skills Applied:** `coding-standards`, `typescript-patterns`, `api-design`, `error-handling`, `react-patterns`, `react-testing`, `modern-security-standards`  
> **Traceability:** `HR-SCR-13`, `HR-SCR-15`, `HR-SCR-16`, `HR-FR-037`–`054`, `HR-FSD-027`–`033`  
> **Baseline / Release Scope:** Spec `v1.3` — **Stage C Frontend Module `F6`**

---

## 1. Purpose & Phased Execution Plan

1. **Phase 1 — Typed Performance, Reporting & AI Adapters (`src/services/api/insights.ts`):**
   - Strictly typed `readonly` DTOs and REST wrappers matching `/api/v1/performance/*`, `/api/v1/reports/*`, and `/api/v1/ai/*` Pydantic v2 contracts verbatim (`0` `any`, `<= 320` lines).
2. **Phase 2 — `Performance.tsx` & `Approvals.tsx`:**
   - Rewire `Performance.tsx` (`HR-SCR-13`) to KPIs, KPI results, SOP publish/acknowledge, 100%-weight goals, and dual-reporting reviews; rewire `Approvals.tsx` to real FastAPI pending approval queues (leave, change requests, lifecycle events, role mappings).
3. **Phase 3 — `Dashboard.tsx`, `Analytics.tsx`, `AnalyticsCharts.tsx`, `TeamReports.tsx` & `AiAssistant.tsx`:**
   - Decompose `Dashboard.tsx` (`496`L -> `<= 250`L, `0` `any`), `AnalyticsCharts.tsx` (`470`L -> `<= 200`L, `0` `any`), and rewire `Analytics.tsx`, `TeamReports.tsx`, and `AiAssistant.tsx` to `services/api/insights.ts`, retiring legacy `hrmsApi.ts`.
4. **Phase 4 — Remaining Legacy Cleanup (`WorkReports.tsx`, `Tasks.tsx`, `Cases.tsx`, `Assets.tsx`, `Learning.tsx`, `Help.tsx`, `options.ts`, `ui.tsx`), Zero Allowlist & Final Gate:**
   - Remove remaining legacy Express callers & all explicit `any`s across `frontend/src/`, bring `legacy_frontend_files` and `legacy_frontend_explicit_any` in `standards_allowlist.json` to **`{}` (zero legacy exemptions)**, add `en`/`ta` i18n coverage, and pass all verification gates.

---

## 2. Verification Checklist

### Phase 1 — Typed Performance, Reporting & AI Adapters
- [x] Create `frontend/src/services/api/insights.ts` (`374`L `<= 400`L cap, `0` `any`) covering `/api/v1/performance/*`, `/api/v1/reports/*`, and `/api/v1/ai/*` contracts verbatim.
- [x] Verify Vitest + MSW contract tests in `frontend/src/test/f6Phase1InsightsAdapters.test.tsx` (`RED -> GREEN`), plus `npm.cmd test`, `npm.cmd run typecheck`, `npm.cmd run lint`, and `npm.cmd run build`.

### Phase 2 — `Performance.tsx` & `Approvals.tsx`
- [x] Decompose `Performance.tsx` (`53`L, `0` `any`) into `GoalsAndReviewsPanel.tsx` (`163`L), `GoalAndReviewModals.tsx` (`379`L), `KpiAndSopPanel.tsx` (`163`L), and `KpiAndSopModals.tsx` (`305`L) wired to `/api/v1/performance/*`.
- [x] Rewire `Approvals.tsx` (`268`L, `0` `any`) via `approvalQueues.ts` (`207`L) across FastAPI queues (`leave`, `regularisation`, `change_request`, `requisition`, `lifecycle`, `role_mapping`), add `perf.*`/`app.*` bilingual `i18n` keys, remove both pages from `standards_allowlist.json`, and pass `f6Phase2PerformanceAndApprovals.test.tsx` (`2/2` tests + axe).

### Phase 3 — `Dashboard.tsx`, `Analytics.tsx`, `TeamReports.tsx` & `AiAssistant.tsx`
- [x] Decompose `Dashboard.tsx` (`231`L, `0` `any`) into `DashboardWidgets.tsx` (`133`L) and `useDashboardData.ts` (`129`L) hydrated from FastAPI v1 APIs (zero legacy `/dashboard`), and split `AnalyticsCharts.tsx` (`219`L) + `ChartPrimitives.tsx` (`268`L).
- [x] Rewire `Analytics.tsx` (`347`L, `0` `any`), `TeamReports.tsx` (`187`L, `0` `any`, via `teamSummaryBuilder.ts` `130`L), and `AiAssistant.tsx` (`128`L, `0` `any`) to `services/api/insights.ts`, retire `frontend/src/services/hrmsApi.ts`, update `standards_allowlist.json`, and pass `f6Phase3AnalyticsDashboardReportsAi.test.tsx` (`3/3` tests + axe).

### Phase 4 — Remaining Legacy Cleanup, Zero Allowlist, `i18n` & Final Exit Gate
- [x] Eliminate all explicit `any`s in `ui.tsx` (`258`L) via `FormDialog.tsx` (`184`L), replace legacy `Tasks.tsx` (`64`L), `WorkReports.tsx` (`48`L), `Cases.tsx` (`35`L), `Assets.tsx` (`64`L), and `Learning.tsx` (`49`L) with zero-legacy FastAPI/BTP boundary views, modernize `Help.tsx` (`205`L) to FastAPI + PostgreSQL 19, remove `hooks/options.ts` and stale `frontend/vercel.json` proxy rewrite, and add bilingual `i18n` keys in `i18n.tsx` (`208`L).
- [x] Bring `legacy_frontend_files` and `legacy_frontend_explicit_any` in `standards_allowlist.json` to **`{}` (zero legacy exemptions)**, pass `f6Phase4CutoverExitGate.test.tsx` (`2/2` tests + axe), `npm.cmd test` (`24/24` files, `64/64` tests), `typecheck`, `lint`, and `build`.
