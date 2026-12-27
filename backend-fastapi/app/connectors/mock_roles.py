"""Stand-in for the shared role catalogue in mock mode (ADR-0027)."""

from __future__ import annotations

from uuid import NAMESPACE_URL, UUID, uuid5

from app.connectors.protocols import SharedRoleRecord
from app.pdp.catalogue import ROLE_POLICIES


def mock_role_id(role_code: str) -> UUID:
    """Return the same ID for a role name in every run and environment."""
    return uuid5(NAMESPACE_URL, f"btp:shared-role:{role_code}")


def mock_roles() -> list[SharedRoleRecord]:
    """List one shared role for every role HRMS has a policy for."""
    return [SharedRoleRecord(role_id=mock_role_id(c), role_code=c) for c in sorted(ROLE_POLICIES)]
