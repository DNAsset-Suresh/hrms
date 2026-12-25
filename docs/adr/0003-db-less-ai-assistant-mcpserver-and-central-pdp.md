# ADR-0003: DB-Less AI Assistant Profile, Co-Hosted `MCPServer`, and 6-Step Central PDP

**Date**: 2026-12-25
**Status**: accepted
**Deciders**: BTP HRMS Engineering Owner, Security & QA Review

## Context

HRMS exposes confidential compensation, statutory, legal, and medical data (`7` sensitivity classes across `23` roles) alongside an AI assistant and `29` MCP tools (`mcp==2.4.1`). `HRMS SRS §9` mandates that the AI assistant acts strictly as a client of policy-checked HRMS APIs with zero direct database access, while `HRMS FSD §4.2` & `§4.4` require identical RBAC + ABAC + SoD enforcement across both REST API and AI/MCP channels (`channel='AI'`).

## Decision

We enforce one shared `6`-step default-deny PDP (`app/pdp/engine.py`) across all `127` REST endpoints and all `29` `MCPServer` tools (`app/mcp/guardrails.py`), block high-impact actions (`payroll.finalize`, `employee.terminate`, `employee.salary.modify`) on `channel='AI'`, redact statutory/salary strings before persistence, and disable SQLAlchemy engine creation whenever `SERVICE_NAME=ai_assistant` or `DATABASE_URL=""` (`DatabaseDisabledError` HTTP `503` in `app/db/session.py`).

## Alternatives Considered

### Alternative 1: Give AI Agents Read-Only SQL Credentials With Prompt Guardrails
- **Pros**: Fewer API wrappers needed initially.
- **Cons**: Directly violates `HRMS SRS §9` and risks prompt-injection leakage beyond row-level and sensitivity-class policy boundaries.
- **Why not**: Unacceptable security risk for medical, payroll, and statutory data.

### Alternative 2: Separate PDP Checklists Between REST and MCP
- **Pros**: Simpler local prototyping per endpoint.
- **Cons**: Causes REST vs AI permission drift on the mandatory `20`-cell `§4.4` matrix.
- **Why not**: Shared PDP guarantees parity between UI/REST and AI/MCP.

## Consequences

### Positive
- Verified `20`-cell `HRMS FSD §4.4` parity across API and AI channels plus typed `503 DB_DISABLED` protection in `docker-compose.yml` (`hrms-ai`).
- Every restricted access and AI decision logs an immutable audit entry with `@nist ac-3`, `ac-6`, `au-2`, `si-10`, `si-11` traceability.

### Negative
- In standalone `SERVICE_NAME=ai_assistant` DB-less mode, routes not yet converted to HTTP proxy calls fail closed with HTTP `503`.

### Risks
- Remaining direct DB session call inside `ai_assistant` when running in unified `all` mode; mitigated by extracting an HTTP `HrmsApiClient` adapter for `services/ai_assistant/` in Phase 1 (`Module B6`).
