# Feature Doc, Plan & Verification Checklist — Module `D1`, Phase `D1.1`: Async Session Event-Loop Isolation

> **Skills Applied:** `coding-standards`, `error-handling`, `api-design`, `database-standards`, `modern-security-standards`, `fastapi-patterns`  
> **Traceability:** Stage D — Module `D1`, Phase `D1.1` (`232/232` PG19 stability; fixes `test_pg19_r1_6_mcp_parity_tools_end_to_end_and_audit`)

---

## 1. Root Cause & Solution

- **Observed Defect:** `uv run pytest -q` failed `1/232` (`test_pg19_r1_6_mcp_parity_tools_end_to_end_and_audit`) with `RuntimeError: Event loop is closed` on Windows `ProactorEventLoop` because `app.db.session.engine` held idle pooled `asyncpg` connections bound to an earlier function-scoped test event loop.
- **Design (`app/db/session.py` + `app/core/auth.py`):**
  1. Select `NullPool` when running in `APP_ENV=test` or under `pytest` (`pool_pre_ping` / `pool_size=10, max_overflow=20` preserved in non-test runtime).
  2. Detect loop transitions cleanly in `get_session_maker()` when a pooled engine is accessed from a new running event loop, rebinding safely so multi-loop runners never hit `RuntimeError: Event loop is closed`.
  3. Route `app/core/auth.py:_hydrate_from_request_db` through `get_session_maker()` cleanly while keeping `DatabaseDisabledError` (`503 DB_DISABLED`) fail-closed when `ai_assistant` runs DB-less.

## 2. Verification Checklist

- [x] New regression test `tests/test_d1_1_db_session_loop.py` (`48`L) failed (`RED`) before the fix and passed (`GREEN`) after.
- [x] `uv run pytest -v` hits `100%` pass rate (`234 passed in 19.91s`, `0` failures across all unit + live PG19 tests).
- [x] `uv run python scripts/check_coding_standards.py` (`0` violations), `uv run ruff check .`, and `uv run mypy app scripts` (`142` source files) pass with `0` violations.
