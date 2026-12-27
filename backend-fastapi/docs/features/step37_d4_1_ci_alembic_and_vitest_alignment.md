# Step 37 (`D4.1`): CI Workflow Alignment, Container Alembic Packaging & Vitest Gate

## Scope & Requirements
- **Module:** `D4` (CI/CD Alignment, Alembic Automation & Final Stack Sign-off) — **Phase `D4.1`**
- **Skills Applied:** `deployments-cicd`, `docker-patterns`, `database-standards`, `modern-security-standards`, `coding-standards`
- **Files Covered:**
  - `.github/workflows/ci.yml`
  - `backend-fastapi/Dockerfile`
  - `docker-compose.yml`
  - `backend-fastapi/tests/test_container_and_ci_configs.py`

## Verification Checklist
- [x] `.github/workflows/ci.yml` stamps baseline `0001_initial_hrms_schema`, executes `alembic upgrade head`, verifies `alembic current`, and runs `check_coding_standards.py`, `ruff`, `mypy`, `pytest -v`, and worker smoke.
- [x] `.github/workflows/ci.yml` `frontend-quality-and-build` runs `npm run lint`, `npm run typecheck`, `npm run build`, AND `npm test` (full Vitest suite).
- [x] `backend-fastapi/Dockerfile` copies `alembic.ini`, `alembic/`, and `sql/` owned by non-root `hrms:hrms`.
- [x] `docker-compose.yml` runs dedicated `hrms-migrate` init service cleanly before starting `hrms-api` and `hrms-worker` (`service_completed_successfully`).
- [x] Full backend verification gates pass (`check_coding_standards.py`, `ruff`, `mypy`, `pytest`).
