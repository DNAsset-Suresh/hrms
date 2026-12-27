"""Application configuration loaded from environment variables."""

from functools import lru_cache
from typing import Literal

from pydantic_settings import BaseSettings, SettingsConfigDict

ServiceName = Literal[
    "all",
    "api",
    "organisation",
    "employee",
    "talent",
    "lifecycle",
    "time",
    "payroll",
    "performance",
    "access_governance",
    "ai_assistant",
    "reporting",
    "worker",
]

IntegrationMode = Literal["mock", "live"]


class Settings(BaseSettings):
    """Central settings for BTP HRMS FastAPI, microservices, and MCP server."""

    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    app_env: str = "development"
    port: int = 8000
    service_name: ServiceName = "all"
    integration_mode: IntegrationMode = "mock"

    database_url: str = "postgresql+asyncpg://hrms_app:hrms_local_dev_password@localhost:5432/hrms"
    database_sync_url: str = "postgresql+psycopg://hrms_app:hrms_local_dev_password@localhost:5432/hrms"
    hrms_field_encryption_key: str = ""

    entra_tenant_id: str = ""
    entra_client_id: str = ""
    entra_audience: str = ""
    entra_issuer: str = ""
    entra_jwks_url: str = ""
    jwks_cache_ttl_seconds: int = 300
    jwks_refresh_cooldown_seconds: float = 5.0
    require_oidc_in_prod: bool = False
    max_request_body_bytes: int = 1_048_576

    shared_core_base_url: str = ""
    crms_base_url: str = ""
    fms_base_url: str = ""
    sales_notify_base_url: str = ""
    hrms_api_base_url: str = "http://localhost:8000"
    connector_timeout_seconds: float = 5.0

    service_bus_connection_string: str = ""
    azure_openai_endpoint: str = ""
    azure_openai_deployment: str = ""
    azure_openai_api_key: str = ""
    azure_ai_search_endpoint: str = ""
    azure_ai_search_index: str = "hrms-directory-policies"
    local_upload_dir: str = ""
    azure_storage_connection_string: str = ""
    azure_storage_account_url: str = ""
    azure_storage_container: str = "hrms-documents"


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Return cached application settings."""
    return Settings()
