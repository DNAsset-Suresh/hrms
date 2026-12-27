"""HTTP proxy client allowing DB-less SERVICE_NAME=ai_assistant to call hrms-api."""

from __future__ import annotations

from typing import Any
from uuid import UUID

import httpx
from fastapi import Request

from app.connectors.http_live import UpstreamUnavailableError
from app.core.auth import CallerIdentity
from app.core.config import get_settings
from app.core.errors import ForbiddenError, NotFoundError, UnauthorizedError
from app.core.logging import get_correlation_id
from app.db.session import DatabaseDisabledError
from app.schemas.ai_assistant import AiChatRequest

_FORWARD_HEADER_NAMES = ("authorization", "x-dev-identity", "cookie", "x-correlation-id")


def extract_forward_headers(request: Request) -> dict[str, str]:
    """Extract auth, dev-session, cookie, and correlation headers for downstream API hops."""
    forwarded: dict[str, str] = {}
    for name in _FORWARD_HEADER_NAMES:
        val = request.headers.get(name)
        if val:
            forwarded[name] = val
    forwarded.setdefault("x-correlation-id", get_correlation_id())
    return forwarded


def _parse_opt_uuid(raw: Any) -> UUID | None:
    if not raw:
        return None
    try:
        return UUID(str(raw))
    except ValueError:
        return None


class HttpHrmsApiProxy:
    """Zero-DB HTTP adapter forwarding identity hydration, PDP checks, reads & AI audit to hrms-api."""

    def __init__(
        self,
        *,
        base_url: str,
        timeout_seconds: float = 5.0,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._base_url = base_url.strip().rstrip("/")
        self._timeout = timeout_seconds
        self._transport = transport

    def is_configured(self) -> bool:
        """Return True when HRMS_API_BASE_URL is non-empty."""
        return bool(self._base_url)

    async def _request(
        self,
        method: str,
        path: str,
        *,
        headers: dict[str, str],
        json_body: dict[str, Any] | None = None,
        params: dict[str, Any] | None = None,
    ) -> Any:
        if not self._base_url:
            raise DatabaseDisabledError()
        url = f"{self._base_url}{path}"
        try:
            async with httpx.AsyncClient(timeout=self._timeout, transport=self._transport) as client:
                resp = await client.request(method, url, headers=headers, json=json_body, params=params)
        except httpx.HTTPError as exc:
            raise UpstreamUnavailableError("hrms_api", str(exc)) from exc
        if resp.status_code == 401:
            raise UnauthorizedError("Upstream hrms-api rejected caller credentials.")
        if resp.status_code == 403:
            raise ForbiddenError("Upstream hrms-api denied access.")
        if resp.status_code == 404:
            raise NotFoundError("Upstream resource")
        if resp.status_code >= 500:
            raise UpstreamUnavailableError("hrms_api", f"hrms-api returned HTTP {resp.status_code}")
        resp.raise_for_status()
        return resp.json()

    async def hydrate_caller(
        self, base_caller: CallerIdentity, forward_headers: dict[str, str]
    ) -> CallerIdentity:
        """Hydrate authoritative DB scopes/roles/is_active from hrms-api /api/v1/auth/me."""
        me = await self._request("GET", "/api/v1/auth/me", headers=forward_headers)
        return CallerIdentity(
            user_id=_parse_opt_uuid(me.get("user_id")) or base_caller.user_id,
            company_id=_parse_opt_uuid(me.get("company_id")) or base_caller.company_id,
            employee_id=_parse_opt_uuid(me.get("employee_id")),
            roles=tuple(str(r) for r in (me.get("roles") or ())),
            assigned_branch_ids=tuple(
                u for u in (_parse_opt_uuid(b) for b in (me.get("assigned_branch_ids") or ())) if u
            ),
            department_subtree_ids=tuple(
                u for u in (_parse_opt_uuid(d) for d in (me.get("department_subtree_ids") or ())) if u
            ),
            team_ids=tuple(u for u in (_parse_opt_uuid(t) for t in (me.get("team_ids") or ())) if u),
            is_active=bool(me.get("is_active", True)),
            mfa_verified=bool(me.get("mfa_verified", base_caller.mfa_verified)),
            explicit_denies=tuple(str(d) for d in (me.get("explicit_denies") or ())),
        )

    async def evaluate_ai_pdp(
        self,
        *,
        actions: tuple[str, ...],
        resource_type: str,
        sensitivity_class: str,
        branch_id: UUID | None,
        owner_employee_id: UUID | None,
        aggregation_level: str,
        domain: str,
        high_impact: bool,
        purpose: str | None,
        forward_headers: dict[str, str],
    ) -> dict[str, Any]:
        """Evaluate channel='AI' PDP and record immutable hr_policy_decisions on hrms-api."""
        body = {
            "actions": list(actions),
            "resource_type": resource_type,
            "sensitivity_class": sensitivity_class,
            "branch_id": str(branch_id) if branch_id else None,
            "owner_employee_id": str(owner_employee_id) if owner_employee_id else None,
            "aggregation_level": aggregation_level,
            "domain": domain,
            "high_impact": high_impact,
            "purpose": purpose,
        }
        return dict(await self._request("POST", "/api/v1/governance/ai-pdp", headers=forward_headers, json_body=body))

    async def fetch_intent_data(
        self,
        *,
        intent_key: str,
        branch_id: UUID | None,
        payload: AiChatRequest,
        forward_headers: dict[str, str],
    ) -> dict[str, Any]:
        """Execute read-only HTTP query against hrms-api after PDP ALLOW."""
        purpose_hdr = {
            **forward_headers,
            **({"X-Access-Purpose": payload.purpose} if payload.purpose else {"X-Access-Purpose": "HRMS AI assistant read"}),
        }
        if intent_key == "MY_PAYSLIPS":
            slips = await self._request("GET", "/api/v1/payroll/payslips/me", headers=purpose_hdr)
            return {"payslip_count": len(slips)}
        if intent_key == "BRANCH_PAYROLL" and branch_id is not None:
            items = await self._request(
                "GET", "/api/v1/payroll/fms-projections", headers=purpose_hdr, params={"branch_id": str(branch_id)}
            )
            return {"branch_result_count": len(items), "items": items}
        if intent_key == "ATTENDANCE_EXCEPTIONS":
            rows = await self._request(
                "GET", "/api/v1/attendance/exceptions", headers=purpose_hdr, params={"status": "OPEN"}
            )
            return {"open_exception_count": len(rows), "exception_types": [r.get("exception_type") for r in rows[:20]]}
        if intent_key == "PERFORMANCE_SUMMARY":
            kpis = await self._request("GET", "/api/v1/performance/kpis", headers=purpose_hdr)
            sops = await self._request("GET", "/api/v1/performance/sops/pending", headers=purpose_hdr)
            return {"kpi_count": len(kpis), "pending_sop_count": len(sops)}
        if payload.employee_id is not None and intent_key == "ORG_DIRECTORY":
            prof = await self._request("GET", f"/api/v1/employees/{payload.employee_id}", headers=purpose_hdr)
            name = f"{prof.get('first_name', '')} {prof.get('last_name') or ''}".strip()
            return {"employee_number": prof.get("employee_number"), "display_name": name}
        branches = await self._request("GET", "/api/v1/org/branches", headers=purpose_hdr)
        return {"active_branch_count": len(branches)}

    async def record_interaction(
        self,
        *,
        session_ref: str,
        prompt_summary: str,
        resolved_action: str,
        resolved_resources: dict[str, Any],
        decision: str,
        reason_code: str,
        decision_id: str | None,
        response_summary: str,
        forward_headers: dict[str, str],
    ) -> None:
        """Persist redacted interaction log on hrms-api."""
        await self._request(
            "POST",
            "/api/v1/governance/ai-interactions",
            headers=forward_headers,
            json_body={
                "session_ref": session_ref,
                "prompt_summary": prompt_summary,
                "resolved_action": resolved_action,
                "resolved_resources": resolved_resources,
                "decision": decision,
                "reason_code": reason_code,
                "decision_id": decision_id,
                "response_summary": response_summary,
            },
        )

    async def list_interactions(
        self, *, limit: int, offset: int, forward_headers: dict[str, str]
    ) -> list[dict[str, Any]]:
        """Fetch scoped redacted AI interaction logs via hrms-api."""
        return list(
            await self._request(
                "GET",
                "/api/v1/governance/ai-interactions",
                headers=forward_headers,
                params={"limit": limit, "offset": offset},
            )
        )


def get_hrms_api_proxy() -> HttpHrmsApiProxy:
    """FastAPI dependency constructing HttpHrmsApiProxy from runtime settings."""
    cfg = get_settings()
    return HttpHrmsApiProxy(base_url=cfg.hrms_api_base_url, timeout_seconds=cfg.connector_timeout_seconds)
