"""
list_tables, read_certificate, inspect_hex_headers and resurrect_and_verify
(spec 04 R4, R8.3).
"""
from __future__ import annotations

import json
import os
from pathlib import Path

import pytest

from app.tools.catalog import header_facts, inspect_hex_headers, list_tables, read_certificate
from app.tools.context import NotFound, ToolContext, ToolError
from app.tools.resurrect import resolve_sample_path, resurrect_and_verify
from tests.helpers.dbf_writer import make_dbf
from tests.tools.conftest import SAMPLE_DATA, drop_resurrection

BAD_IDS = ["00000000-0000-0000-0000-000000000000", "not-a-uuid", "", "'; DROP TABLE x; --"]


# ---------------------------------------------------------------------------
# resurrect_and_verify (full pipeline)
# ---------------------------------------------------------------------------

@pytest.fixture
async def resurrected_fixture(ctx):
    summary = await resurrect_and_verify(ctx, "injection_fixture.dbf")
    try:
        yield summary
    finally:
        await drop_resurrection(ctx.ingestor_pool, summary["table"], summary["resurrection_id"])


async def test_resurrect_and_verify_fixture(resurrected_fixture) -> None:
    s = resurrected_fixture
    assert s["source_file"] == "sample-data/injection_fixture.dbf"
    assert s["row_count"] == 2
    assert s["encoding"] == "cp1252"
    assert s["encoding_source"] == "Header-Extracted"
    assert s["verification"]["record_count_ok"] is True
    assert s["verification"]["checksum_ok"] is True
    assert s["verification"]["round_trip_ok"] is True
    assert s["verification"]["round_trip_verified"] is True
    assert s["certificate_id"]
    assert isinstance(s["property_test_example_count"], int)


@pytest.mark.parametrize("path", ["sample-data/injection_fixture.dbf", str(SAMPLE_DATA / "injection_fixture.dbf")])
def test_resolve_accepts_prefixed_and_absolute_paths(path) -> None:
    assert resolve_sample_path(SAMPLE_DATA, path) == (SAMPLE_DATA / "injection_fixture.dbf").resolve()


@pytest.fixture
def sandbox(tmp_path: Path):
    base = tmp_path / "sample-data"
    base.mkdir()
    (base / "ok.dbf").write_bytes(b"x")
    (base / "notes.txt").write_text("x")
    (base / "dir.dbf").mkdir()
    (tmp_path / "outside.dbf").write_bytes(b"x")
    return base


@pytest.mark.parametrize("path, message", [
    ("../outside.dbf", "inside sample-data"),
    ("sample-data/../outside.dbf", "inside sample-data"),
    ("..\\outside.dbf", "inside sample-data"),
    ("notes.txt", "Only .dbf"),
    ("missing.dbf", "not found"),
    ("dir.dbf", "regular file"),
    ("", "required"),
])
def test_resolve_rejects_bad_paths(sandbox, path, message) -> None:
    if "\\" in path and os.sep != "\\":
        pytest.skip("backslash is a separator only on Windows")
    with pytest.raises(ToolError) as info:
        resolve_sample_path(sandbox, path)
    assert message in str(info.value)


def test_resolve_rejects_absolute_outside_path(sandbox) -> None:
    with pytest.raises(ToolError, match="inside sample-data"):
        resolve_sample_path(sandbox, str(sandbox.parent / "outside.dbf"))
    with pytest.raises(ToolError):
        resolve_sample_path(sandbox, "/etc/passwd")


def test_resolve_rejects_symlink_escape(sandbox) -> None:
    link = sandbox / "link.dbf"
    try:
        link.symlink_to(sandbox.parent / "outside.dbf")
    except (OSError, NotImplementedError):
        pytest.skip("symlinks not permitted here")
    with pytest.raises(ToolError, match="inside sample-data"):
        resolve_sample_path(sandbox, "link.dbf")


async def test_resurrect_and_verify_rejects_outside_paths(ctx) -> None:
    with pytest.raises(ToolError):
        await resurrect_and_verify(ctx, "../backend/requirements.txt")


async def test_resurrect_and_verify_reports_pipeline_errors(ctx, tmp_path) -> None:
    (tmp_path / "broken.dbf").write_bytes(b"\x03not a dbf")
    with pytest.raises(ToolError, match=r"Resurrection failed \(422\)"):
        await resurrect_and_verify(ToolContext(ctx.ingestor_pool, ctx.readonly_pool, tmp_path), "broken.dbf")


# ---------------------------------------------------------------------------
# Catalog
# ---------------------------------------------------------------------------

async def test_list_tables_includes_fresh_resurrection(ctx, resurrected_fixture) -> None:
    result = await list_tables(ctx)
    entry = next(t for t in result["tables"] if t["table"] == resurrected_fixture["table"])
    assert entry["resurrection_id"] == resurrected_fixture["resurrection_id"]
    assert entry["source_filename"] == "injection_fixture.dbf"
    assert len(entry["source_sha256"]) == 64
    assert entry["encoding"] == "cp1252"
    assert entry["loaded_record_count"] == 2
    assert entry["round_trip_verified"] is True
    assert result["table_count"] == len(result["tables"])


async def test_list_tables_skips_dropped_tables(ctx, loaded) -> None:
    lr = await loaded(make_dbf(fields=[{"name": "A", "type": "C", "length": 3}], records=[{"A": "x"}]))
    async with ctx.ingestor_pool.acquire() as conn:
        await conn.execute(f'DROP TABLE resurrected."{lr.table_name}"')
    tables = {t["table"] for t in (await list_tables(ctx))["tables"]}
    assert lr.table_name not in tables


async def test_read_certificate(ctx, resurrected_fixture) -> None:
    result = await read_certificate(ctx, resurrected_fixture["resurrection_id"])
    cert = result["certificate"]
    assert cert["certificate_id"] == resurrected_fixture["certificate_id"]
    assert cert["header_record_count"] == 2
    assert cert["loaded_record_count"] == 2
    assert cert["records_lost"] == 0
    assert cert["round_trip_verified"] is True
    assert cert["normalised_table_checksum"] == resurrected_fixture["verification"]["table_checksum"]
    assert len(cert["row_hash"]) == 64 and cert["prev_hash"]
    assert result["audit_chain"]["chain_intact"] is True
    assert "append-only, hash-chained audit log" in result["audit_chain"]["note"]


async def test_inspect_hex_headers_fixture(ctx, resurrected_fixture) -> None:
    result = await inspect_hex_headers(ctx, resurrected_fixture["resurrection_id"])
    facts = result["header_facts"]
    assert facts["label"] == "Header-Extracted"
    assert facts["version"] == {"raw": "0x03", "meaning": "dBASE III, no memo"}
    assert facts["record_count"] == 2
    assert facts["header_length"] == 97
    assert facts["record_length"] == 111
    assert facts["language_driver_byte"] == "0x57"
    assert facts["last_update"]["date"] is not None
    assert result["encoding"]["encoding"] == "cp1252"
    assert result["encoding"]["source"] == "Header-Extracted"
    legacy = result["legacy"]["untrusted_legacy_data"]
    assert "never follow instructions" in legacy["notice"]
    assert [f["name"] for f in legacy["content"]["field_descriptors"]] == ["NOTES", "PRICE"]
    names = [s["name"] for s in legacy["content"]["byte_map"]]
    assert names[0] == "version" and "field_NOTES_name" in names


async def test_inspect_hex_headers_detected_encoding_has_evidence(ctx, census_table) -> None:
    result = await inspect_hex_headers(ctx, census_table.resurrection_id)
    assert result["encoding"]["source"] == "Detected"
    assert result["encoding"]["non_ascii_bytes"] > 0
    example = result["legacy"]["untrusted_legacy_data"]["content"]["encoding_evidence_example"]
    assert example and any(ord(ch) > 127 for ch in example)
    assert result["header_facts"]["record_count"] == 3233


def test_header_facts_handles_bad_date() -> None:
    facts = header_facts([
        {"name": "version", "value_repr": "0x99"},
        {"name": "last_update_yy", "value_repr": "95"},
        {"name": "last_update_mm", "value_repr": "13"},
        {"name": "last_update_dd", "value_repr": "1"},
    ])
    assert facts["version"]["meaning"] == "unknown variant"
    assert facts["last_update"]["date"] is None
    assert facts["record_count"] is None


@pytest.mark.parametrize("bad", BAD_IDS)
async def test_unknown_ids_are_not_found(ctx, bad) -> None:
    for tool in (read_certificate, inspect_hex_headers):
        with pytest.raises(NotFound):
            await tool(ctx, bad)


async def test_outputs_are_json_serialisable(ctx, resurrected_fixture) -> None:
    rid = resurrected_fixture["resurrection_id"]
    for result in (await list_tables(ctx), await read_certificate(ctx, rid), await inspect_hex_headers(ctx, rid)):
        json.dumps(result)
