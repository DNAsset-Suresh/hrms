"""Application configuration loaded from environment variables."""

from functools import lru_cache
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Central settings for BTP HRMS FastAPI & MCP services."""

    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    app_env: str = "development"
    port: int = 8000
    database_url: str = "postgresql+asyncpg://hrms_app:hrms_local_dev_password@localhost:5432/hrms"
    database_sync_url: str = "postgresql+psycopg://hrms_app:hrms_local_dev_password@localhost:5432/hrms"
    hrms_field_encryption_key: str = ""
    entra_tenant_id: str = ""
    entra_client_id: str = ""
    entra_audience: str = ""
    shared_core_base_url: str = ""
    service_bus_connection_string: str = ""
    azure_openai_endpoint: str = ""
    azure_openai_deployment: str = ""


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Return cached application settings."""
    return Settings()
