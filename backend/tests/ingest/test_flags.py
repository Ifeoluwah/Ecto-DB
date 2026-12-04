"""
Spec 11 P4: ingest flags. Dev defaults are on; the production compose file and
.env.prod.example turn on only INGEST_CPG. The repo-root files are read from
LAZARUS_REPO_ROOT (mount the repo there), or from the checkout around backend/.
"""
from __future__ import annotations

import os
import re
from pathlib import Path

import pytest

from app.config import Settings

FLAGS = ("INGEST_CPG", "INGEST_ZIP", "INGEST_URL", "INGEST_MEMO_DBT")
PROD = {"INGEST_CPG": "true", "INGEST_ZIP": "false", "INGEST_URL": "false", "INGEST_MEMO_DBT": "false"}


def repo_root() -> Path:
    env = os.environ.get("LAZARUS_REPO_ROOT")
    root = Path(env) if env else Path(__file__).resolve().parents[3]
    if not (root / "docker-compose.prod.yml").is_file():
        pytest.skip("repo root not mounted (set LAZARUS_REPO_ROOT)")
    return root


def test_dev_defaults_are_on_and_env_turns_them_off(monkeypatch):
    for f in FLAGS:
        monkeypatch.delenv(f, raising=False)
    s = Settings(_env_file=None, ingestor_database_url="x", readonly_database_url="y")
    assert (s.ingest_cpg, s.ingest_zip, s.ingest_url, s.ingest_memo_dbt) == (True, True, True, True)
    for f, v in PROD.items():
        monkeypatch.setenv(f, v)
    s = Settings(_env_file=None, ingestor_database_url="x", readonly_database_url="y")
    assert (s.ingest_cpg, s.ingest_zip, s.ingest_url, s.ingest_memo_dbt) == (True, False, False, False)


def test_production_turns_on_only_cpg():
    root = repo_root()
    compose = (root / "docker-compose.prod.yml").read_text(encoding="utf-8")
    for flag, value in PROD.items():
        assert re.search(rf"^\s+{flag}: \$\{{{flag}:-{value}\}}\s*$", compose, re.M), flag
    env = (root / ".env.prod.example").read_text(encoding="utf-8")
    for flag, value in PROD.items():
        assert re.search(rf"^{flag}={value}\s*$", env, re.M), flag
    dev = (root / ".env.example").read_text(encoding="utf-8")
    for flag in FLAGS:
        assert re.search(rf"^{flag}=true\s*$", dev, re.M), flag
