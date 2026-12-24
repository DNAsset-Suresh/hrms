"""FastAPI v1 router registry."""

from fastapi import APIRouter

from app.api.v1.governance import router as governance_router
from app.api.v1.health import router as health_router

api_v1_router = APIRouter(prefix="/api/v1")
api_v1_router.include_router(health_router)
api_v1_router.include_router(governance_router)
