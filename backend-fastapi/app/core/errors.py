"""Structured application exceptions and FastAPI error handlers."""

from __future__ import annotations

# @nist si-11 "Error handling without exposing internal stack traces or secrets"
from fastapi import FastAPI, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from sqlalchemy.exc import IntegrityError, OperationalError

from app.core.logging import get_correlation_id, get_logger

logger = get_logger(__name__)


class AppError(Exception):
    """Base domain/HTTP error that never leaks internal stack traces."""

    def __init__(
        self,
        message: str,
        *,
        code: str = "APP_ERROR",
        status_code: int = status.HTTP_400_BAD_REQUEST,
    ) -> None:
        super().__init__(message)
        self.message = message
        self.code = code
        self.status_code = status_code


class UnauthorizedError(AppError):
    """Raised when caller authentication is missing or invalid."""

    def __init__(self, message: str = "Authentication required.") -> None:
        super().__init__(message, code="UNAUTHORIZED", status_code=status.HTTP_401_UNAUTHORIZED)


class ForbiddenError(AppError):
    """Raised when the central PDP or SoD denies the requested operation."""

    def __init__(self, message: str = "Access denied.", *, code: str = "FORBIDDEN") -> None:
        super().__init__(message, code=code, status_code=status.HTTP_403_FORBIDDEN)


class ValidationAppError(AppError):
    """Raised when domain validation fails."""

    def __init__(self, message: str, *, code: str = "VALIDATION_ERROR") -> None:
        super().__init__(message, code=code, status_code=status.HTTP_422_UNPROCESSABLE_CONTENT)


class NotFoundError(AppError):
    """Raised when a resource does not exist or is outside caller visibility."""

    def __init__(self, resource: str = "Resource") -> None:
        super().__init__(f"{resource} not found.", code="NOT_FOUND", status_code=status.HTTP_404_NOT_FOUND)


class ConflictError(AppError):
    """Raised on duplicate keys or conflicting state transitions."""

    def __init__(self, message: str, *, code: str = "CONFLICT") -> None:
        super().__init__(message, code=code, status_code=status.HTTP_409_CONFLICT)


def _error_payload(code: str, message: str) -> dict[str, dict[str, str]]:
    return {
        "error": {
            "code": code,
            "message": message,
            "correlation_id": get_correlation_id(),
        }
    }


def register_exception_handlers(app: FastAPI) -> None:
    """Attach safe, correlation-aware exception handlers to the FastAPI instance."""

    @app.exception_handler(AppError)
    async def handle_app_error(_req: Request, exc: AppError) -> JSONResponse:
        return JSONResponse(
            status_code=exc.status_code,
            content=_error_payload(exc.code, exc.message),
        )

    @app.exception_handler(RequestValidationError)
    async def handle_validation_error(_req: Request, exc: RequestValidationError) -> JSONResponse:
        first_msg = exc.errors()[0].get("msg", "Invalid input.") if exc.errors() else "Invalid input."
        return JSONResponse(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            content=_error_payload("REQUEST_VALIDATION_ERROR", first_msg),
        )

    _register_db_exception_handlers(app)

    @app.exception_handler(Exception)
    async def handle_unexpected_error(_req: Request, exc: Exception) -> JSONResponse:
        logger.exception("Unhandled exception: %s", type(exc).__name__)
        return JSONResponse(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            content=_error_payload("INTERNAL_ERROR", "An internal error occurred."),
        )


def _register_db_exception_handlers(app: FastAPI) -> None:
    """Map database faults to typed HTTP envelopes without leaking SQL or credentials."""

    @app.exception_handler(IntegrityError)
    async def handle_integrity_error(_req: Request, exc: IntegrityError) -> JSONResponse:
        logger.warning("Database integrity conflict: %s", type(exc).__name__)
        return JSONResponse(
            status_code=status.HTTP_409_CONFLICT,
            content=_error_payload("CONFLICT", "Operation conflicts with an existing record or constraint."),
        )

    @app.exception_handler(OperationalError)
    async def handle_operational_error(_req: Request, exc: OperationalError) -> JSONResponse:
        logger.error("Database service unavailable: %s", type(exc).__name__)
        return JSONResponse(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            content=_error_payload(
                "DATABASE_UNAVAILABLE",
                "Database service is temporarily unavailable.",
            ),
        )
