"""Tests for automated coding-standards, boundary, and NIST control guardrails."""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path
from typing import Any


def _load_checker() -> Any:
    script_path = Path(__file__).resolve().parent.parent / "scripts" / "check_coding_standards.py"
    spec = importlib.util.spec_from_file_location("check_coding_standards", script_path)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = mod
    spec.loader.exec_module(mod)
    return mod


def test_repo_passes_coding_standards_and_nist_guardrails() -> None:
    checker = _load_checker()
    backend_root = Path(__file__).resolve().parent.parent
    allowlist_path = backend_root / "scripts" / "standards_allowlist.json"
    violations = checker.run_all_checks(backend_root, allowlist_path)
    assert violations == []


def test_guardrail_rejects_oversized_new_function_and_connector_db_import() -> None:
    checker = _load_checker()
    cfg = checker.StandardsConfig(
        max_file_lines=450,
        max_function_lines=50,
        legacy_files={},
        legacy_functions={},
        legacy_router_db_imports=frozenset(),
    )

    body = "\n".join("    x += 1" for _ in range(55))
    oversized_src = f"def too_long() -> int:\n    x = 0\n{body}\n    return x\n"
    metric_violations = checker.check_file_metrics("app/services/new_slice.py", oversized_src, cfg)
    assert any("too_long()" in v for v in metric_violations)

    bad_connector_src = "from sqlalchemy.ext.asyncio import AsyncSession\n"
    boundary_violations = checker.check_boundaries("app/connectors/bad.py", bad_connector_src, cfg)
    assert any("connectors layer" in v for v in boundary_violations)

    bad_router_src = "from app.models.h1_org import HrCompanies\n"
    router_violations = checker.check_boundaries("app/api/v1/new_router.py", bad_router_src, cfg)
    assert any("thin router" in v for v in router_violations)
