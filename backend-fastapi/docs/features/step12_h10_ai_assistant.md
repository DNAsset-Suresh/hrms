# Module H10 — HRMS AI Assistant (`step12_h10_ai_assistant`)

- **Release:** `HR R3 — Performance and AI`
- **Source Traceability:** `HR-FR-047`, `HR-FR-048`, `HR-FR-049`; `HR-FSD-031`; `HR-SCR-15`
- **DB Tables (`h10_governance` + `outbox`):** `hr_ai_interactions`, `hr_policy_decisions`, `hr_outbox_events`

## Submodule Breakdown

### Submodule 10.1 — Intent Resolution & Zero-Trust PDP Dispatch (`HR-FR-047`, `HR-FR-048`)
- Validates `prompt` (`1–2000` chars per `HR-SCR-15`) and optional conversation `session_ref`, `branch_id`, `employee_id`, and `purpose`.
- `resolve_ai_intent(prompt, caller, ...)` maps natural-language intents strictly to `(actions, resource_context, high_impact)` with **zero direct DB access and zero elevated credentials**.
- Routes through `execute_pdp_guarded_tool(..., channel="AI")` from `app/mcp/guardrails.py` so UI/API/MCP/AI enforce identical RBAC + ABAC + sensitivity rules.
- Denied requests return only the structured reason class (`MISSING_PERMISSION`, `OUT_OF_SCOPE`, `RESTRICTED_CLASS`, `HIGH_IMPACT_ACTION`) without leaking restricted names, salaries, or medical details.

### Submodule 10.2 — High-Impact Action Blocklist, Redaction & `AiInteractionLogged` (`HR-FR-049`, `HR-FSD-031`)
- Refuses irreversible/high-impact intents (`payroll.finalize`, `employee.terminate`, `employee.salary.modify`) via `HIGH_IMPACT_ACTION` with `HR-SCR-11` / `HR-SCR-08` UI & approver guidance.
- Reuses `redact_ai_text` (`PAN`, `UAN`, `AADHAAR_REF`, `IFSC`, bank account digits, currency amounts) before storing `prompt_redacted` and `response_summary` in `hr_ai_interactions`.
- Emits IDs-and-status-only `AiInteractionLogged` transactional outbox event (`HR-FSD-031`).

### Submodule 10.3 — REST Endpoints (`HR-SCR-15`) & Interaction Audit
- `POST /api/v1/ai/chat`: authenticated chat/assistant endpoint for all active HRMS users (including `EMPLOYEE` / `SITE_INSPECTION_OFFICER` / `BRANCH_MANAGER` / `CFO` / `HR_ADMIN` / `CTO` / `BOARD_MEMBER`).
- `GET /api/v1/ai/interactions`: self-scoped interaction history (`self.view`) or security audit view (`security.audit.view` for CTO), returning redacted prompts and decision references only.

## Verification Checklist
- [x] Submodule 10.1: Prompt bounds (`1..2000` chars) enforced; cross-branch & restricted intents denied with reason class only (`OUT_OF_SCOPE` / `RESTRICTED_CLASS` / `MISSING_PERMISSION`) and zero restricted leakage.
- [x] Submodule 10.2: High-impact prompts (`finalize payroll`, `terminate employee`, `change salary`) return `DENY` (`HIGH_IMPACT_ACTION`) with UI guidance; `PAN`/`UAN`/bank/amount values redacted; `AiInteractionLogged` emitted.
- [x] Submodule 10.3: `/api/v1/ai/chat` and `/api/v1/ai/interactions` mounted in `api/v1/__init__.py` cleanly.
- [x] Coding standards: zero `print()` or bare `except:`, shared `redact_ai_text` / `execute_pdp_guarded_tool` reuse, shallow nesting.
- [ ] Runtime `pytest` / `ruff` / `mypy` execution pending host Python/Docker availability.
