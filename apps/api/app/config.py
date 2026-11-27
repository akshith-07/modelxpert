from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

REPO_ROOT = Path(__file__).resolve().parents[3]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=(str(REPO_ROOT / ".env"), ".env"), extra="ignore"
    )

    database_url: str = "postgresql+psycopg://modelxpert:modelxpert@localhost:5544/modelxpert"
    redis_url: str = "redis://localhost:6390/0"
    secret_key: str = "dev-secret-change-me"
    encryption_key: str = ""
    storage_dir: str = str(REPO_ROOT / "storage")
    web_origin: str = "http://localhost:3100"
    access_token_ttl_hours: int = 72

    # Flagsmith (self-hosted by default, Cloud compatible)
    flagsmith_api_url: str = "http://localhost:8810/api/v1/"
    flagsmith_events_api_url: str = "http://localhost:8810/api/"
    flagsmith_dashboard_url: str = "http://localhost:8810"
    flagsmith_organisation_id: int | None = None
    flagsmith_project_id: int | None = None
    flagsmith_environment_api_key: str = ""
    flagsmith_server_key: str = ""
    flagsmith_management_api_key: str = ""

    # Optional default provider keys (used when seeding providers)
    groq_api_key: str = ""
    xai_api_key: str = ""
    gemini_api_key: str = ""
    openai_api_key: str = ""
    ollama_base_url: str = "http://localhost:11434"

    @property
    def storage_path(self) -> Path:
        p = Path(self.storage_dir)
        if not p.is_absolute():
            p = REPO_ROOT / p
        p.mkdir(parents=True, exist_ok=True)
        return p


@lru_cache
def get_settings() -> Settings:
    return Settings()
