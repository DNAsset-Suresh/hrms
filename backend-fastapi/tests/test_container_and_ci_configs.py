"""Tests for container hardening, DB-less ai_assistant runtime, Compose & CI configs."""

from __future__ import annotations

import importlib
import json
from pathlib import Path
from typing import Any
from uuid import uuid4

import yaml
from fastapi.testclient import TestClient

from app.core.config import get_settings

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
BACKEND_ROOT = REPO_ROOT / "backend-fastapi"


def test_dockerfile_enforces_non_root_and_frozen_uv() -> None:
    dockerfile = (BACKEND_ROOT / "Dockerfile").read_text(encoding="utf-8")
    assert "uv sync --frozen --no-dev" in dockerfile
    assert "USER hrms" in dockerfile
    assert "HEALTHCHECK" in dockerfile
    assert "/app/docker-entrypoint.sh" in dockerfile


def test_compose_isolates_db_less_ai_assistant_and_uses_postgis() -> None:
    compose: dict[str, Any] = yaml.safe_load((REPO_ROOT / "docker-compose.yml").read_text(encoding="utf-8"))
    services = compose["services"]
    assert "postgis/postgis" in services["postgres"]["image"]
    assert services["hrms-api"]["environment"]["SERVICE_NAME"] == "api"
    assert services["hrms-worker"]["environment"]["SERVICE_NAME"] == "worker"

    ai_env = services["hrms-ai"]["environment"]
    assert ai_env["SERVICE_NAME"] == "ai_assistant"
    assert ai_env["DATABASE_URL"] == ""
    assert "no-new-privileges:true" in services["hrms-ai"]["security_opt"]
    assert "ALL" in services["hrms-ai"]["cap_drop"]


def test_ci_workflow_runs_postgis_standards_and_trivy_scan() -> None:
    workflow: dict[str, Any] = yaml.safe_load(
        (REPO_ROOT / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")
    )
    jobs = workflow["jobs"]
    pg_image = jobs["backend-quality-and-tests"]["services"]["postgres"]["image"]
    assert "postgis/postgis" in pg_image

    backend_steps = "\n".join(s.get("run", "") for s in jobs["backend-quality-and-tests"]["steps"])
    assert "scripts/check_coding_standards.py" in backend_steps
    assert "pytest -v" in backend_steps

    scan_steps = jobs["container-build-and-scan"]["steps"]
    assert any("trivy-action" in s.get("uses", "") for s in scan_steps)


def test_db_less_session_guard_allows_ai_assistant_boot_without_database_url(
    monkeypatch: Any,
) -> None:
    import app.db.session as session_mod
    import app.main as main_mod

    try:
        monkeypatch.setenv("SERVICE_NAME", "ai_assistant")
        monkeypatch.setenv("DATABASE_URL", "")
        monkeypatch.setenv("DATABASE_SYNC_URL", "")
        get_settings.cache_clear()
        importlib.reload(session_mod)
        assert session_mod.engine is None
        assert session_mod.AsyncSessionLocal is None

        app = main_mod.create_app("ai_assistant")
        client = TestClient(app)
        resp = client.get("/api/v1/health")
        assert resp.status_code == 200
        assert resp.json()["database"] == "disabled-db-less"

        # Verify calling an authenticated DB-backed route in DB-less mode returns typed 503 AppError
        dev_identity = json.dumps({"user_id": str(uuid4()), "roles": ["EMPLOYEE"]})
        db_resp = client.post(
            "/api/v1/ai/chat",
            json={"prompt": "list my branches"},
            headers={"X-Dev-Identity": dev_identity},
        )
        assert db_resp.status_code == 503
        err_body = db_resp.json()["error"]
        assert err_body["code"] == "DB_DISABLED"
        assert "correlation_id" in err_body
    finally:
        monkeypatch.delenv("SERVICE_NAME", raising=False)
        monkeypatch.delenv("DATABASE_URL", raising=False)
        monkeypatch.delenv("DATABASE_SYNC_URL", raising=False)
        get_settings.cache_clear()
        importlib.reload(session_mod)
