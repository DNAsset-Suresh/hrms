# BTP HRMS Workspace SDLC Skills

This folder contains Antigravity auto-discovered workspace skills (`.agents/skills/<name>/SKILL.md`) tailored to the **BTP HRMS** SDLC lifecycle (`Artifacts/` + `backend-fastapi/` + `frontend/`).

| Stage | Skill | Purpose |
| --- | --- | --- |
| 0. Baseline (Always First) | [coding-standards](./coding-standards/SKILL.md) | Baseline naming, readability, KISS/DRY/YAGNI, immutability, and code-quality standards (sourced from `affaan-m/ECC`). **Always apply before designing or writing code.** |
| 1. Requirements & Design | [sdlc-requirements](./sdlc-requirements/SKILL.md) | Trace changes to `HR-FR-*`, `HR-FSD-*`, `HR-SCR-*`, `H1`–`H12`, and system boundaries (`Shared Core`, `CRMS`, `FMS`). |
| 2. Database & Migrations | [sdlc-db-migration](./sdlc-db-migration/SKILL.md) | Author SQLAlchemy 2.0 models, Alembic migrations, RLS policies, partitions, and `BYTEA`/PostGIS columns. |
| 3. API & PDP Governance | [sdlc-api-and-pdp](./sdlc-api-and-pdp/SKILL.md) | Build FastAPI routes, Pydantic schemas, transactional outbox events, and 6-step PDP + SoD enforcement. |
| 4. MCP Server Bundling | [sdlc-mcp-tools](./sdlc-mcp-tools/SKILL.md) | Expose FastAPI domain capabilities as `FastMCP` tools gated by `channel='AI'` PDP and PII redaction. |
| 5. Testing & Release Gates | [sdlc-test-and-release](./sdlc-test-and-release/SKILL.md) | Run unit/API/MCP tests, the 20-cell `hrms-fsd §4.4` policy matrix, frontend checks, and `R1`/`R2`/`R3` exit gates. |
| 6. Enterprise API & Resilience Audit | [api-resilience-audit](./api-resilience-audit/SKILL.md) | End-to-end endpoint inventory, 23-role RBAC/ABAC matrix, contract/DB validation, failure injection, recovery testing, and 16-section audit deliverable. |
