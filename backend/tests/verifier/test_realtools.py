"""
Real-tool comparison: GDAL (pyogrio) and pandas (dbfread, CSV round trip) run
with default settings on the stored .dbf, compared with Lazarus.

The expected counts below are what the pinned tool versions actually do
(measured, not assumed). If a tool upgrade changes its behaviour, these tests
fail and the new behaviour has to be looked at, not assumed.
"""
from __future__ import annotations

import asyncio
import decimal
import hashlib
import json

import httpx
import pytest

from app.parsers.dbf import parse_dbf
from app.parsers.normalise import NormalisedField, normalise
from app.verifier import realtools
from app.verifier.realtools import (
    ABSENT,
    COMPARISON_VERSION,
    Tool,
    build_index,
    coerce,
    headline,
    headline_parts,
    proof,
    run_all,
    subline,
    worst_tool,
)
from tests.helpers.dbf_writer import make_dbf
from tests.tools.conftest import SAMPLE_DATA, ctx, loaded, pools  # noqa: F401

FIELDS = [
    {"name": "NAME", "type": "C", "length": 20},
    {"name": "CODE", "type": "C", "length": 5},
    {"name": "POP", "type": "N", "length": 8},
    {"name": "PRICE", "type": "N", "length": 8, "decimal_count": 2},
]
RECORDS = [
    {"NAME": "Café", "CODE": "01001", "POP": "120", "PRICE": "    9.99"},
    {"NAME": "Zürich £", "CODE": "00720", "POP": "5", "PRICE": "   10.00"},
    {"NAME": "Gone", "CODE": "09999", "POP": "7", "PRICE": "    1.10"},   # deleted
    {"NAME": "O’Brien €5", "CODE": "12345", "POP": "42", "PRICE": "    0.50"},
]


def cp1252_file(lang_driver_byte: int) -> bytes:
    return make_dbf(fields=FIELDS, records=RECORDS, encoding="cp1252",
                    deleted_flags=[False, False, True, False], lang_driver_byte=lang_driver_byte)


def _needs_tools() -> None:
    for mod in ("pyogrio", "geopandas", "pandas", "dbfread"):
        pytest.importorskip(mod)


def _run(data: bytes):
    parsed = parse_dbf(data)
    results = asyncio.run(run_all(data, "x.dbf", parsed, normalise(parsed)))
    return {r["tool"]: r for r in results}


def _counts(result) -> dict[str, int]:
    return {c["id"]: c["count"] for c in result["classes"]}


# ---------------------------------------------------------------------------
# Actual tool behaviour on a hand-built cp1252 file
# ---------------------------------------------------------------------------

def test_cp1252_declared_exact_counts() -> None:
    _needs_tools()
    r = _run(cp1252_file(0x57))  # header declares Windows-1252
    assert all(t["status"] == "ok" and t["settings_label"] == "settings: defaults, .dbf only" for t in r.values())

    # GDAL maps the declared code page to ISO-8859-1: é, ü and £ are the same bytes there,
    # but ’ (0x92) and € (0x80) come back as C1 control characters. Deleted record dropped.
    gdal = r["gdal"]
    assert _counts(gdal) == {"encoding": 1, "leading_zeros": 0, "float": 0, "deleted": 1, "number_format": 0, "other": 0}
    assert gdal["total_altered"] == 1 + 4  # one garbled value + the 4 values of the dropped record
    enc = next(c for c in gdal["classes"] if c["id"] == "encoding")["examples"][0]
    assert enc == {"row": 4, "column": "name", "lazarus": "O’Brien €5", "tool": "O\x92Brien \x805"}
    assert gdal["rows_returned"] == 3 and gdal["records"] == 4
    assert gdal["version"].startswith("GDAL ")
    assert gdal["settings"] == {"call": "pyogrio.read_dataframe(path)", "options": "defaults",
                                "files": [".dbf"], "cpg_present": False}

    # dbfread honours 0x57 as cp1252 and keeps codes as text; it skips the deleted record.
    assert _counts(r["dbfread_pandas"]) == {"encoding": 0, "leading_zeros": 0, "float": 0, "deleted": 1, "number_format": 0, "other": 0}
    assert r["dbfread_pandas"]["total_altered"] == 4

    # CSV round trip of the GDAL frame: GDAL's garbling plus read_csv turning codes into integers.
    csv = r["csv_round_trip"]
    assert _counts(csv) == {"encoding": 1, "leading_zeros": 2, "float": 0, "deleted": 1, "number_format": 0, "other": 0}
    assert csv["total_altered"] == 1 + 2 + 4
    lz = next(c for c in csv["classes"] if c["id"] == "leading_zeros")["examples"]
    assert [(e["lazarus"], e["tool"]) for e in lz] == [("01001", "1001"), ("00720", "720")]
    # 9.99 / 10.00 / 0.50 survive float64 at the meaning level: no precision drift.
    assert csv["first_example"]["row"] == 1 and csv["first_example"]["class"] == "leading_zeros"


def test_cp1252_undeclared_dbfread_error_is_the_result() -> None:
    _needs_tools()
    r = _run(cp1252_file(0x00))  # no code page declared
    db = r["dbfread_pandas"]
    # dbfread's default for language driver 0x00 is ASCII, and it decodes strictly.
    assert db["status"] == "error"
    assert db["error"].startswith("UnicodeDecodeError: 'ascii' codec can't decode byte 0xe9")
    assert db["total_altered"] is None and db["classes"] == []
    assert _counts(r["gdal"]) == {"encoding": 1, "leading_zeros": 0, "float": 0, "deleted": 1, "number_format": 0, "other": 0}
    assert _counts(r["csv_round_trip"]) == {"encoding": 1, "leading_zeros": 2, "float": 0, "deleted": 1, "number_format": 0, "other": 0}


def test_examples_are_pii_redacted() -> None:
    _needs_tools()
    data = make_dbf(fields=[{"name": "PHONE", "type": "C", "length": 12}],
                    records=[{"PHONE": "02055550142"}], lang_driver_byte=0x57)
    ex = _run(data)["csv_round_trip"]["first_example"]
    assert ex["class"] == "leading_zeros"
    assert ex["lazarus"] == ex["tool"] == "[REDACTED:PHONE]"


# ---------------------------------------------------------------------------
# Failure is reported, never hidden
# ---------------------------------------------------------------------------

def _tool(read, version=lambda: "fake 1.0") -> Tool:
    return Tool("fake", "Fake tool", "the fake tool", "fake.read(path)", version, read, lambda path: "fake-8")


def _only(monkeypatch, tool: Tool) -> dict:
    monkeypatch.setattr(realtools, "TOOLS", [tool])
    data = cp1252_file(0x57)
    parsed = parse_dbf(data)
    [result] = asyncio.run(run_all(data, "x.dbf", parsed, normalise(parsed)))
    return result


def test_tool_exception_is_reported(monkeypatch) -> None:
    def boom(path):
        assert path.name == "x.dbf"
        assert sorted(p.suffix for p in path.parent.iterdir()) == [".dbf"]  # .dbf alone, no .cpg
        raise ValueError("cannot open")
    r = _only(monkeypatch, _tool(boom))
    assert r["status"] == "error" and r["error"] == "ValueError: cannot open"
    assert r["total_altered"] is None and r["timed_out"] is False
    assert r["version"] == "fake 1.0" and r["run_at"]


def test_timeout_is_reported(monkeypatch) -> None:
    import time
    monkeypatch.setattr(realtools, "TOOL_TIMEOUT_S", 0.05)
    r = _only(monkeypatch, _tool(lambda path: time.sleep(0.5)))
    assert r["status"] == "error" and r["timed_out"] is True
    assert r["error"] == "timed out after 0.05 s"


def test_missing_tool_is_reported(monkeypatch) -> None:
    def missing():
        raise ImportError("No module named 'pyogrio'")
    r = _only(monkeypatch, _tool(lambda path: None, version=missing))
    assert r["status"] == "error" and r["error"] == "not installed in this backend image"
    assert r["version"] is None


# ---------------------------------------------------------------------------
# Meaning-level coercion
# ---------------------------------------------------------------------------

def _f(t: str, fallback: bool = False) -> NormalisedField:
    return NormalisedField(name="X", column_name="x", type=t, length=10, decimal_count=2, fallback=fallback)


def test_coerce_meaning_level() -> None:
    assert coerce(_f("N"), 9.99) == decimal.Decimal("9.99")
    assert coerce(_f("N"), 1.2345678901234568e16) != decimal.Decimal("12345678901234567")
    assert coerce(_f("N"), float("nan")) is None
    assert coerce(_f("N"), " 10.00") == decimal.Decimal("10")
    assert coerce(_f("C"), None) == ""            # blank text and null are the same in a DBF text field
    assert coerce(_f("C"), float("nan")) == ""
    assert coerce(_f("C"), 1001) == "1001"
    assert coerce(_f("C"), 364.0) == "364"
    assert coerce(_f("C"), 41.5) == "41.5"
    assert coerce(_f("D"), "2020-01-31").isoformat() == "2020-01-31"
    assert coerce(_f("L"), "T") is True and coerce(_f("L"), "False") is False
    assert coerce(_f("C"), ABSENT) is ABSENT and ABSENT != ""


# ---------------------------------------------------------------------------
# Headline, subline, proof bar and per-cell results, built from the results
# ---------------------------------------------------------------------------

def _fake(tool: str, short: str, status: str = "ok", total: int | None = 0, cpg: bool = False) -> dict:
    return {"tool": tool, "name": tool.upper(), "short": short, "status": status,
            "total_altered": total if status == "ok" else None,
            "first_example": {"row": 1, "column": "c", "lazarus": "01", "tool": "1", "class": "leading_zeros"}
            if total else None,
            "settings": {"cpg_present": cpg}}


def test_headline_picks_the_worst_tool() -> None:
    tools = [_fake("gdal", "GDAL", total=34), _fake("csv", "a pandas CSV round trip", total=14798),
             _fake("dbf", "pandas with dbfread", status="error")]
    assert worst_tool(tools)["tool"] == "csv"
    # Two parts: the tools (the worst one's real count), then Lazarus
    assert headline_parts(tools, 0) == ("Standard tools silently altered up to 14,798 values.", "Lazarus altered 0.")
    assert headline(tools, 0) == "Standard tools silently altered up to 14,798 values. Lazarus altered 0."
    assert headline_parts([_fake("gdal", "GDAL", total=1)], None) == (
        "Standard tools silently altered up to 1 value.", "Lazarus: no verified certificate yet.")
    # A tie goes to the first tool in TOOLS order
    assert worst_tool([_fake("a", "A", total=5), _fake("b", "B", total=5)])["tool"] == "a"
    assert proof(tools)["tool"] == "csv"


def test_headline_when_nothing_was_altered_or_tools_failed() -> None:
    clean = [_fake("gdal", "GDAL"), _fake("csv", "a pandas CSV round trip")]
    assert headline(clean, 0) == "Standard tools read this file correctly. Lazarus agrees: 0 altered."
    assert headline(clean, None) == "Standard tools read this file correctly. Lazarus: no verified certificate yet."
    assert proof(clean) is None
    partly = [_fake("gdal", "GDAL"), _fake("dbf", "pandas with dbfread", status="error")]
    assert headline_parts(partly, 0) == (
        "No tool that read this file altered a value, but pandas with dbfread failed to read it.", "Lazarus altered 0.")
    failed = [_fake("gdal", "GDAL", status="error"), _fake("dbf", "pandas with dbfread", status="error")]
    assert worst_tool(failed) is None and proof(failed) is None
    assert headline_parts(failed, 0) == (
        "No standard tool could read this file with default settings.", "Lazarus altered 0.")


def test_subline_reflects_the_cpg() -> None:
    assert subline([_fake("gdal", "GDAL")]) == "Given the .dbf alone, as files often travel without their .cpg sidecar."
    assert subline([_fake("gdal", "GDAL", cpg=True)]) == "Given the .dbf with its .cpg sidecar."


def test_cells_and_missing_rows_match_the_counts() -> None:
    _needs_tools()
    r = _run(cp1252_file(0x57))
    for t in r.values():
        fields = len(FIELDS)
        # Every altered value is either a stored cell or a field of a record the tool left out
        assert len(t["cells"]) + fields * len(t["missing_rows"]) == t["total_altered"]
        assert t["cells_truncated"] is False
        assert t["affected_rows"] == sorted({c[0] for c in t["cells"]} | set(t["missing_rows"]))
    assert r["gdal"]["cells"] == [[4, "name", "encoding", "O\x92Brien \x805"]]
    assert r["gdal"]["missing_rows"] == [3]
    assert r["csv_round_trip"]["cells"] == [
        [1, "code", "leading_zeros", "1001"], [2, "code", "leading_zeros", "720"],
        [4, "name", "encoding", "O\x92Brien \x805"],
    ]
    index = build_index(list(r.values()))
    assert [x["tool"] for x in index.cells[(4, "name")]] == ["gdal", "csv_round_trip"]
    assert index.missing[3] == ["GDAL (pyogrio)", "pandas + dbfread", "pandas CSV round trip"]
    assert (1, "name") not in index.cells


def test_numeric_text_reformatted_is_a_named_class() -> None:
    _needs_tools()
    data = make_dbf(
        fields=[{"name": "LAT", "type": "C", "length": 11}, {"name": "LON", "type": "C", "length": 12}],
        records=[{"LAT": "+41.9158651", "LON": "-096.7885168"}, {"LAT": "+18.1871483", "LON": "-065.8711890"}],
        lang_driver_byte=0x57,
    )
    csv = _run(data)["csv_round_trip"]
    assert _counts(csv) == {"encoding": 0, "leading_zeros": 0, "float": 0, "deleted": 0, "number_format": 4, "other": 0}
    assert [(c[1], c[3]) for c in csv["cells"]] == [
        ("lat", "41.9158651"), ("lon", "-96.7885168"), ("lat", "18.1871483"), ("lon", "-65.871189"),
    ]
    # GDAL keeps the text as text: nothing to report
    assert _counts(_run(data)["gdal"])["number_format"] == 0


def test_errors_carry_their_real_type_and_the_encoding_used() -> None:
    _needs_tools()
    db = _run(cp1252_file(0x00))["dbfread_pandas"]
    assert db["status"] == "error" and db["error_type"] == "UnicodeDecodeError"
    assert db["encoding_used"] == "ascii"
    ok = _run(cp1252_file(0x57))
    # Declared code page: GDAL recodes to UTF-8 itself (measured; pyogrio reports UTF-8)
    assert ok["gdal"]["encoding_used"] == "UTF-8 (recoded by GDAL)" and ok["gdal"]["error_type"] is None
    assert _run(cp1252_file(0x00))["gdal"]["encoding_used"] == "ISO-8859-1"
    assert ok["dbfread_pandas"]["encoding_used"] == "cp1252"


# ---------------------------------------------------------------------------
# Census end to end through the endpoint, with the store as cache
# ---------------------------------------------------------------------------

async def test_census_end_to_end(ctx) -> None:  # noqa: F811
    _needs_tools()
    from app.demo.router import find_verified
    from app.main import app
    sha = hashlib.sha256((SAMPLE_DATA / "tl_2019_us_county.dbf").read_bytes()).hexdigest()
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test", timeout=300) as c:
        found = await find_verified(ctx.readonly_pool, sha)
        if found is None:
            await c.post("/api/demo/resurrect", params={"name": "census"})
            found = await find_verified(ctx.readonly_pool, sha)
        rid = found["resurrection_id"]
        body = (await c.get(f"/api/resurrections/{rid}/real-tools")).json()
        again = (await c.get(f"/api/resurrections/{rid}/real-tools")).json()
        naive = (await c.get(f"/api/resurrections/{rid}/naive")).json()

    assert body["label"] == "Real tools, default settings"
    assert "naive" not in json.dumps(body).lower()  # shown in the UI, tooltips included
    assert body["records"] == 3233
    tools = {t["tool"]: t for t in body["tools"]}
    assert list(tools) == ["gdal", "dbfread_pandas", "csv_round_trip"]
    naive_rules = {r["id"]: r["count"] for r in naive["rules"]}

    gdal = _counts(tools["gdal"])
    assert tools["gdal"]["status"] == "ok" and tools["gdal"]["rows_returned"] == 3233
    # No .cpg: GDAL garbles the same UTF-8 names the simulation predicts, and nothing else.
    assert gdal["encoding"] == naive_rules["encoding"] > 0
    assert gdal["leading_zeros"] == gdal["float"] == gdal["deleted"] == gdal["other"] == 0

    # dbfread defaults to ASCII for language driver 0x00 and raises on the first UTF-8 byte.
    assert tools["dbfread_pandas"]["status"] == "error"
    assert tools["dbfread_pandas"]["error"].startswith("UnicodeDecodeError")

    csv = _counts(tools["csv_round_trip"])
    assert csv["encoding"] == gdal["encoding"]
    assert csv["leading_zeros"] > 0
    assert tools["csv_round_trip"]["total_altered"] == sum(csv.values())  # no deleted records in Census

    # The headline names the tool that altered the most values, with its real count
    worst = max((t for t in body["tools"] if t["status"] == "ok"), key=lambda t: t["total_altered"])
    assert body["worst_tool"] == worst["tool"]
    assert body["headline_parts"] == [
        f"Standard tools silently altered up to {worst['total_altered']:,} values.", "Lazarus altered 0."
    ]
    assert body["headline"] == " ".join(body["headline_parts"])
    # The encoding each tool reports reading the .dbf with (no .cpg), and dbfread's real error type
    assert tools["gdal"]["encoding_used"] == "ISO-8859-1"
    assert tools["csv_round_trip"]["encoding_used"] == "ISO-8859-1, then CSV as UTF-8"
    assert tools["dbfread_pandas"]["encoding_used"] == "ascii"
    assert tools["dbfread_pandas"]["error_type"] == "UnicodeDecodeError"
    # The coordinate text columns come back as the same numbers written differently: a named class, not "other"
    assert csv["number_format"] > 0 and csv["other"] == 0
    assert body["subline"] == "Given the .dbf alone, as files often travel without their .cpg sidecar."
    assert body["proof"]["tool"] == worst["tool"] and body["proof"]["example"] == worst["first_example"]
    # Per-cell results stay server-side; the response carries affected rows only
    assert all("cells" not in t and "missing_rows" not in t for t in body["tools"])
    union = sorted(set().union(*(set(t["affected_rows"]) for t in body["tools"])))
    assert body["affected_rows"] == union and body["affected_row_count"] == len(union)

    # Second request is served from the store; the stored row carries version and settings.
    assert all(t["cached"] for t in again["tools"])
    assert [t["total_altered"] for t in again["tools"]] == [t["total_altered"] for t in body["tools"]]
    async with ctx.readonly_pool.acquire() as conn:
        rows = await conn.fetch(
            "SELECT tool, tool_version, settings, run_at FROM lazarus_meta.real_tool_runs "
            "WHERE source_sha256 = $1 AND comparison_version = $2",
            sha, COMPARISON_VERSION,
        )
    stored = {r["tool"]: r for r in rows}
    assert set(stored) >= set(tools)
    assert stored["gdal"]["tool_version"] == tools["gdal"]["version"]
    assert '"cpg_present": false' in stored["gdal"]["settings"]


async def test_endpoint_unknown_and_missing_source(ctx) -> None:  # noqa: F811
    from app.main import app
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
        assert (await c.get("/api/resurrections/00000000-0000-0000-0000-000000000000/real-tools")).status_code == 404
