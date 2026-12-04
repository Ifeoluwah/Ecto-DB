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
    # The standalone offline verifier (tools/verify.py), served for download. /tools in the
    # backend container (a read-only mount); <repo>/tools on the host.
    tools_dir: Path = Path(__file__).resolve().parents[2] / "tools"
    # POST /api/demo/resurrect: requests allowed per client IP per window.
    demo_rate_limit: int = 10
    demo_rate_window_s: float = 60.0
    # Séance ask / SQL / preset runs: requests allowed per client IP per window.
    seance_rate_limit: int = 20
    seance_rate_window_s: float = 60.0
    # Use the first X-Forwarded-For address as the client IP. Only enable behind
    # a reverse proxy that sets it; otherwise clients could choose their own key.
    trust_forwarded_for: bool = False
    # Resurrect the sample files once on a fresh deployment (app/seed.py). On in
    # docker-compose.prod.yml; off by default so dev and tests never seed.
    seed_samples: bool = False
    # POST /api/projects and POST /api/projects/{id}/files: requests per client IP per window.
    project_rate_limit: int = 10
    project_rate_window_s: float = 60.0


    # Spec 11 ingest flags, read at startup. On in dev; docker-compose.prod.yml and
    # .env.prod.example turn on only the .cpg sidecar. A disabled input is refused
    # by the API and hidden in the UI (GET /api/ingest/features).
    ingest_cpg: bool = True
    ingest_zip: bool = True
    ingest_url: bool = True
    ingest_memo_dbt: bool = True
    # Spec 11 Task F: hosts a pasted link may point at, exact matches only (comma-separated in env).
    ingest_url_allowed_hosts: str = "www2.census.gov,naciscdn.org,raw.githubusercontent.com,historicengland.org.uk"


settings = Settings()
