---
name: sdlc-requirements
description: >-
  Trace HRMS features, refactors, and bug fixes back to the BTP HRMS 1.3 SRS,
  FSD, and DB specifications in Artifacts/. Use at the start of any SDLC task
  to verify requirement IDs, system boundaries, and open decisions before coding.
---

# SDLC Stage 1: Requirements & Spec Alignment

Use this skill before designing or implementing any feature in `backend-fastapi/` or `frontend/`.

## Ground-Truth Sources

1. Master specification: [BTPnDNG_Platform.html](../../Artifacts/BTPnDNG_Platform.html)
2. Functional requirements (`HR-FR-001`–`063`), screens (`HR-SCR-01`–`16`), and tables (`H1`–`H12`): [hrms_requirements_and_modules.md](../../Artifacts/hrms_requirements_and_modules.md)
3. Cross-system flows (`#5`, `#10`, `#19`–`#26`) and Azure architecture: [hrms_architecture_and_tech_stack.md](../../Artifacts/hrms_architecture_and_tech_stack.md)
4. Release milestones (`HR R1`, `HR R2`, `HR R3`) and task groups (`TG-01`–`TG-12`): [hrms_development_plan_and_timeline.md](../../Artifacts/hrms_development_plan_and_timeline.md)

## Procedure

1. **Map Traceability:** Identify the exact `HR-FR-*`, `HR-FSD-*`, `HR-SCR-*`, and `H1`–`H12` table names affected.
2. **Enforce System Boundaries:**
   - **Shared Platform Core:** SSO (`Entra ID`), `Module 13` permission catalogue, `documents`, `audit_logs`, `offices`, `addresses`, and `NotificationRequested` are owned by Shared Core/Sales—reference via UUID `XREF`, never cross-DB foreign keys.
   - **BTP FMS Boundary (`H8` moved):** Do not store employee expense claims or branch finance submissions in HRMS DB; embed `FMS-SCR-09` and consume `ExpenseApproved` / `SalaryPaymentCompleted` events.
   - **Prohibited Features:** Never implement automated AI candidate scoring or automated hiring/termination decisions (`HRMS SRS §2.2`), and never store corporate banking credentials (`HR-FR-010`).
3. **Check `[To confirm]` & Open Decisions:** Flag any impacted open item (`HR-FR-055`, `056`, `058`, `061`, `062`, biometric adapter, statutory adviser sign-off) before assuming business rules.
4. **Confirm Output:** Document the traced IDs, release phase (`R1`/`R2`/`R3`), and acceptance criteria before moving to `sdlc-db-migration` or `sdlc-api-and-pdp`.
