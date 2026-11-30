"""
conftest.py — shared fixtures for backend tests.

All DSNs are read from TEST_* environment variables (host-side, port-mapped).
No passwords are hardcoded.
"""
from __future__ import annotations

import os

import pytest
import pytest_asyncio
from hypothesis import HealthCheck, settings as h_settings

# ---------------------------------------------------------------------------
# Hypothesis profiles
# ---------------------------------------------------------------------------
h_settings.register_profile("fast", max_examples=50,
                             suppress_health_check=[HealthCheck.too_slow])
h_settings.register_profile("full", max_examples=500,
                             suppress_health_check=[HealthCheck.too_slow])
h_settings.load_profile(os.getenv("HYPOTHESIS_PROFILE", "fast"))


# ---------------------------------------------------------------------------
# DSN fixtures  (read from env; never hardcoded)
# ---------------------------------------------------------------------------

def _require_env(name: str) -> str:
    val = os.environ.get(name)
    if not val:
        pytest.skip(f"Environment variable {name} is not set")
    return val


@pytest.fixture
def ingestor_dsn() -> str:
    return _require_env("TEST_INGESTOR_DATABASE_URL")


@pytest.fixture
def readonly_dsn() -> str:
    return _require_env("TEST_READONLY_DATABASE_URL")


@pytest.fixture
def superuser_dsn() -> str:
    return _require_env("TEST_SUPERUSER_DATABASE_URL")


@pytest.fixture
def postgraphile_url() -> str:
    return _require_env("TEST_POSTGRAPHILE_URL")


@pytest.fixture
def api_url() -> str:
    return os.environ.get("TEST_API_URL", "http://localhost:8000")
