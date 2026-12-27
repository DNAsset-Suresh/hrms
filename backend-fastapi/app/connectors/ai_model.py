"""Pluggable AiModelPort adapters (deterministic safe mock & Azure OpenAI HTTPS)."""

from __future__ import annotations

import json
import re
from typing import Any

import httpx

from app.connectors.http_live import UpstreamUnavailableError
from app.connectors.protocols import AiSynthesisRequest, AiSynthesisResult
from app.core.logging import redact_text

_EMAIL_PATTERN = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
_API_VERSION = "2024-06-01"


def _scrub_ai_output(text: str) -> str:
    return _EMAIL_PATTERN.sub("[REDACTED_EMAIL]", redact_text(text.strip()))


class MockAiModelAdapter:
    """Deterministic zero-network AI synthesizer used in mock/offline environments."""

    async def synthesize_response(self, req: AiSynthesisRequest) -> AiSynthesisResult:
        """Return policy-safe redacted summary directly from intent and structured counts."""
        summary = _scrub_ai_output(f"Permitted response for intent '{req.intent_key}'.")
        return AiSynthesisResult(summary=summary, mode="mock", model_name="deterministic-policy-safe")


class AzureOpenAiModelAdapter:
    """Azure OpenAI chat completions adapter enforcing system guardrails & output redaction."""

    def __init__(
        self,
        *,
        endpoint: str,
        deployment: str,
        api_key: str = "",
        timeout_seconds: float = 10.0,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._endpoint = endpoint.strip().rstrip("/")
        self._deployment = deployment.strip()
        self._api_key = api_key.strip()
        self._timeout = timeout_seconds
        self._transport = transport

    def _build_messages(self, req: AiSynthesisRequest) -> list[dict[str, str]]:
        return [
            {
                "role": "system",
                "content": (
                    "You are the BTP HRMS read-only policy-guarded assistant. "
                    "Summarize ONLY the provided JSON metrics cleanly without inventing facts "
                    "or exposing statutory IDs, bank numbers, salaries, or medical details."
                ),
            },
            {
                "role": "user",
                "content": json.dumps(
                    {
                        "intent": req.intent_key,
                        "prompt": _scrub_ai_output(req.prompt_redacted),
                        "sources": list(req.sources),
                        "data": req.structured_data,
                    }
                ),
            },
        ]

    async def synthesize_response(self, req: AiSynthesisRequest) -> AiSynthesisResult:
        """Synthesize concise summary through Azure OpenAI and redact sensitive patterns."""
        if not self._endpoint or not self._deployment:
            raise UpstreamUnavailableError(
                "azure_openai",
                "AZURE_OPENAI_ENDPOINT and AZURE_OPENAI_DEPLOYMENT are required for live AI synthesis.",
            )
        url = f"{self._endpoint}/openai/deployments/{self._deployment}/chat/completions?api-version={_API_VERSION}"
        headers = {
            "Content-Type": "application/json",
            "X-Correlation-ID": req.correlation_id,
            **({"api-key": self._api_key} if self._api_key else {}),
        }
        try:
            async with httpx.AsyncClient(timeout=self._timeout, transport=self._transport) as client:
                resp = await client.post(
                    url,
                    headers=headers,
                    json={"messages": self._build_messages(req), "temperature": 0.1, "max_tokens": 250},
                )
        except httpx.HTTPError as exc:
            raise UpstreamUnavailableError("azure_openai", str(exc)) from exc
        if resp.status_code >= 400:
            raise UpstreamUnavailableError("azure_openai", f"Azure OpenAI returned HTTP {resp.status_code}")

        body: dict[str, Any] = resp.json()
        choices = body.get("choices") or []
        first_msg = choices[0].get("message", {}) if choices and isinstance(choices[0], dict) else {}
        finish_reason = str(choices[0].get("finish_reason") or "") if choices else ""
        filtered = finish_reason == "content_filter"
        raw_content = (
            "Response withheld by Azure content safety policy."
            if filtered
            else str(first_msg.get("content") or f"Permitted response for intent '{req.intent_key}'.")
        )
        return AiSynthesisResult(
            summary=_scrub_ai_output(raw_content),
            mode="live",
            model_name=self._deployment,
            filtered=filtered,
        )
