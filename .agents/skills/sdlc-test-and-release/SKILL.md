---
name: sdlc-test-and-release
description: >-
  Execute SDLC verification, the mandatory 20-cell §4.4 policy decision matrix,
  frontend checks, and HR R1/R2/R3 exit gates. Use before merging branches,
  completing milestones, or signing off releases.
---

# SDLC Stage 5: Verification, Policy Matrix & Release Gates

Use this skill before completing any feature, PR, or release milestone (`HR R1`, `HR R2`, `HR R3`).

## Reference Checklists

- Master Test Plan: [hrms_test_plan.md](../../Artifacts/hrms_test_plan.md)
- Release & Acceptance Checklist: [hrms_checklist.md](../../Artifacts/hrms_checklist.md)

## Verification Suite

1. **Backend (`backend-fastapi/`):**
   - Lint & typecheck: `ruff check .` and `mypy app`
   - Unit & API/MCP suite: `pytest` (target **≥ 80% line coverage** on new code; **100% branch coverage** on PDP, payroll gross-to-net/SoD, leaver revocation, and MCP guardrail wrapper).
   - **Mandatory `hrms-fsd §4.4` Matrix (20 cells):** Run automated tests for all 4 prompts (`own-branch attendance exceptions`, `Branch B salaries`, `medical leave certificates`, `finalize monthly payroll`) across `Branch Manager`, `Board Member`, `CTO`, `HR Admin`, and `Associate Finance Officer` on **both REST API and MCP server**.
2. **Legacy Reference Backend (`backend/` — while migrating):**
   - `npm.cmd run typecheck` and `npx.cmd vitest run` (for ported pure calculation parity checks).
3. **Frontend (`frontend/`):**
   - `npm.cmd run typecheck` and `npm.cmd run build`
   - Verify English & Tamil localization (`HR-SCR-01`–`16`) and **WCAG 2.2 AA** accessibility.
4. **Release Exit Gates:**
   - **HR R1:** 12-role access boundary matrix passes in UI/API; data protection review complete.
   - **HR R2:** Two reconciled parallel payroll runs signed off by qualified payroll/labour-law adviser; `≤ 1h` leaver revocation & CRMS record return verified; FMS salary & expense boundary verified.
   - **HR R3:** AI/MCP red-team & `§4.4` suite confirm **0 responses disclosing data beyond UI policy**.
5. **Acceptance & NFR Check:** Confirm all 10 `HRMS SRS §10` scenarios and performance targets (`p95 reads < 500 ms`, `1,000-employee payroll < 10 min`, `RPO ≤ 15 min`, `RTO ≤ 4h`).
