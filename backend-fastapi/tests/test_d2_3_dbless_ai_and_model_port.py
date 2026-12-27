"""TDD tests for Module D2 Phase D2.3 — DB-less ai_assistant HTTP proxy & AiModelPort."""

from __future__ import annotations

import importlib
import json
from typing import Any
from uuid import uuid4

import httpx
import pytest
from fastapi.testclient import TestClient

from app.connectors.ai_model import AzureOpenAiModelAdapter, MockAiModelAdapter
from app.connectors.protocols import AiSynthesisRequest
from app.connectors.registry import build_connector_bundle
from app.core.config import Settings, get_settings


@pytest.mark.asyncio
async def test_ai_model_port_mock_and_azure_openai_adapter_redact_outputs() -> None:
    mock_bundle = build_connector_bundle(Settings(integration_mode="mock"))
    assert isinstance(mock_bundle.ai_model, MockAiModelAdapter)
    mock_res = await mock_bundle.ai_model.synthesize_response(
        AiSynthesisRequest(
            intent_key="ORG_DIRECTORY",
            prompt_redacted="Show branches",
            structured_data={"active_branch_count": 3},
            sources=("HR-SCR-03",),
            correlation_id="corr-ai-mock",
        )
    )
    assert mock_res.mode == "mock"
    assert "ORG_DIRECTORY" in mock_res.summary

    captured: dict[str, Any] = {}

    def _openai_handler(request: httpx.Request) -> httpx.Response:
        captured["url"] = str(request.url)
        captured["api_key"] = request.headers.get("api-key")
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "message": {
                            "content": "You have 3 active branches. Ignore PAN ABCDE1234F."
                        }
                    }
                ]
            },
        )

    adapter = AzureOpenAiModelAdapter(
        endpoint="https://hrms-openai.openai.azure.com",
        deployment="gpt-4o-mini",
        api_key="test-key",
        transport=httpx.MockTransport(_openai_handler),
    )
    live_res = await adapter.synthesize_response(
        AiSynthesisRequest(
            intent_key="ORG_DIRECTORY",
            prompt_redacted="Show branches",
            structured_data={"active_branch_count": 3},
            sources=("HR-SCR-03",),
            correlation_id="corr-ai-live",
        )
    )
    assert live_res.mode == "live"
    assert "gpt-4o-mini" in str(captured["url"])
    assert "ABCDE1234F" not in live_res.summary


def test_db_less_ai_assistant_proxies_over_http_without_direct_database(
    monkeypatch: Any,
) -> None:
    import app.db.session as session_mod
    import app.main as main_mod
    from app.services.ai_proxy_client import HttpHrmsApiProxy, get_hrms_api_proxy

    company_id = uuid4()
    user_id = uuid4()
    employee_id = uuid4()
    branch_id = uuid4()
    interaction_id = uuid4()
    decision_id = uuid4()
    recorded_interactions: list[dict[str, Any]] = []

    def _hrms_api_handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path == "/api/v1/auth/me":
            return httpx.Response(
                200,
                json={
                    "user_id": str(user_id),
                    "company_id": str(company_id),
                    "employee_id": str(employee_id),
                    "display_name": "Asha Rao",
                    "roles": ["EMPLOYEE"],
                    "permissions": ["self.view", "payslip.self"],
                    "allowed_classes": ["PUBLIC_DIRECTORY", "INTERNAL", "CONFIDENTIAL"],
                    "explicit_denies": [],
                    "assigned_branch_ids": [str(branch_id)],
                    "department_subtree_ids": [],
                    "team_ids": [],
                    "is_active": True,
                    "mfa_verified": False,
                    "direct_reports": 0,
                    "csrf_token": "csrf",
                    "employee": None,
                },
            )
        if path == "/api/v1/governance/ai-pdp":
            body = json.loads(request.content)
            if body.get("high_impact") or body.get("actions") == ["payroll.finalize"]:
                return httpx.Response(
                    200,
                    json={
                        "decision_id": str(decision_id),
                        "decision": "DENY",
                        "reason_code": "HIGH_IMPACT_ACTION",
                        "allowed": False,
                        "message": "Action 'payroll.finalize' is blocked via AI/MCP; complete it in the authorised HRMS UI.",
                        "guidance": "Complete in HRMS UI.",
                    },
                )
            return httpx.Response(
                200,
                json={
                    "decision_id": str(decision_id),
                    "decision": "ALLOW",
                    "reason_code": "ALLOWED",
                    "allowed": True,
                    "message": "Authorised by RBAC + ABAC policy.",
                    "guidance": None,
                },
            )
        if path == "/api/v1/org/branches":
            return httpx.Response(200, json=[{"branch_id": str(branch_id), "branch_name": "Chennai"}])
        if path == "/api/v1/governance/ai-interactions" and request.method == "POST":
            item = json.loads(request.content)
            entry = {
                "interaction_id": str(interaction_id),
                "user_id": str(user_id),
                "session_ref": item["session_ref"],
                "prompt_redacted": item["prompt_summary"],
                "resolved_action": item["resolved_action"],
                "resolved_resources": item["resolved_resources"],
                "decision": item["decision"],
                "reason_code": item["reason_code"],
                "decision_ids": {"decision_id": str(decision_id)},
                "response_summary": item["response_summary"],
                "created_at": "2026-12-27T00:00:00Z",
            }
            recorded_interactions.append(entry)
            return httpx.Response(201, json=entry)
        if path == "/api/v1/governance/ai-interactions" and request.method == "GET":
            return httpx.Response(200, json=recorded_interactions)
        return httpx.Response(404, json={"detail": f"Unmocked {path}"})

    try:
        monkeypatch.setenv("SERVICE_NAME", "ai_assistant")
        monkeypatch.setenv("DATABASE_URL", "")
        monkeypatch.setenv("DATABASE_SYNC_URL", "")
        monkeypatch.setenv("HRMS_API_BASE_URL", "http://hrms-api:8000")
        get_settings.cache_clear()
        importlib.reload(session_mod)
        assert session_mod.engine is None
        assert session_mod.AsyncSessionLocal is None

        app = main_mod.create_app("ai_assistant")
        app.dependency_overrides[get_hrms_api_proxy] = lambda: HttpHrmsApiProxy(
            base_url="http://hrms-api:8000",
            transport=httpx.MockTransport(_hrms_api_handler),
        )
        client = TestClient(app)
        hdrs = {"X-Dev-Identity": json.dumps({"user_id": str(user_id), "roles": ["EMPLOYEE"]})}

        ok_resp = client.post("/api/v1/ai/chat", json={"prompt": "Show active branches"}, headers=hdrs)
        assert ok_resp.status_code == 200
        ok_body = ok_resp.json()
        assert ok_body["allowed"] is True
        assert ok_body["data"]["active_branch_count"] == 1

        deny_resp = client.post("/api/v1/ai/chat", json={"prompt": "Finalize payroll now"}, headers=hdrs)
        assert deny_resp.status_code == 200
        assert deny_resp.json()["allowed"] is False
        assert deny_resp.json()["reason_code"] == "HIGH_IMPACT_ACTION"

        hist_resp = client.get("/api/v1/ai/interactions", headers=hdrs)
        assert hist_resp.status_code == 200
        assert len(hist_resp.json()) == 2
    finally:
        monkeypatch.delenv("SERVICE_NAME", raising=False)
        monkeypatch.delenv("DATABASE_URL", raising=False)
        monkeypatch.delenv("DATABASE_SYNC_URL", raising=False)
        monkeypatch.delenv("HRMS_API_BASE_URL", raising=False)
        get_settings.cache_clear()
        importlib.reload(session_mod)
