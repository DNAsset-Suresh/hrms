# ADR-0006: Vertical Slice Decomposition With Shrinking AST/TS Quality Ratchets

**Date**: 2026-12-25
**Status**: accepted
**Deciders**: BTP HRMS Engineering Owner, Code Quality Review

## Context

Rapid migration produced `8` backend Python files `> 450` lines (up to `1,034` lines), `48` AST functions `> 50` lines, and `21` frontend TypeScript/React files `> 400` lines containing `690` explicit `any` annotations (`2,011` lines in `Recruitment.tsx`). Rewriting everything simultaneously risks breaking working behavior, whereas leaving caps unenforced lets debt keep growing.

## Decision

We enforce zero new regressions via automated CI/test ratchets (`backend-fastapi/scripts/check_coding_standards.py`, `frontend/scripts/check_frontend_standards.mjs`, and `standards_allowlist.json`) while decomposing one module at a time into `<= 350`-line submodule packages with barrel `__init__.py` re-exports (completed first for Payroll `H7`: `app/services/payroll/` replacing `payroll.py`, removing `8` allowlist entries).

## Alternatives Considered

### Alternative 1: Big-Bang Rewrite of All Monolithic Services and React Pages
- **Pros**: Clears all legacy size and `any` debt in one milestone.
- **Cons**: High regression risk across `127` endpoints and `34` frontend pages; delays runnable increments.
- **Why not**: Violates safe, verifiable, step-by-step refactoring.

### Alternative 2: Advisory-Only Code Style Guidelines Without CI Enforcement
- **Pros**: Zero build failures on existing files.
- **Cons**: Already failed to prevent `1,000+`-line services and `690` `any` annotations.
- **Why not**: Automated ratchets caught real violations immediately during Module G2 and Module B1.

## Consequences

### Positive
- Every new file/function strictly respects `CODING_STANDARDS` (`<= 450`L Python / `<= 400`L TS, `<= 50`L function, `0` new `any`, `@nist` control tags, thin routers, DB-free connectors).
- Callers (`api/v1/`, `mcp/`, `tests/`) remain untouched during backend package extraction.

### Negative
- `standards_allowlist.json` still tracks `7` Python files, `40` Python functions, `21` frontend files, and `690` `any` occurrences until Phases 1–2 complete.

### Risks
- Allowlist stagnation if later steps are skipped; mitigated by executing the phased checklist (`Modules B2`–`B6`, `F1`–`F6`) sequentially with shrinking ratchet edits per commit.
