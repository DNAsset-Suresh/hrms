# Feature Doc, Plan & Verification Checklist — Module `F5`: Attendance, Leave, Payroll & FMS Boundary

> **Skills Applied:** `coding-standards`, `typescript-patterns`, `api-design`, `error-handling`, `react-patterns`, `react-testing`, `modern-security-standards`  
> **Traceability:** `HR-SCR-09`, `HR-SCR-10`, `HR-SCR-11`, `HR-SCR-12 / FMS-SCR-09`, `HR-FR-021`–`036`, `HR-FSD-014`–`026`  
> **Baseline / Release Scope:** Spec `v1.3` — **Stage C Frontend Module `F5`**

---

## 1. Purpose & Phased Execution Plan

1. **Phase 1 — Typed Time, Leave & Payroll/FMS Adapters (`src/services/api/time.ts` & `payroll.ts`):**
   - Strictly typed `readonly` DTOs and REST wrappers matching `/api/v1/attendance/*`, `/api/v1/leave/*`, and `/api/v1/payroll/*` Pydantic v2 contracts verbatim (`0` `any`, `<= 320` lines each), including `X-Access-Purpose` on `RESTRICTED_MEDICAL` leave documents and FMS boundary projections.
2. **Phase 2 — Decompose `Attendance.tsx`, `PunchCard.tsx`, `AttendanceCalendar.tsx` & `AttendanceLocationModal.tsx`:**
   - Replace legacy Express `/attendance/*` routes with `/api/v1/attendance/*` (`punch`, `records`, `imports`, `exceptions`, `regularisations`, `shifts`, `holiday-calendars`, `periods/{id}/lock`) and enforce modular `<= 350`L, `0` `any` files.
3. **Phase 3 — Decompose `Leave.tsx` & `LeaveBalances.tsx`:**
   - Wire append-only `hr_leave_balance_ledger`, `apply`, `recommend`/`decide`/`cancel`, LOP confirmation, and `RESTRICTED_MEDICAL` purpose-logged leave documents (`X-Access-Purpose`).
4. **Phase 4 — `Payroll.tsx`, `SpecialPayrollTabs.tsx`, `PayslipView.tsx`, `Compliance.tsx`, `Compensation.tsx`, `SalaryBreakdown.tsx`, `Expenses.tsx` (FMS Boundary), `i18n` & Exit Gate:**
   - Replace legacy payroll/compliance/compensation/expenses Express routes with `/api/v1/payroll/*` (runs `execute` -> `submit` -> `finalise` SoD + variance, payslips, FMS disbursement lines, statutory rules, and read-only `FMS-SCR-09` expenses boundary), add `en`/`ta` keys, prune all `F5` entries from `standards_allowlist.json`, and pass all gates.

---

## 2. Verification Checklist

### Phase 1 — Typed Time, Leave & Payroll/FMS Adapters
- [x] Create `frontend/src/services/api/time.ts` (`<= 390`L, `0` `any`) covering `/api/v1/attendance/*` and `/api/v1/leave/*` contracts verbatim.
- [x] Create `frontend/src/services/api/payroll.ts` (`<= 230`L, `0` `any`) covering `/api/v1/payroll/*` and BTP FMS boundary contracts verbatim.
- [x] Verify Vitest + MSW contract tests in `frontend/src/test/f5Phase1TimeAndPayrollAdapters.test.tsx` (`RED -> GREEN`), plus `npm.cmd test`, `npm.cmd run typecheck`, `npm.cmd run lint`, and `npm.cmd run build`.

### Phase 2 — Decompose Attendance, Shifts & PunchCard
- [x] Replace legacy Express `/attendance/*` routes in `frontend/src/features/attendance/PunchCard.tsx` (`530`L -> `<= 200`L, `0` `any`), `AttendanceCalendar.tsx` (`588`L, `4` `any` -> `<= 160`L, `0` `any`), and `AttendanceLocationModal.tsx` (`217`L, `1` `any` -> `<= 110`L, `0` `any`) with FastAPI `/api/v1/attendance/{punch,records}`.
- [x] Decompose `frontend/src/pages/Attendance.tsx` (`441`L, `35` `any` -> `<= 210`L, `0` `any`) into `frontend/src/features/attendance/{ExceptionsAndRegularisationsPanel.tsx,ShiftsCalendarsPeriodsPanel.tsx}` (`<= 270`L each, `0` `any`) covering shifts, holiday calendars, attendance period creation/lock, exception review, regularisation requests/decisions, and biometric imports.
- [x] Prune `Attendance.tsx`, `AttendanceCalendar.tsx`, `PunchCard.tsx`, and `AttendanceLocationModal.tsx` from `backend-fastapi/scripts/standards_allowlist.json`.
- [x] Verify Vitest + MSW + `axe-core` tests in `frontend/src/test/f5Phase2AttendanceAndPunchCard.test.tsx`, plus full `npm.cmd test`, `typecheck`, `lint`, and `build`.

### Phase 3 — Leave, Balances & Medical Isolation
- [x] Decompose & rewire `frontend/src/pages/Leave.tsx` (`432`L, `31` `any` -> `<= 260`L, `0` `any`) and `frontend/src/features/leave/LeaveBalances.tsx` (`27`L, `2` `any` -> `<= 90`L, `0` `any`) with `frontend/src/features/leave/{LeaveApplyAndDocsModal.tsx,LeaveTypesAndPoliciesPanel.tsx}` (`<= 240`L each, `0` `any`).
- [x] Wire ledger balances (`/api/v1/leave/balances`), apply/half-day/LOP confirmation (`/api/v1/leave/requests`), recommend/decide/cancel workflow, accruals/types/policies, and `RESTRICTED_MEDICAL` document attachment + `X-Access-Purpose` reads.
- [x] Prune `src/pages/Leave.tsx` and `src/features/leave/LeaveBalances.tsx` from `backend-fastapi/scripts/standards_allowlist.json`.
- [x] Verify Vitest + MSW + `axe-core` tests in `frontend/src/test/f5Phase3LeaveAndMedicalIsolation.test.tsx`, plus full `npm.cmd test`, `typecheck`, `lint`, and `build`.

### Phase 4 — Payroll, Compliance, Compensation, FMS Expenses Boundary, `i18n` & Exit Gate
- [x] Decompose & rewire `frontend/src/pages/Payroll.tsx` (`476`L, `48` `any` -> `<= 150`L, `0` `any`) + `PayrollRunsPanel.tsx` (`<= 280`L, `0` `any`) + `PayslipView.tsx` (`82`L, `1` `any` -> `<= 110`L, `0` `any`), retiring legacy `SpecialPayrollTabs.tsx` (`662`L, `45` `any`).
- [x] Rewire `frontend/src/pages/Compensation.tsx` (`223`L, `20` `any` -> `<= 230`L, `0` `any`) & `SalaryBreakdown.tsx` (`0` `any`) to `/api/v1/payroll/{components,structures,salaries}` (`RESTRICTED_PAYROLL` + approver SoD), and `frontend/src/pages/Compliance.tsx` (`83`L, `21` `any` -> `<= 190`L, `0` `any`) to `/api/v1/payroll/statutory-rules` & `STATUTORY_RETURN` exports.
- [x] Replace all legacy `/expenses*` calls in `frontend/src/pages/Expenses.tsx` (`177`L, `17` `any` -> `<= 120`L, `0` `any`) with clean BTP FMS Boundary projections (`/api/v1/payroll/fms-projections`) and `ExpenseApproved` event integration.
- [x] Add `en` / `ta` translations in `frontend/src/hooks/i18n.tsx` for `Attendance`, `Leave`, `Payroll`, `Compliance`, and `Compensation` (`att.*`, `lv.*`, `pay.*`, `stat.*`, `comp.*`).
- [x] Prune all `F5` entries (`Payroll.tsx`, `SpecialPayrollTabs.tsx`, `PayslipView.tsx`, `Compliance.tsx`, `Compensation.tsx`, `SalaryBreakdown.tsx`, `Expenses.tsx`) from `backend-fastapi/scripts/standards_allowlist.json` (zero `F5` entries remaining).
- [x] Verify Vitest + MSW + `axe-core` tests in `frontend/src/test/f5Phase4PayrollComplianceExpensesAndI18n.test.tsx`, plus full `npm.cmd test`, `typecheck`, `lint`, and `build`.
