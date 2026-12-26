"""Pydantic v2 schemas for Module H10 — HRMS AI Assistant (HR-SCR-15)."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

MIN_AI_PROMPT_CHARS = 1
MAX_AI_PROMPT_CHARS = 2000


class AiChatRequest(BaseModel):
    """Prompt submitted through HR-SCR-15 HRMS AI assistant."""

    prompt: str = Field(min_length=MIN_AI_PROMPT_CHARS, max_length=MAX_AI_PROMPT_CHARS)
    session_ref: str = Field(default="ui-hr-scr-15", min_length=1, max_length=80)
    branch_id: UUID | None = None
    employee_id: UUID | None = None
    purpose: str | None = Field(default=None, max_length=500)

    @field_validator("prompt")
    @classmethod
    def _reject_blank_prompt(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Prompt must contain non-whitespace characters.")
        return value


class AiChatResponse(BaseModel):
    """Structured AI assistant response aligned 1:1 with PDP decisions (HR-FSD-031)."""

    allowed: bool
    decision: Literal["ALLOW", "DENY", "PARTIAL"]
    reason_code: str
    decision_id: str | None = None
    resolved_action: str
    resolved_resources: dict[str, Any] = Field(default_factory=dict)
    summary: str
    sources: list[str] = Field(default_factory=list)
    data: dict[str, Any] = Field(default_factory=dict)
    guidance: str | None = None


class AiInteractionOut(BaseModel):
    """Redacted audit log entry stored in hr_ai_interactions."""

    model_config = ConfigDict(from_attributes=True)

    interaction_id: UUID
    user_id: UUID
    session_ref: str
    prompt_redacted: str
    resolved_action: str | None = None
    resolved_resources: dict | list | None = None
    decision: str
    reason_code: str
    decision_ids: dict | list | None = None
    response_summary: str | None = None
    created_at: datetime
