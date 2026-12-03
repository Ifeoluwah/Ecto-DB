"""
tools/verify.py, the standalone offline verifier: run as a subprocess with only
the standard library (python -I -S, an empty environment), never importing app code.
"""
from __future__ import annotations

import ast
import re
import subprocess
import sys
from pathlib import Path

import httpx
import pytest

from app.config import settings
from tests.helpers.dbf_writer import make_dbf
from tests.tools.conftest import SAMPLE_DATA, pools  # noqa: F401
from tests.verifier.test_export_sql import resurrected, roomy_limiter  # noqa: F401

VERIFY = Path(settings.tools_dir) / "verify.py"
pytestmark = pytest.mark.skipif(not VERIFY.is_file(), reason=f"{VERIFY} is not mounted")


def client() -> httpx.AsyncClient:
    from app.main import app
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test", timeout=300)


def run_verify(dbf: Path, sql: Path) -> subprocess.CompletedProcess:
    # -I: isolated (no PYTHON* variables, no user site); -S: no site module, so no site-packages.
    return subprocess.run([sys.executable, "-I", "-S", str(VERIFY), str(dbf), str(sql)],
                          env={}, capture_output=True, text=True, encoding="utf-8", timeout=600, cwd=VERIFY.parent)


async def export_of(body: dict, tmp_path: Path, name: str) -> Path:
    async with client() as c:
        r = await c.get(f"/api/resurrections/{body['resurrection_id']}/export.sql")
    assert r.status_code == 200, r.text
    path = tmp_path / name
    path.write_bytes(r.content)
    return path


@pytest.mark.parametrize("sample", ["tl_2019_us_county.dbf", "ne_10m_admin_0_countries.dbf", "graveyard/Scheduled_Monuments.dbf"])
async def test_passes_on_real_exports(pools, resurrected, tmp_path, sample) -> None:  # noqa: F811
    _, rp = pools
    dbf = SAMPLE_DATA / sample
    body = await resurrected(dbf.read_bytes(), f"pbt_offline_{Path(sample).name}")
    sql = await export_of(body, tmp_path, "export.sql")
    done = run_verify(dbf, sql)
    assert done.returncode == 0, done.stdout + done.stderr
    out = done.stdout
    assert "RESULT: PASS" in out and "[FAIL]" not in out
    assert "source SHA-256 matches the export header" in out
    assert f"every value matches: {body['row_count'] * (len(body['fields']) + 2):,} cells" in out
    async with rp.acquire() as conn:
        checksum = await conn.fetchval(
            "SELECT normalised_table_checksum FROM lazarus_audit.resurrection_certificates "
            "WHERE target_table = $1 ORDER BY seq DESC LIMIT 1", body["table_name"])
    assert f"from .dbf {checksum}, from export {checksum}, export header {checksum}" in out


async def test_fails_naming_the_exact_cell_on_a_tampered_export(pools, resurrected, tmp_path) -> None:  # noqa: F811
    dbf = SAMPLE_DATA / "tl_2019_us_county.dbf"
    body = await resurrected(dbf.read_bytes(), "pbt_offline_tamper.dbf")
    sql = (await export_of(body, tmp_path, "export.sql")).read_text(encoding="utf-8")
    m = re.search(r"^COPY .* FROM stdin;\n", sql, flags=re.M)
    lines = sql[m.end():].split("\n")
    first = lines[0].split("\t")
    column = body["fields"][1]["column_name"]
    original = first[1]
    first[1] = "TAMPERED"
    lines[0] = "\t".join(first)
    tampered = tmp_path / "tampered.sql"
    tampered.write_text(sql[: m.end()] + "\n".join(lines), encoding="utf-8", newline="\n")
    done = run_verify(dbf, tampered)
    assert done.returncode == 1, done.stdout
    assert "RESULT: FAIL" in done.stdout
    assert f"first difference: row 1, column {column}: expected {original!r}, actual 'TAMPERED'" in done.stdout
    assert re.search(r"\[FAIL\] table checksum", done.stdout)
    assert "source SHA-256 matches the export header" in done.stdout  # the .dbf is the right one


async def test_fails_on_a_different_dbf(pools, resurrected, tmp_path) -> None:  # noqa: F811
    census = SAMPLE_DATA / "tl_2019_us_county.dbf"
    body = await resurrected(census.read_bytes(), "pbt_offline_other.dbf")
    sql = await export_of(body, tmp_path, "export.sql")
    done = run_verify(SAMPLE_DATA / "ne_10m_admin_0_countries.dbf", sql)
    assert done.returncode == 1
    assert "[FAIL] source SHA-256 differs" in done.stdout and "RESULT: FAIL" in done.stdout


async def test_special_values_fallback_columns_and_deleted_rows(pools, resurrected, tmp_path) -> None:  # noqa: F811
    values = ["O'Neil \"q\"", "tab\there", "back\\slash \\N", "Mayagüez £", "line\nbreak", "\\.", ""]
    data = make_dbf(
        fields=[{"name": "NAME", "type": "C", "length": 30},
                {"name": "AMOUNT", "type": "N", "length": 8, "decimal_count": 2},
                {"name": "BORN", "type": "D", "length": 8},
                {"name": "OK", "type": "L", "length": 1},
                {"name": "CODE", "type": "N", "length": 4}],  # one bad value: the whole column stays text
        records=[{"NAME": v, "AMOUNT": "   12.50" if i % 2 else "        ", "BORN": "19470102" if i % 3 else "        ",
                  "OK": "TF?"[i % 3], "CODE": "  x2" if i == 3 else f"{i:4d}"} for i, v in enumerate(values)],
        encoding="utf-8", lang_driver_byte=0x00, deleted_flags=[False, True] + [False] * (len(values) - 2),
    )
    dbf = tmp_path / "pbt_offline_special.dbf"
    dbf.write_bytes(data)
    body = await resurrected(data, "pbt_offline_special.dbf")
    assert any(f["fallback"] for f in body["fields"])
    done = run_verify(dbf, await export_of(body, tmp_path, "export.sql"))
    assert done.returncode == 0, done.stdout + done.stderr
    assert "RESULT: PASS" in done.stdout


def test_refuses_memo_fields(tmp_path) -> None:
    dbf = tmp_path / "pbt_memo.dbf"
    dbf.write_bytes(make_dbf(fields=[{"name": "NOTES", "type": "M", "length": 10}], records=[{"NOTES": "0000000001"}]))
    sql = tmp_path / "export.sql"
    sha = __import__("hashlib").sha256(dbf.read_bytes()).hexdigest()
    sql.write_text(f"-- Source SHA-256: {sha}\n-- Encoding:      cp1252 (Header-Extracted)\n-- Records:       1 (header 1, table 1)\n"
                   f"-- Table checksum (canonical, SHA-256 over normalised records): {'0' * 64}\n", encoding="utf-8")
    done = run_verify(dbf, sql)
    assert done.returncode == 1
    assert "memo fields are not supported: NOTES (M)" in done.stdout


def test_usage_and_missing_files(tmp_path) -> None:
    usage = subprocess.run([sys.executable, "-I", "-S", str(VERIFY)], env={}, capture_output=True, text=True)
    assert usage.returncode == 2 and "usage: python verify.py <original.dbf> <export.sql>" in usage.stderr
    assert "memo fields are not supported" in usage.stderr
    missing = run_verify(tmp_path / "pbt_nope.dbf", tmp_path / "nope.sql")
    assert missing.returncode == 2


def test_standard_library_only_and_python_39_syntax() -> None:
    source = VERIFY.read_text(encoding="utf-8")
    tree = ast.parse(source, feature_version=(3, 9))  # no syntax newer than Python 3.9
    imported = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            imported |= {a.name.split(".")[0] for a in node.names}
        elif isinstance(node, ast.ImportFrom):
            assert node.level == 0, "no relative imports"
            imported.add((node.module or "").split(".")[0])
    imported.discard("__future__")
    assert imported <= set(sys.stdlib_module_names), imported - set(sys.stdlib_module_names)
    assert "app" not in imported and "asyncpg" not in imported
    match_node = getattr(ast, "Match", None)  # match statements are Python 3.10+
    assert match_node is None or not any(isinstance(n, match_node) for n in ast.walk(tree))


async def test_the_verifier_is_served_for_download() -> None:
    async with client() as c:
        r = await c.get("/api/offline-verifier/verify.py")
    assert r.status_code == 200
    assert r.headers["content-disposition"] == 'attachment; filename="verify.py"'
    assert r.content == VERIFY.read_bytes()
