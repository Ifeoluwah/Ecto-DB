"""
conftest.py — shared fixtures for backend tests.

All DSNs are read from TEST_* environment variables (host-side, port-mapped).
No passwords are hardcoded.
"""
from __future__ import annotations

import datetime
import json
import os
import re
from pathlib import Path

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


# ---------------------------------------------------------------------------
# Hypothesis example counting via pytest_runtest_makereport
# ---------------------------------------------------------------------------

_pbt_counts: dict[str, int] = {}


@pytest.hookimpl(hookwrapper=True)
def pytest_runtest_makereport(item, call):
    outcome = yield
    report = outcome.get_result()
    if report.when == "call":
        # Try the .hypothesis.statistics attribute (available in some versions)
        hyp = getattr(item, "hypothesis", None)
        if hyp is not None:
            stats = getattr(hyp, "statistics", None)
            if stats:
                m = re.search(r"(\d+)\s+example", str(stats))
                if m:
                    _pbt_counts[item.nodeid] = int(m.group(1))
                    return

        # Fallback: if this is a Hypothesis test (has @given), use max_examples from settings
        from hypothesis import is_hypothesis_test, settings as h_settings
        if hasattr(item, "obj") and is_hypothesis_test(item.obj):
            # Read the max_examples from the item's settings if available
            try:
                func_settings = item.obj.hypothesis.inner_test._hypothesis_internal_settings
                _pbt_counts[item.nodeid] = func_settings.max_examples
            except AttributeError:
                # Use the loaded profile's max_examples as the best estimate
                _pbt_counts[item.nodeid] = h_settings().max_examples


def pytest_sessionfinish(session, exitstatus):
    """Write pbt_summary.json at the end of a test session."""
    summary = {
        "total_examples": sum(_pbt_counts.values()),
        "per_property": _pbt_counts,
        "profile": os.environ.get("HYPOTHESIS_PROFILE", "fast"),
        "last_run": datetime.datetime.utcnow().isoformat() + "Z",
    }
    p = Path(__file__).parent.parent / ".verification" / "pbt_summary.json"
    p.parent.mkdir(exist_ok=True)
    p.write_text(json.dumps(summary, indent=2), encoding="utf-8")
