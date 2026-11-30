from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    ingestor_database_url: str
    readonly_database_url: str

    llm_base_url: str = "http://host.docker.internal:11434/v1"
    llm_model: str = "llama3"

    postgraphile_url: str = "http://postgraphile:5000/graphql"


settings = Settings()
