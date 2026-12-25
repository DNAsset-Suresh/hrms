# ADR-0001: FastAPI, Async SQLAlchemy 2.0, and PostgreSQL Over Express/MongoDB

**Date**: 2026-12-25
**Status**: accepted
**Deciders**: BTP HRMS Engineering Owner, Platform Architecture Review

## Context

The legacy `backend/` directory (`128` JS/TS files on Express and MongoDB) lacked strict relational integrity for payroll, row-level security (RLS), field-level encryption, and native Python tooling for the Model Context Protocol (`mcp`), RAG, and voice/conversational AI agents. `BTPnDNG_Platform.html` also mandates PostgreSQL (`HRMS DB 1.3`, `78` domain tables across `H1`–`H12`), partitioned audit logs, and an authenticated MCP server.

## Decision

We implement the BTP HRMS backend in Python 3.12+, FastAPI, Pydantic v2, async SQLAlchemy 2.0, `mcp>=2.0.0`, and PostgreSQL (`backend-fastapi/`: `95` `.py` files, `127` REST endpoints, `80` ORM tables) managed by `uv`, superseding Express/MongoDB `backend/`.

## Alternatives Considered

### Alternative 1: Keep Express + Migrate MongoDB to Prisma/Postgres
- **Pros**: Reuses legacy TypeScript handlers in `backend/`.
- **Cons**: Splits Python AI/MCP/RAG workflows into a second runtime and duplicates schema validation across Zod and Python.
- **Why not**: Unifies REST, Pydantic v2 schemas, MCP tools, workers, and AI pipelines in one language.

### Alternative 2: Python Django + DRF
- **Pros**: Built-in admin and synchronous ORM batteries.
- **Cons**: Less natural async SSE/streamable-HTTP MCP transport and heavier boilerplate for OpenAPI-first Pydantic v2 schemas.
- **Why not**: FastAPI provides cleaner async I/O and direct `FastMCP` / `MCPServer` mounting.

## Consequences

### Positive
- One Pydantic v2 model drives request validation, OpenAPI 3.1 contracts, and MCP tool parameter schemas.
- PostgreSQL enables ACID payroll runs, range-partitioned `hr_policy_decisions`, RLS policies, and `BYTEA` encrypted statutory IDs.

### Negative
- Legacy `backend/` (`128` files) remains in the repository as read-only reference until full frontend cutover and decommission.

### Risks
- Frontend `frontend/src/` still contains untyped API helpers (`api.ts`) built during the Express era; mitigated in Phase 2 via OpenAPI-generated TypeScript types and `Result<T, ApiError>`.
