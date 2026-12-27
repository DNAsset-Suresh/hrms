# ADR-0031: Three-tier Git branching, one feature branch per requirement

**Date**: 2026-12-28
**Status**: accepted
**Deciders**: DNAssets

## Context

Work had been committed straight to one long-lived branch, `feat/fastapi-postgres-mcp`, while `main` still held the retired Express application. Requirements are now built one at a time and need a tested place to collect before release.

## Decision

`main` is production and changes only by a pull request from `development`. `development` changes only by merging a finished feature branch after all checks pass. Each requirement gets `feature/hr-fr-NNN-name` from `development`, deleted after the merge.

## Alternatives Considered

### Alternative 1: Feature branches straight to `main`
- **Pros**: one step fewer.
- **Cons**: unfinished releases reach production.
- **Why not**: the owner wants a tested integration tier.

### Alternative 2: Keep one long-lived feature branch
- **Pros**: nothing to set up.
- **Cons**: no review point and no clean rollback per requirement.
- **Why not**: it does not separate production from work in progress.

## Consequences

### Positive
- Each requirement is one reviewable pull request.

### Negative
- A release needs a second pull request, `development` to `main`.

### Risks
- GitHub does not enforce these rules until a repository administrator protects `main` and `development`.
- `development` started from commit `1655bfc`, not `main`.
