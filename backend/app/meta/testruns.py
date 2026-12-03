"""Resurrections made by the backend test suite, recognised by source filename.

The prefixes are the fixture filenames the test suite resurrects with (see
backend/tests/test_test_runs.py, which fails if a new one is not covered).
They are hidden behind "Show test runs" in the History sidebar, never deleted.
"""
from __future__ import annotations

TEST_RUN_PREFIXES = (
    "pbt_", "rollback", "checksum_test", "tool_fixture", "labels_fixture", "seance_",
    "evidence_", "probe_", "idem", "checks", "dialect", "people", "unique_demo",
)


def is_test_run(source_filename: str) -> bool:
    return source_filename.lower().startswith(TEST_RUN_PREFIXES)
