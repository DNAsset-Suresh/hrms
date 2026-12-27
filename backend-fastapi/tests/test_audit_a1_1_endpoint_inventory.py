"""Audit Phase A1.1: Automated OpenAPI, FastMCP, Route Security-Dep & Frontend Cross-Walk."""

from __future__ import annotations

import asyncio
import pathlib
import re

from fastapi.routing import APIRoute

from app.api.v1.auth import router as auth_router
from app.api.v1.files import router as files_router
from app.api.v1.health import router as health_router
from app.api.v1.notifications import router as notifications_router
from app.main import create_app
from app.mcp.server import mcp
from app.services.service_registry import TEN_HRMS_SERVICES

_REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent.parent
_FRONTEND_SRC = _REPO_ROOT / "frontend" / "src"

_PUBLIC_OR_SIGNED_ROUTE_ALLOWLIST: frozenset[tuple[str, str]] = frozenset({
    ("GET", "/api/v1/health"),
    ("GET", "/api/v1/auth/dev-personas"),
    ("POST", "/api/v1/auth/dev-session"),
    ("POST", "/api/v1/auth/logout"),
    ("GET", "/api/v1/files/{file_id}/content"),
    ("PUT", "/api/v1/files/{file_id}/content"),
})

_NON_MODEL_ROUTE_ALLOWLIST: frozenset[tuple[str, str]] = frozenset({
    ("GET", "/api/v1/health"),
    ("GET", "/api/v1/org/chart/export"),
    ("GET", "/api/v1/files/{file_id}/content"),
    ("PUT", "/api/v1/files/{file_id}/content"),
})


def _collect_all_v1_routes() -> dict[tuple[str, str], APIRoute]:
    routers = [health_router, auth_router, files_router, notifications_router]
    for svc in TEN_HRMS_SERVICES.values():
        for sr in svc.routers:
            if sr not in routers:
                routers.append(sr)

    collected: dict[tuple[str, str], APIRoute] = {}
    for router in routers:
        for route in router.routes:
            if not isinstance(route, APIRoute):
                continue
            full_path = f"/api/v1{route.path}" if not route.path.startswith("/api/v1") else route.path
            for method in route.methods:
                if method == "HEAD":
                    continue
                collected[(method, full_path)] = route
    return collected


def _flattened_dep_names(route: APIRoute) -> set[str]:
    names: set[str] = set()
    stack = list(route.dependant.dependencies)
    while stack:
        dep = stack.pop()
        names.add(getattr(dep.call, "__name__", repr(dep.call)))
        stack.extend(getattr(dep, "dependencies", []))
    return names


def _collect_frontend_api_calls() -> set[tuple[str, str, str]]:
    tpl_pat = re.compile(
        r"\b(get|post|put|patch|del|useGet)\s*(?:<[^>]+>)?\s*\(\s*(?:`([^`]+)`|'([^']+)'|\"([^\"]+)\")"
    )
    calls: set[tuple[str, str, str]] = set()
    for ts_file in sorted(_FRONTEND_SRC.rglob("*.ts*")):
        if "test" in ts_file.parts:
            continue
        text = ts_file.read_text(encoding="utf-8")
        for match in tpl_pat.finditer(text):
            fn_name = match.group(1)
            raw = match.group(2) or match.group(3) or match.group(4) or ""
            if not raw.startswith("/"):
                continue
            method = "DELETE" if fn_name == "del" else ("GET" if fn_name == "useGet" else fn_name.upper())
            cleaned = re.sub(r"\$\{toQueryString[\s\S]*$", "", raw)
            cleaned = re.sub(r"\$\{(?:qs|q|params)\}", "", cleaned)
            cleaned = cleaned.split("?", 1)[0].removeprefix("/api/v1")
            norm_path = re.sub(r"\$\{[^}]+\}", "{id}", cleaned)
            calls.add((str(ts_file.relative_to(_FRONTEND_SRC)), method, norm_path))
    return calls


def test_audit_a1_1_all_routes_guarded_and_openapi_complete() -> None:
    app = create_app("all")
    openapi_paths = app.openapi().get("paths", {})
    total_openapi_ops = sum(len(v) for v in openapi_paths.values())
    assert len(openapi_paths) >= 143
    assert total_openapi_ops >= 190

    routes = _collect_all_v1_routes()
    assert len(routes) >= 189

    for (method, path), route in routes.items():
        deps = _flattened_dep_names(route)
        has_pdp = any("pdp" in d.lower() or "require_" in d.lower() or "_dep" in d.lower() for d in deps)
        has_auth = "get_caller_identity" in deps or has_pdp
        if (method, path) not in _PUBLIC_OR_SIGNED_ROUTE_ALLOWLIST:
            assert has_auth, f"Unprotected route discovered: {method} {path} (deps={sorted(deps)})"

        if route.response_model is None and method != "DELETE" and (method, path) not in _NON_MODEL_ROUTE_ALLOWLIST:
            raise AssertionError(f"Missing response_model on {method} {path}")


def test_audit_a1_1_frontend_calls_match_backend_openapi_and_mcp_registered() -> None:
    openapi_paths = create_app("all").openapi().get("paths", {})
    normalized_backend = {
        (method.upper(), re.sub(r"\{[^}]+\}", "{id}", path.removeprefix("/api/v1")))
        for path, ops in openapi_paths.items()
        for method in ops
        if path.startswith("/api/v1")
    }

    fe_calls = _collect_frontend_api_calls()
    assert len(fe_calls) >= 180
    unmatched = [
        f"{method} {path} <- {src}"
        for src, method, path in sorted(fe_calls)
        if (method, path) not in normalized_backend and (method, path.rstrip("/")) not in normalized_backend
    ]
    assert unmatched == []

    tools = asyncio.run(mcp.list_tools())
    assert len(tools) >= 34
