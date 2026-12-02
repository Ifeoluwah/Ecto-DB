from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    ingestor_database_url: str
    readonly_database_url: str

    # Answer-engine chain (roadmap claim 4): Kiro first, then this
    # OpenAI-compatible fallback model (Groq in the demo). Any compatible
    # endpoint works, including a local model with an empty key.
    llm_base_url: str = "https://api.groq.com/openai/v1"
    llm_model: str = "openai/gpt-oss-120b"
    llm_api_key: str = ""  # set in .env only; never committed
    # Headless Kiro CLI engine (Tier 3). Off until the organisers confirm the use.
    kiro_engine_enabled: bool = False

    postgraphile_url: str = "http://postgraphile:5000/graphql"
    # Directory resurrect_and_verify may read from. Resolves to /sample-data in the
    # backend container and to <repo>/sample-data on the host.
    sample_data_dir: Path = Path(__file__).resolve().parents[2] / "sample-data"


settings = Settings()
