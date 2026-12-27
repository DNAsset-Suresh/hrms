# Feature Doc, Plan & Verification Checklist — Module `D1`, Phase `D1.3`: Payroll & Lifecycle `GET` Read Endpoints + Frontend Hydration

> **Skills Applied:** `coding-standards`, `error-handling`, `typescript-patterns`, `api-design`, `database-standards`, `modern-security-standards`, `payment-integration`, `react-patterns`, `react-testing`  
> **Traceability:** `HR-SCR-08`, `HR-SCR-11`, `HR-SCR-12`, `HR-FSD-023`, `HR-FSD-024`, Stage D — Module `D1`, Phase `D1.3`

---

## 1. Purpose & Design

- **Gap Closed:** `PayrollRunsPanel`, `Compensation`, `Compliance`, and `Offboarding` previously lacked persistent `GET` collection endpoints, losing created periods, runs, salary components/structures/assignments, statutory rules, and separations on page refresh.
- **Backend `GET` Endpoints:**
  - `GET /api/v1/payroll/periods`, `GET /api/v1/payroll/components`, `GET /api/v1/payroll/structures`, `GET /api/v1/payroll/statutory-rules`: paginated (`limit` 1..200, `offset` >= 0), tenant-isolated via RLS + `company_id`, authorised for payroll roles (`payroll.configure`/`payroll.prepare`/`payroll.view`/`payroll.finalize`).
  - `GET /api/v1/payroll/runs` & `GET /api/v1/payroll/salaries`: strictly enforced at `RESTRICTED_PAYROLL` (`X-Access-Purpose` + step-up MFA + `hr_restricted_access_log` + `HR_ADMIN` denial).
  - `GET /api/v1/lifecycle/separations`: branch ABAC scoped (retaining exited staff primary-branch history for branch managers) and `@nist ac-6` exit-interview note stripping for non-`HR_ADMIN` callers.
- **Frontend Adapters & Hydration (`frontend/`):**
  - Extend `hooks/data.ts` (`useGet` optional headers), `services/api.ts` (`post` optional headers), `services/api/payroll.ts`, and `services/api/lifecycle.ts`.
  - Hydrate `PayrollRunsPanel.tsx`, `Compensation.tsx`, `Compliance.tsx`, and `Offboarding.tsx` directly via `useGet(...)` with query invalidation on mutations and accessible table views.

## 2. Verification Checklist

- [x] TDD RED backend (`tests/test_d1_3_read_endpoints.py` -> 404 failure before implementation) and frontend (`src/test/d1Phase3ReadHydration.test.tsx` -> missing persisted DOM rows before implementation) observed first.
- [x] All 7 `GET` endpoints implement PDP, ABAC/RLS isolation, pagination bounds (`1..200`), purpose + MFA checks (`RESTRICTED_PAYROLL` on `/runs` and `/salaries`), and `@nist ac-6` exit-note redaction (`/lifecycle/separations`).
- [x] Frontend pages hydrate cleanly from `GET` endpoints and existing Vitest suites pass with zero unhandled MSW calls (`25 passed` files, `65 passed` tests).
- [x] Backend (`check_coding_standards.py` `0` violations, `ruff`, `mypy` `144` source files, `uv run pytest -v` `237 passed in 32.97s`) and frontend (`vitest run`, `typecheck`, `check_frontend_standards.mjs`, `vite build` `183` modules) pass with `0` errors.
