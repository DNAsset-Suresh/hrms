"""Map the 10 BTPnDNG HRMS spec microservices to FastAPI routers & deployment profiles."""

from __future__ import annotations

from dataclasses import dataclass

from fastapi import APIRouter

from app.api.v1.ai_assistant import router as ai_assistant_router
from app.api.v1.attendance import router as attendance_router
from app.api.v1.auth import router as auth_router
from app.api.v1.board import router as board_router
from app.api.v1.districts import router as districts_router
from app.api.v1.employees import router as employees_router
from app.api.v1.files import router as files_router
from app.api.v1.governance import router as governance_router
from app.api.v1.health import db_less_router as health_db_less_router
from app.api.v1.health import router as health_router
from app.api.v1.leave import router as leave_router
from app.api.v1.lifecycle import router as lifecycle_router
from app.api.v1.me import router as me_router
from app.api.v1.notifications import router as notifications_router
from app.api.v1.onboarding import router as onboarding_router
from app.api.v1.org import router as org_router
from app.api.v1.org_departments import router as org_departments_router
from app.api.v1.org_designations import router as org_designations_router
from app.api.v1.org_workforce import router as org_workforce_router
from app.api.v1.payroll import router as payroll_router
from app.api.v1.performance import router as performance_router
from app.api.v1.reports import router as reports_router
from app.api.v1.talent import router as talent_router
from app.core.config import ServiceName


@dataclass(frozen=True)
class ServiceDescriptor:
    """Table ownership and router binding for one HRMS spec microservice."""

    name: str
    owned_modules: tuple[str, ...]
    routers: tuple[APIRouter, ...]
    mounts_mcp: bool = False
    requires_direct_db: bool = True


TEN_HRMS_SERVICES: dict[str, ServiceDescriptor] = {
    "organisation": ServiceDescriptor(
        name="organisation",
        owned_modules=("H1", "H12:districts_franchises"),
        routers=(org_router, org_workforce_router, org_departments_router, org_designations_router, board_router, districts_router),
    ),
    "employee": ServiceDescriptor(
        name="employee",
        owned_modules=("H2", "H12:worker_locations"),
        routers=(employees_router, me_router),
    ),
    "talent": ServiceDescriptor(
        name="talent",
        owned_modules=("H3",),
        routers=(talent_router, onboarding_router),
    ),
    "lifecycle": ServiceDescriptor(
        name="lifecycle",
        owned_modules=("H4",),
        routers=(lifecycle_router,),
    ),
    "time": ServiceDescriptor(
        name="time",
        owned_modules=("H5", "H6"),
        routers=(attendance_router, leave_router),
    ),
    "payroll": ServiceDescriptor(
        name="payroll",
        owned_modules=("H7",),
        routers=(payroll_router,),
    ),
    "performance": ServiceDescriptor(
        name="performance",
        owned_modules=("H9",),
        routers=(performance_router,),
    ),
    "access_governance": ServiceDescriptor(
        name="access_governance",
        owned_modules=("H10:pdp", "H12:personas"),
        routers=(governance_router,),
    ),
    "reporting": ServiceDescriptor(
        name="reporting",
        owned_modules=("H11",),
        routers=(reports_router,),
    ),
    "ai_assistant": ServiceDescriptor(
        name="ai_assistant",
        owned_modules=("H10:ai",),
        routers=(ai_assistant_router,),
        mounts_mcp=True,
        requires_direct_db=False,
    ),
}

_CORE_SERVICE_NAMES: tuple[str, ...] = tuple(
    name for name in TEN_HRMS_SERVICES if name != "ai_assistant"
)


def resolve_service_names(profile: ServiceName) -> tuple[str, ...]:
    """Expand a SERVICE_NAME profile ('all', 'api', 'worker', or single service) into concrete services."""
    if profile == "all":
        return tuple(TEN_HRMS_SERVICES.keys())
    if profile == "api":
        return _CORE_SERVICE_NAMES
    if profile == "worker":
        return ()
    if profile not in TEN_HRMS_SERVICES:
        raise ValueError(f"Unknown HRMS microservice profile: {profile}")
    return (profile,)


def build_v1_router_for_service(profile: ServiceName) -> APIRouter:
    """Build an APIRouter mounting only the routers belonging to the selected SERVICE_NAME."""
    router = APIRouter(prefix="/api/v1")
    active = resolve_service_names(profile)
    uses_db = profile != "ai_assistant" and profile != "worker"
    router.include_router(health_router if uses_db else health_db_less_router)
    if uses_db:
        router.include_router(auth_router)
        router.include_router(files_router)
        router.include_router(notifications_router)

    seen_ids: set[int] = set()
    for svc_name in active:
        for sub_router in TEN_HRMS_SERVICES[svc_name].routers:
            if id(sub_router) not in seen_ids:
                seen_ids.add(id(sub_router))
                router.include_router(sub_router)
    return router


def should_mount_mcp(profile: ServiceName) -> bool:
    """Return True when the active SERVICE_NAME includes the MCP/AI Assistant service."""
    return "ai_assistant" in resolve_service_names(profile)
