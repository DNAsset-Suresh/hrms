---
name: sdlc-mcp-tools
description: >-
  Bundle FastAPI HRMS domain services into Model Context Protocol (MCP) tools
  with strict caller-identity PDP checks, high-impact action blocks, and PII
  redaction. Use when creating, updating, or auditing MCP tools and resources.
---

# SDLC Stage 4: MCP Server Tool Bundling & Guardrails

Use this skill when exposing HRMS endpoints/services through the `FastMCP` server in `backend-fastapi/app/mcp/`.

## Non-Negotiable Safety Rules (`HR-FR-047`–`049`, `HRMS FSD §4.4`)

1. **Caller Identity Only:** Every MCP tool invocation must execute under the **signed-in user's identity and ABAC attributes**. Never give the MCP server direct raw SQL access or an elevated service credential for data reads.
2. **Same PDP, `channel = 'AI'`:** Wrap every MCP tool with the central PDP (`channel='AI'`) before invoking FastAPI service functions. On denial, return only the structured reason class (`MISSING_PERMISSION`, `OUT_OF_SCOPE`, `RESTRICTED_CLASS`, `HIGH_IMPACT_ACTION`) and never leak restricted names, salaries, or medical details.
3. **High-Impact Action Blocklist:** Irreversible or sensitive mutations (`payroll.finalize`, employee termination/separation, direct salary edits) **must be refused** via MCP (`HIGH_IMPACT_ACTION`) with guidance to the authorized UI screen (`HR-SCR-*`) and approver role.
4. **PII Redaction & Audit (`hr_ai_interactions`):** Redact statutory IDs (`PAN`, `UAN`, `ESI`, `AADHAAR_REF`), bank tokens/numbers, and salary figures before persisting `prompt_redacted` and `response_summary`, linking `decision_ids` to `hr_policy_decisions`.
5. **Consolidated Aggregation (`group_size >= 5`):** Any summary/reporting MCP tool must enforce minimum group size `5` for consolidated views (`HR-FR-051`).

## Steps to Bundle an Endpoint as an MCP Tool

1. Verify the underlying FastAPI service method enforces PDP + RLS + Pydantic validation.
2. Register the tool in `backend-fastapi/app/mcp/tools_*.py` using the `@pdp_mcp_tool(action=..., sensitivity_class=..., high_impact=...)` wrapper with clear docstrings and typed Pydantic parameters.
3. Verify the tool against the **20-cell `hrms-fsd §4.4` matrix** and prompt-injection tests across all 12 roles (`Branch Manager`, `Board Member`, `CTO`, `HR Admin`, `Associate Finance Officer`, etc.).
