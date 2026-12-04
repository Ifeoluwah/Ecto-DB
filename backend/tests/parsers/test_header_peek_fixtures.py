"""
Spec 11 Task A: the browser header peek (frontend/src/lib/peek.ts) is tested
against frontend/src/test-fixtures/header_peek_fixtures.json, an identical copy
of header_peek_fixtures.json here (both written by
backend/scripts/make_header_peek_fixtures.py). This test keeps them honest: the
bytes are the real sample files' headers, the expected facts are what the
server's own parser reports today, and the two copies are byte-identical.
"""
from __future__ import annotations

import base64
import json
import os
from pathlib import Path

import pytest

from app.config import settings
from app.graveyard.router import header_date
from app.parsers.dbf import LANGUAGE_DRIVER_MAP, parse_dbf

BACKEND_COPY = Path(__file__).parent / "header_peek_fixtures.json"
FIXTURES = json.loads(BACKEND_COPY.read_text())


def test_the_frontend_copy_is_identical():
    """The frontend has its own copy (its build context never sees backend/); the two must not drift."""
    env = os.environ.get("LAZARUS_REPO_ROOT")
    root = Path(env) if env else Path(__file__).resolve().parents[3]
    frontend = root / "frontend" / "src" / "test-fixtures" / "header_peek_fixtures.json"
    if not frontend.is_file():
        pytest.skip("repo root not mounted (set LAZARUS_REPO_ROOT)")
    assert frontend.read_bytes() == BACKEND_COPY.read_bytes(), (
        "run backend/scripts/make_header_peek_fixtures.py to regenerate both copies"
    )


def test_covers_the_three_samples():
    assert [f["file"] for f in FIXTURES] == [
        "tl_2019_us_county.dbf",
        "ne_10m_admin_0_countries.dbf",
        "graveyard/Scheduled_Monuments.dbf",
    ]


@pytest.mark.parametrize("fixture", FIXTURES, ids=lambda f: f["file"])
def test_fixture_matches_the_server_header_facts(fixture):
    path = settings.sample_data_dir / fixture["file"]
    if not path.is_file():
        pytest.skip(f"{path} not mounted")
    data = path.read_bytes()
    parsed = parse_dbf(data)
    hl = parsed.header["header_length"]
    assert fixture["size"] == len(data)
    assert base64.b64decode(fixture["header_b64"]) == data[:hl]
    b = parsed.header["language_driver_byte"]
    assert fixture["expected"] == {
        "rows": parsed.header["record_count"],
        "columns": len(parsed.fields),
        "version": parsed.header["version"],
        "last_updated": header_date(parsed),
        "language_driver_byte": b,
        "declared": LANGUAGE_DRIVER_MAP.get(b),
    }
