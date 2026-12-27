# Feature Doc, Plan & Verification Checklist — Module `F1`: Test Harness, Edge Auth/CSRF, Shell & Notifications

> **Skills Applied:** `coding-standards`, `typescript-patterns`, `react-patterns`, `react-testing`, `react-performance`, `react-best-practices`, `api-design`, `error-handling`, `event-driven-standards`, `modern-security-standards`
> **Traceability:** `HRMS FSD §3`, `§4`, Integration `Flows #1–#5`, `#23`, Stage C Module `F1`
> **Baseline / Release Scope:** Spec `v1.3` — **Stage C Frontend Module `F1`**

---

## 1. Purpose & Phased Execution Plan

1. **Phase 1 — Vitest, MSW, Axe & `ErrorBoundary` Baseline (TDD Harness):**
   - Install `vitest`, `@testing-library/react`, `@testing-library/user-event`, `@testing-library/jest-dom`, `jsdom`, `msw`, and `axe-core` in `frontend/package.json` with `"test": "vitest run"` and `"test:watch": "vitest"`.
   - Configure `frontend/vitest.config.ts` (`jsdom`, explicit imports, `@testing-library/jest-dom/vitest`, no global leakage) and strict `tsconfig.json` readiness.
   - Create shared test harness `frontend/src/test/setup.ts` (MSW `setupServer` with `onUnhandledFrame: 'error'`, per-test `cleanup()` and `resetHandlers()`) and `frontend/src/test/testUtils.tsx` (`renderWithProviders`, `expectNoA11yViolations`, zero `any`).
   - Add accessible `ErrorBoundary` component (`frontend/src/components/ErrorBoundary.tsx`) with `role="alert"` fallback, optional `onError` + `onReset` recovery, and zero stack-trace leakage.
2. **Phase 2 — Edge Auth, CSRF & File Adapters (`services/api.ts`, `hooks/auth.tsx`, `pages/Login.tsx`):**
   - Remove dev persona switchers (`X-Dev-*`) from production builds (`import.meta.env.DEV`), add `POST /api/v1/auth/logout` CSRF + session cleanup, and hydrate FastAPI `/api/v1/auth/me` + `uploadFile`/`openFile` cleanly without MongoDB `_id` assumptions.
3. **Phase 3 — Shell & File-Size Decomposition (`Layout.tsx`, `Icons.tsx`, `AddFilter.tsx`):**
   - Split oversized files (`Layout.tsx`, `Icons.tsx`, `AddFilter.tsx`) under 400 lines with direct leaf imports (no barrel re-exports), wrapping route outlets in `<ErrorBoundary>` + `<Suspense>`.
4. **Phase 4 — `NotificationBell.tsx` Polling & Full `F1` Gate:**
   - Replace dead `socket.io-client` runtime dependency with 30 s REST polling against `/api/v1/notifications/unread-count` and `/api/v1/notifications`, clean unread-badge + mark-read/dismiss flows, and zero explicit `any`.

---

## 2. Security, Accessibility & Code Standards

- `@nist ac-2`, `@nist ia-2`, `@nist sc-8`: Zero credentials, tokens, or PII stored in `localStorage`/`sessionStorage`; MSW tests enforce `onUnhandledFrame: 'error'` so unmocked network calls fail loudly.
- **Coding Standards (`check_frontend_standards.mjs`):** All files under `frontend/src/` (including `src/test/` and `*.test.tsx`) remain `<= 400` lines with **`0` explicit `any`**.
- **Accessibility:** Every reusable shell/error fallback passes `axe-core` with `role="alert"`, semantic `<button type="button">`, and keyboard recovery.

---

## 3. Verification Checklist

### Phase 1 — Test Harness & `ErrorBoundary`
- [x] `vitest`, `@testing-library/react`, `@testing-library/user-event`, `@testing-library/jest-dom`, `jsdom`, `msw`, and `axe-core` installed cleanly in `frontend/package.json` (`test` & `test:watch` scripts).
- [x] `frontend/vitest.config.ts`, `frontend/src/test/setup.ts` (`onUnhandledFrame: 'error'`), `frontend/src/test/testUtils.tsx` (`renderWithProviders`, `expectNoA11yViolations`), and `frontend/src/components/ErrorBoundary.tsx` implemented via TDD (`RED -> GREEN -> REFACTOR`).
- [x] `npm.cmd run lint` passes with `0` new standards violations (`0` explicit `any`, all files `<= 400` lines).
- [x] `npm.cmd run typecheck` (`tsc -p tsconfig.json --noEmit`) exits `0`.
- [x] `npm.cmd test` (`vitest run`) passes 100% with zero skipped tests or unhandled warnings.
- [x] `npm.cmd run build` (`vite build`) produces clean `frontend/dist/` bundle.

### Phase 2 — Edge Auth, CSRF & File Adapters
- [x] Add typed FastAPI auth/file contracts (`frontend/src/types/auth.ts`) and pure payload normalizer (`frontend/src/services/authAdapter.ts`: `AuthMeOut` -> `Me`, role tier + `modulePermissions` mapping, `safeRedirectTarget`, `extractCsrfToken`) with `0` `any`.
- [x] Refactor `frontend/src/services/api.ts` to `0` `any`: `csrf_token` extraction, FastAPI `{ error: { code, message, correlation_id } }` parsing, DEV/test-only `X-Dev-Identity` guard, `'medical' | 'board'` file purposes, and `X-Access-Purpose` support in `openFile`.
- [x] Refactor `frontend/src/hooks/auth.tsx` and `frontend/src/hooks/data.ts` to `0` `any` (`switchDevPersona`, `POST /api/v1/auth/logout`, CSRF + cache cleanup, typed `useGet<T = unknown>`/`useDialog<T = unknown>`).
- [x] Update `frontend/src/pages/Login.tsx` for FastAPI dev-persona switcher (`GET /api/v1/auth/dev-personas` -> `POST /api/v1/auth/dev-session`), open-redirect-safe `?next` handling, and production SSO guidance.
- [x] Prune `src/services/api.ts` and `src/hooks/auth.tsx` from `backend-fastapi/scripts/standards_allowlist.json`.
- [x] Verify `npm.cmd test`, `npm.cmd run typecheck`, `npm.cmd run lint`, and `npm.cmd run build` all pass with zero warnings.

### Phase 3 — Shell & File-Size Decomposition
- [x] Decompose `frontend/src/components/Layout.tsx` (`478`L, `1` `any` -> `<= 160`L, `0` `any`) into `frontend/src/components/layout/navConfig.ts`, `SidebarNav.tsx`, and `TopbarUserMenu.tsx`, wrapping `<Outlet />` in `<ErrorBoundary>`.
- [x] Decompose `frontend/src/components/Icons.tsx` (`466`L -> `<= 100`L) into `frontend/src/components/icons/IconBase.tsx`, `ActionIcons.tsx`, `DomainIcons.tsx`, and `NavIcon.tsx` (`0` `any`).
- [x] Decompose `frontend/src/components/AddFilter.tsx` (`560`L -> `<= 180`L) into `frontend/src/components/filter/filterUtils.ts`, `FilterIcons.tsx`, and `FilterPopover.tsx` (`0` `any`).
- [x] Refactor `frontend/src/App.tsx` to `0` `any` (`lazyPage` generic tightening + top-level `<ErrorBoundary>`).
- [x] Prune `Layout.tsx`, `Icons.tsx`, `AddFilter.tsx`, and `App.tsx` allowlist entries from `backend-fastapi/scripts/standards_allowlist.json`.
- [x] Verify `npm.cmd test`, `npm.cmd run typecheck`, `npm.cmd run lint`, and `npm.cmd run build` pass cleanly.

### Phase 4 — `NotificationBell.tsx` Polling & Full `F1` Gate
- [x] Replace `socket.io-client` in `frontend/src/components/NotificationBell.tsx` with 30 s REST polling against `GET /api/v1/notifications/unread-count` and `GET /api/v1/notifications`, `0` `any`, and uninstall `socket.io-client` from `frontend/package.json`.
- [x] Align `frontend/src/pages/Notifications.tsx` strictly with FastAPI `/api/v1/notifications` (`limit`, `offset`, `include_read`, `read`, `read-all`, `DELETE`) and retire legacy `/notifications/clear-read` & `/notifications/announce` calls.
- [x] Rewrite `frontend/src/pages/MyWorkspace.tsx` (`HR-SCR-05`, `8` `any` -> `0` `any`) against FastAPI `/api/v1/me`, `/api/v1/me/contacts`, `/api/v1/me/change-requests`, and `/api/v1/leave/balances` (`LeaveBalanceSummaryOut[]`).
- [x] Expand `frontend/src/hooks/i18n.tsx` (`en`/`ta`) for `me.*` (`HR-SCR-05`) and `notif.*` strings.
- [x] Prune `src/pages/MyWorkspace.tsx` from `backend-fastapi/scripts/standards_allowlist.json`.
- [x] Verify full `F1` exit gate: `npm.cmd test`, `npm.cmd run typecheck`, `npm.cmd run lint`, and `npm.cmd run build` all pass cleanly with zero warnings.
