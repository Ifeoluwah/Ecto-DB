from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    ingestor_database_url: str
    readonly_database_url: str

    llm_base_url: str = "http://host.docker.internal:11434/v1"
    llm_model: str = "llama3"
    # Optional bearer token for OpenAI-compatible endpoints that need one.
    # Leave empty for local models (e.g. Ollama).
    llm_api_key: str = ""

    postgraphile_url: str = "http://postgraphile:5000/graphql"


settings = Settings()
