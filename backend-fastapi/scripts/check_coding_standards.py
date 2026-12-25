"""AST coding-standards, architecture-boundary, and NIST control guardrail checker."""

from __future__ import annotations

import ast
import json
from dataclasses import dataclass
from pathlib import Path

REQUIRED_NIST_FILES: dict[str, tuple[str, ...]] = {
    "app/core/auth.py": ("ia-2", "ia-5"),
    "app/core/crypto.py": ("sc-13",),
    "app/core/errors.py": ("si-11",),
    "app/pdp/engine.py": ("ac-3", "ac-6", "au-2"),
    "app/mcp/guardrails.py": ("ac-3", "si-10", "au-2"),
}


@dataclass(frozen=True)
class StandardsConfig:
    """Ratchet limits loaded from standards_allowlist.json."""

    max_file_lines: int
    max_function_lines: int
    legacy_files: dict[str, int]
    legacy_functions: dict[str, int]
    legacy_router_db_imports: frozenset[str]


def load_allowlist(path: Path) -> StandardsConfig:
    """Load baseline allowlist configuration from JSON with explicit contextual errors."""
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        return StandardsConfig(
            max_file_lines=int(raw["max_python_file_lines"]),
            max_function_lines=int(raw["max_python_function_lines"]),
            legacy_files={k: int(v) for k, v in raw["legacy_python_files"].items()},
            legacy_functions={k: int(v) for k, v in raw["legacy_python_functions"].items()},
            legacy_router_db_imports=frozenset(raw["legacy_router_db_imports"]),
        )
    except (OSError, json.JSONDecodeError, KeyError, TypeError, ValueError) as exc:
        raise RuntimeError(f"Invalid standards allowlist at {path}: {exc}") from exc


def _imported_modules(tree: ast.AST) -> list[str]:
    mods: list[str] = []
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom) and node.module:
            mods.append(node.module)
        elif isinstance(node, ast.Import):
            mods.extend(alias.name for alias in node.names)
    return mods


def check_file_metrics(rel: str, src: str, cfg: StandardsConfig) -> list[str]:
    """Validate file line length and AST function length caps."""
    violations: list[str] = []
    line_count = len(src.splitlines())
    allowed_file = cfg.legacy_files.get(rel, cfg.max_file_lines)
    if line_count > allowed_file:
        violations.append(f"{rel}: {line_count} lines exceeds cap ({allowed_file}).")

    tree = ast.parse(src, filename=rel)
    for node in ast.walk(tree):
        if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) or not node.end_lineno:
            continue
        fn_len = node.end_lineno - node.lineno + 1
        fn_key = f"{rel}:{node.name}"
        allowed_fn = cfg.legacy_functions.get(fn_key, cfg.max_function_lines)
        if fn_len > allowed_fn:
            violations.append(f"{fn_key}() at L{node.lineno}: {fn_len} lines exceeds cap ({allowed_fn}).")
    return violations


def _is_db_module(mod: str) -> bool:
    return mod.startswith(("app.models", "sqlalchemy.")) or mod == "sqlalchemy"


def _is_router_query_import(mod: str) -> bool:
    return mod.startswith("app.models") or mod == "sqlalchemy"


def check_boundaries(rel: str, src: str, cfg: StandardsConfig) -> list[str]:
    """Enforce Ports & Adapters isolation and router layer purity."""
    violations: list[str] = []
    mods = _imported_modules(ast.parse(src, filename=rel))

    if rel.startswith("app/connectors/") and any(_is_db_module(m) for m in mods):
        violations.append(f"{rel}: connectors layer must never import SQLAlchemy or ORM models.")

    if (
        rel.startswith("app/api/v1/")
        and rel not in cfg.legacy_router_db_imports
        and any(_is_router_query_import(m) for m in mods)
    ):
        violations.append(f"{rel}: thin router cannot import SQLAlchemy or ORM models directly.")
    return violations


def check_nist_tags(backend_root: Path) -> list[str]:
    """Verify NIST 800-53r5 control tags are present on mandatory security modules."""
    violations: list[str] = []
    for rel, controls in REQUIRED_NIST_FILES.items():
        path = backend_root / rel
        if not path.exists():
            violations.append(f"{rel}: missing required security module.")
            continue
        text = path.read_text(encoding="utf-8")
        for ctrl in controls:
            if f"@nist {ctrl}" not in text:
                violations.append(f"{rel}: missing '# @nist {ctrl}' control tag.")
    return violations


def run_all_checks(backend_root: Path, allowlist_path: Path) -> list[str]:
    """Execute all Python coding-standard, boundary, and NIST checks across app/ and scripts/."""
    cfg = load_allowlist(allowlist_path)
    violations: list[str] = check_nist_tags(backend_root)
    scan_dirs = [backend_root / "app", backend_root / "scripts"]
    for scan_dir in scan_dirs:
        if not scan_dir.exists():
            continue
        for py_file in sorted(scan_dir.rglob("*.py")):
            rel = py_file.relative_to(backend_root).as_posix()
            src = py_file.read_text(encoding="utf-8")
            violations.extend(check_file_metrics(rel, src, cfg))
            if rel.startswith("app/"):
                violations.extend(check_boundaries(rel, src, cfg))
    return violations


def main() -> int:
    """CLI entrypoint returning 0 on pass or 1 when violations/config errors occur."""
    backend_root = Path(__file__).resolve().parent.parent
    allowlist_path = Path(__file__).resolve().parent / "standards_allowlist.json"
    try:
        violations = run_all_checks(backend_root, allowlist_path)
    except (RuntimeError, SyntaxError, OSError) as exc:
        print(f"FAIL: {exc}")
        return 1
    if violations:
        for item in violations:
            print(f"FAIL: {item}")
        return 1
    print("Coding standards guardrail check passed (0 violations).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
