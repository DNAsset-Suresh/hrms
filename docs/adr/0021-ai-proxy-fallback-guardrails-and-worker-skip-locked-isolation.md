# 0021 — AI Proxy Fallback Resilience, Extended Guardrails & Worker Skip-Locked Batch Isolation

- **Status:** accepted
- **Date:** 2026-12-27
- **Deciders:** HRMS Platform Architecture & Security Audit Team
- **Audit Scope:** Audit Module `A5`, Phase `A5.2` (`H10` Zero-Trust AI Assistant / `FastMCP` Guardrails & Async Worker / Service Bus Resilience)

## Context

Resilience, prompt-security, and concurrency auditing of `ai_assistant.py`, `ai_proxy_client.py`, `mcp/guardrails.py`, `outbox.py`, `worker/runner.py`, and `worker/r1_inbound.py` identified five operational & security gaps:

1. **Audit Rollback / Hard Failure on Live `AiModelPort` Outage:** When `AzureOpenAiModelAdapter.synthesize_response` raised `UpstreamUnavailableError` after PDP `ALLOW`, both `handle_ai_chat` and `handle_ai_chat_proxy` failed with `503` prior to commit, rolling back `hr_policy_decisions` / `hr_ai_interactions` / outbox records instead of degrading to deterministic safe summaries.
2. **Proxy Downstream Denial Logging & Prompt Redaction Gap:** In `handle_ai_chat_proxy`, `AppError` exceptions from `proxy.fetch_intent_data` escaped without persisting an `hr_ai_interactions` audit record, and `proxy.record_interaction` received unredacted prompt text.
3. **High-Impact Synonym & Redaction Gaps:** Synonyms such as `"approve payroll"`, `"run payroll"`, `"offboard employee"`, and `"edit ctc"` bypassed `high_impact=True`; `redact_ai_text` omitted email patterns; `sanitize_event_payload` did not strip `"password"`, `"token"`, `"secret"`, `"authorization"`, `"ifsc_code"`, or `"account_token"`.
4. **Multi-Worker Outbox Race:** `relay_pending_outbox_events` selected `PENDING` outbox rows without `FOR UPDATE SKIP LOCKED`, risking duplicate Service Bus dispatches across worker replicas.
5. **Inbound Batch Poisoning & Concurrent Inbox `IntegrityError`:** `process_inbound_event` lacked nested savepoint (`begin_nested`) handling for concurrent `message_id` `IntegrityError` collisions, and `_handle_inbound_bus_message` did not roll back failed message state before processing subsequent messages in the same batch.

## Decision

1. Degrade `_synthesize_allowed_summary` gracefully on `UpstreamUnavailableError` to a deterministic policy-safe summary so audited DB/proxy state commits cleanly.
2. Catch `AppError` in `_evaluate_proxy_pdp_and_fetch` to return structured `DENY` responses and pass `redact_ai_text(payload.prompt)` to `proxy.record_interaction`.
3. Extract cohesive intent rules into `app/services/ai_intents.py` with expanded high-impact synonyms, add email redaction to `redact_ai_text`, and add credential/bank token keys to `sanitize_event_payload`.
4. Guard `relay_pending_outbox_events` with `.with_for_update(skip_locked=True)`, wrap `HrInboxEvent` inserts in a savepoint handling `IntegrityError -> DUPLICATE`, and roll back dirty transactions on poisoned inbound messages inside `_handle_inbound_bus_message`.

## Consequences

- Transient Azure OpenAI outages no longer break `/api/v1/ai/chat` or discard audit records, multi-worker outbox relays avoid duplicate delivery, and single poisoned Service Bus messages dead-letter cleanly without aborting remaining batch items.
- Verified via [`test_audit_a5_2_ai_mcp_worker_resilience.py`](../../backend-fastapi/tests/test_audit_a5_2_ai_mcp_worker_resilience.py) (`302 passed` across the backend suite, `0` coding-standards violations, `ruff check .` clean, and `mypy app scripts` `152` files clean).
