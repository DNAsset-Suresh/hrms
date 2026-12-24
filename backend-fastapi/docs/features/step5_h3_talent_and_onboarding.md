# Feature Doc, Plan & Verification Checklist — Module `H3`: Talent, Onboarding, Joiner Activation & Probation (`TG-05`)

> **Baseline Reference:** [.agents/skills/coding-standards/SKILL.md](file:///c:/Users/DELL/Downloads/HRMS/.agents/skills/coding-standards/SKILL.md)  
> **Skills Applied:** `coding-standards`, `sdlc-requirements`, `sdlc-api-and-pdp`, `sdlc-mcp-tools`, `sdlc-test-and-release`  
> **Traceability:** `REQ-HR-013`–`017` · `HR-FSD-010`–`014` · `HR-SCR-06`–`08` · `Module H3 (9 tables) + H4 Joiner`  
> **Release Scope:** `HR R1` (`TG-05`)

---

## 1. Submodule Breakdown & Traceability

| Submodule | Tables | Requirements & Acceptance Criteria |
| --- | --- | --- |
| **3.1 Requisitions & Approvals** | `hr_requisitions`, `hr_approvals` | `REQ-HR-013` (`HR-FSD-010`): `headcount` 1–50; block `FROZEN`/`CLOSED` positions; `NEW` requires Head + HR + Finance steps before `OPEN`; SoD blocks self-approval; rejection requires `reason`. |
| **3.2 Candidates, Applications, Interviews & Offers** | `hr_candidates`, `hr_applications`, `hr_interviews`, `hr_offers` | `REQ-HR-014` (`HR-FSD-011`): Unique `(requisition_id, candidate_id)`; rating 1–5; `annual_ctc` (`RESTRICTED_PAYROLL`) hidden from non-payroll roles; **zero automated AI candidate scoring/decisions** (`HRMS SRS §2.2`). |
| **3.3 Checklists, Joiner Activation & Probation** | `hr_checklist_templates`, `hr_checklists`, `hr_checklist_items`, `hr_access_provisioning_requests`, `hr_lifecycle_events` | `REQ-HR-015`–`017` (`HR-FSD-012`–`014`): Offer `ACCEPTED` auto-creates `PRE_JOINING` employee + checklist; mandatory evidence gate on `DONE`; joining activates employee and raises `JOINER` `AccessProvisioningRequested` (`Flow #24`); T-30d/T-7d probation alerts & decision events. |
| **3.4 MCP Tool Bundling** | `app/mcp/tools_talent.py` | Expose `talent_list_requisitions`, `onboarding_get_checklist_status`, and `onboarding_list_probation_alerts` via `execute_pdp_guarded_tool(..., channel='AI')`. |

---

## 2. Implementation Plan

1. **Schemas (`app/schemas/talent.py`):** Strict Pydantic v2 DTOs for requisitions, approval decisions, candidates, applications, interviews, offers (with optional masked `annual_ctc`), checklist templates/items, joiner activation, and probation decisions.
2. **Modular Domain Services (`app/services/`):**
   - `talent.py` (Submodules 3.1 & 3.2): Pure `build_requisition_approval_steps(reason)` helper, requisition lifecycle & SoD approval, candidate/application/interview tracking, and offer creation/acceptance (invoking onboarding instantiation).
   - `onboarding.py` (Submodule 3.3): Pure `assert_checklist_evidence_satisfied`, `classify_probation_reminder_window` (T-30d / T-7d / overdue), checklist creation/completion, joiner activation (`JOINER` `HrAccessProvisioningRequests` + outbox events), and probation decisions (`CONFIRMATION` / `PROBATION_EXTENSION` / `SEPARATION`).
3. **API Routers & MCP Tools:**
   - `app/api/v1/talent.py` & `app/api/v1/onboarding.py` mounted in `app/api/v1/__init__.py`.
   - `app/mcp/tools_talent.py` registered from `app/mcp/tools.py`.
4. **Tests (`tests/test_h3_talent.py`):** Verify approval chains (`NEW` vs `REPLACEMENT`), frozen position block, SoD self-approval block, `annual_ctc` PDP masking, checklist evidence gate, probation T-30d/T-7d/escalation windows, and MCP `channel='AI'` read boundaries.

---

## 3. Verification Checklist

### Code Quality (`coding-standards`)
- [x] Pure helpers (`build_requisition_approval_steps`, `assert_checklist_evidence_satisfied`, `classify_probation_reminder_window`) isolated from DB I/O.
- [x] Small single-purpose functions with early returns and shallow nesting; zero AI candidate scoring logic.

### Functional & Security (`sdlc-requirements`, `sdlc-api-and-pdp`, `sdlc-mcp-tools`)
- [x] `NEW` requisitions include Finance approval step before transitioning to `OPEN`; `FROZEN`/`CLOSED` positions rejected.
- [x] Requisition approval enforces SoD (`approver_user_id != created_by_user_id` and `!= hiring_manager`) and mandatory `reason` on `REJECTED`.
- [x] `hr_offers.annual_ctc` omitted unless caller passes `RESTRICTED_PAYROLL` PDP check.
- [x] Offer `ACCEPTED` creates `PRE_JOINING` employee + assignment + checklist from template.
- [x] Checklist item with `requires_evidence=True` rejects `DONE` when `evidence_document_id is None`.
- [x] Joiner activation transitions employee to `ACTIVE`, creates `JOINER` `HrAccessProvisioningRequests`, and enqueues `AccessProvisioningRequested` + `EmployeeJoined`.
- [x] Probation reminder classifier flags `T_30`, `T_7`, and `OVERDUE_ESCALATE` accurately.
- [x] Static verification passes and `tests/test_h3_talent.py` authored for Python 3.11+ execution.
