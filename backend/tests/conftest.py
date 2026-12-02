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


@pytest.hookimpl(hookwrapper=True, trylast=True)
def pytest_runtest_call(item):
    """
    Count the examples Hypothesis actually ran (valid test cases across the
    reuse and generate phases) for each @given test. Real counts, not the
    configured max_examples.

    trylast makes this the innermost wrapper. Hypothesis's own pytest plugin
    also installs a statistics collector around the test call, and the
    innermost one wins, so we must be inside it and forward reports outward.
    """
    from hypothesis import is_hypothesis_test
    from hypothesis.statistics import collector

    obj = getattr(item, "obj", None)
    if obj is None or not is_hypothesis_test(obj):
        yield
        return

    collected: list[dict] = []
    outer = collector.value

    def _record(stats: dict) -> None:
        collected.append(stats)
        if outer is not None:
            outer(stats)

    with collector.with_value(_record):
        yield

    valid = 0
    for stats in collected:
        for phase in ("reuse-phase", "generate-phase"):
            for case in stats.get(phase, {}).get("test-cases", []):
                if case.get("status") == "valid":
                    valid += 1
    if valid:
        _pbt_counts[item.nodeid] = _pbt_counts.get(item.nodeid, 0) + valid


def pytest_sessionfinish(session, exitstatus):
    """Write pbt_summary.json at the end of a session that ran Hypothesis tests."""
    if not _pbt_counts:
        return  # don't clobber the recorded summary with an empty one
    summary = {
        "total_examples": sum(_pbt_counts.values()),
        "per_property": _pbt_counts,
        "profile": os.environ.get("HYPOTHESIS_PROFILE", "fast"),
        "last_run": datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z"),
    }
    p = Path(__file__).parent.parent / ".verification" / "pbt_summary.json"
    p.parent.mkdir(exist_ok=True)
    p.write_text(json.dumps(summary, indent=2), encoding="utf-8")
