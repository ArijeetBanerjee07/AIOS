"""Application configuration loaded from environment variables."""

from functools import lru_cache
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Runtime settings for the AIOS backend."""

    app_name: str = "AIOS Backend"
    app_env: str = "development"
    api_v1_prefix: str = "/api/v1"
    cors_origins: str = "http://localhost:3000,http://127.0.0.1:3000"

    # Neon PostgreSQL Database
    database_url: str = "sqlite:///./aios_local.db"

    # LLM Providers (Groq, Gemini, OpenAI)
    groq_api_key: str = ""
    gemini_api_key: str = ""
    openai_api_key: str = ""
    llm_provider: str = "groq"
    llm_model: str = "openai/gpt-oss-120b"
    embedding_model: str = "text-embedding-004"

    pinecone_api_key: str = ""
    pinecone_index_name: str = "aios-rag"
    pinecone_namespace: str = "default"
    pinecone_cloud: str = "aws"
    pinecone_region: str = "us-east-1"

    # Optional Cloud Provider Pricing API Keys (AWS & Azure work without keys!)
    gcp_billing_api_key: str = ""
    do_api_token: str = ""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    @property
    def cors_origin_list(self) -> list[str]:
        return [origin.strip() for origin in self.cors_origins.split(",") if origin.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()
