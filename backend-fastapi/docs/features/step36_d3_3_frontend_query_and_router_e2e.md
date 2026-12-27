# Step 36 (`D3.3`): Frontend Performance, `QueryClient` Tuning & Router E2E Verification

## Scope & Requirements
- **Module:** `D3` (Production Hardening, Real Storage & Observability) — **Phase `D3.3`**
- **Skills Applied:** `react-performance`, `typescript-patterns`, `coding-standards`, `error-handling`, `auth`
- **Files Covered:**
  - `frontend/src/lib/queryClient.ts`
  - `frontend/src/main.tsx`
  - `frontend/src/hooks/data.ts`
  - `frontend/src/pages/Approvals.tsx`
  - `frontend/src/test/testUtils.tsx`
  - `frontend/vite.config.ts`
  - `frontend/src/test/d3Phase3QueryAndRouterE2E.test.tsx`

## Verification Checklist
- [x] Shared `createAppQueryClient(mode)` (`staleTime: 30_000`, `gcTime: 300_000`, smart `retry` skipping 4xx `ApiError`s and retrying transient 5xx once in prod, deterministic `refetchOnWindowFocus: false` in test vs stale-aware refresh in prod).
- [x] `Approvals.tsx` `useQueries` sets explicit `enabled` flags instead of firing disabled fetches, and `useAction()` memoizes its returned runner cleanly via `useCallback`.
- [x] `vite.config.ts` defines deterministic `manualChunks` (`react-vendor`, `query-vendor`) for optimal vendor caching.
- [x] End-to-end Vitest integration test exercises `App` routes (`/`, `/employees`, `/performance`, `/approvals`, `/analytics`) through `AuthProvider`, `Layout`, `Gate`, `ErrorBoundary`, and `axe-core`.
- [x] All frontend checks pass (`npm run lint`, `npm run typecheck`, `npm run build`, `npm test`).
