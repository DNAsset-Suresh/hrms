"""FastAPI v1 router registry."""

from fastapi import APIRouter

from app.api.v1.ai_assistant import router as ai_assistant_router
from app.api.v1.attendance import router as attendance_router
from app.api.v1.auth import router as auth_router
from app.api.v1.board import router as board_router
from app.api.v1.districts import router as districts_router
from app.api.v1.employees import router as employees_router
from app.api.v1.files import router as files_router
from app.api.v1.governance import router as governance_router
from app.api.v1.health import router as health_router
from app.api.v1.leave import router as leave_router
from app.api.v1.lifecycle import router as lifecycle_router
from app.api.v1.me import router as me_router
from app.api.v1.notifications import router as notifications_router
from app.api.v1.onboarding import router as onboarding_router
from app.api.v1.org import router as org_router
from app.api.v1.payroll import router as payroll_router
from app.api.v1.performance import router as performance_router
from app.api.v1.reports import router as reports_router
from app.api.v1.talent import router as talent_router

api_v1_router = APIRouter(prefix="/api/v1")
api_v1_router.include_router(health_router)
api_v1_router.include_router(auth_router)
api_v1_router.include_router(files_router)
api_v1_router.include_router(governance_router)
api_v1_router.include_router(org_router)
api_v1_router.include_router(board_router)
api_v1_router.include_router(employees_router)
api_v1_router.include_router(me_router)
api_v1_router.include_router(notifications_router)
api_v1_router.include_router(attendance_router)
api_v1_router.include_router(leave_router)
api_v1_router.include_router(talent_router)
api_v1_router.include_router(onboarding_router)
api_v1_router.include_router(lifecycle_router)
api_v1_router.include_router(payroll_router)
api_v1_router.include_router(performance_router)
api_v1_router.include_router(districts_router)
api_v1_router.include_router(reports_router)
api_v1_router.include_router(ai_assistant_router)
