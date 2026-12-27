# Workspace Coding, Multi-Agent & SDLC Rules

> Shared instructions loaded by both **Antigravity** and **Claude Code** (`CLAUDE.md` imports `@AGENTS.md`).

- **Single Shared Context:** [docs/PROJECT_CONTEXT.md](docs/PROJECT_CONTEXT.md) is the single source of truth for current state, schema head, test counts, and active module status. Always read it at the start of a new thread or after compaction.
- **Specs & Ground Truth:** Always trace work back to **HRMS v1.3** in [HRMS_SPECS/](HRMS_SPECS/) and [Artifacts/](Artifacts/) (`BTPnDNG_Platform.html`, `hrms_requirements_and_modules.md`, `hrms_architecture_and_tech_stack.md`). Keep `v1.4` deltas deferred unless explicitly requested.
- **Mandatory Pre-Design & Pre-Code Skill:** Always read and apply [coding-standards](.agents/skills/coding-standards/SKILL.md) before designing, architecting, or writing any code.
- **Minimum-Needed Skills Rule:** Load ONLY the relevant skills mapped in [docs/WORKFLOW_AND_SKILLS.md](docs/WORKFLOW_AND_SKILLS.md) for the active task/phase—never bulk-load unrelated skills into context.
- **SDD + TDD Execution:** Follow Spec-Driven Development (`SRS/FSD/DB -> Clarification -> Design/ADR -> DB/API Contract`) and Test-Driven Development (`RED -> GREEN -> REFACTOR`) for every module/phase. One module, one phase at a time.
- **Claude Code Specialized Subagents:** Delegate work to role-specific agents in `.claude/agents/` (`orchestrator`, `architect-planner`, `db-engineer`, `backend-engineer`, `frontend-engineer`, `mcp-ai-engineer`, `security-auditor`, `runner-verifier`) using the model tiers defined in [docs/WORKFLOW_AND_SKILLS.md](docs/WORKFLOW_AND_SKILLS.md) (`opus` for planning/architecture/security audits, `sonnet` for implementation/tests, `haiku` for running commands/checks).
- **Post-Phase Sync (Mandatory):** After every completed phase:
  1. Update [docs/PROJECT_CONTEXT.md](docs/PROJECT_CONTEXT.md).
  2. Record any architectural, security, or resilience decision as a numbered ADR in [docs/adr/](docs/adr/README.md).
  3. Capture any non-obvious bug, failure, rollback, or reusable pattern in [docs/GROWTH_LOG.md](docs/GROWTH_LOG.md) (merge duplicates per the Bole Principle).
- **Honest Verification:** Never report unexecuted tests as passed or mock tests as live cross-system verification. Mark unavailable external environments explicitly as `BLOCKED`.
