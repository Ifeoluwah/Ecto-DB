"""
Verified SQL export: GET /api/resurrections/{id}/export.sql.

The proof test loads each exported file into a fresh schema of the test
database and recomputes the canonical checksum: it must equal the
certificate's table checksum.
"""
from __future__ import annotations

import io
import re
import secrets

import asyncpg
import httpx
import pytest

from app.parsers.pipeline import resurrect_bytes
from app.verifier import router as verifier_router
from app.verifier.verify import canonical_checksum
from app.demo.ratelimit import RateLimiter
from tests.helpers.dbf_writer import make_dbf
from tests.tools.conftest import SAMPLE_DATA, drop_resurrection, loaded, pools  # noqa: F401


@pytest.fixture(autouse=True)
def roomy_limiter(monkeypatch):
    monkeypatch.setattr(verifier_router, "export_limiter", RateLimiter(1000, 60))


def client() -> httpx.AsyncClient:
    from app.main import app
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test", timeout=120)


@pytest.fixture
async def resurrected(pools):  # noqa: F811
    """resurrected(data, filename) -> pipeline body; every table is dropped afterwards."""
    ip, rp = pools
    made: list[dict] = []

    async def _make(data: bytes, filename: str) -> dict:
        body = await resurrect_bytes(data, filename, None, ip, rp)
        made.append(body)
        assert body["verification"]["round_trip_verified"], body["verification"]
        return body
    yield _make
    for body in made:
        await drop_resurrection(ip, body["table_name"], str(body["resurrection_id"]))


def split_export(sql: str) -> tuple[str, str, list[str], bytes]:
    """(ddl, table, copy columns, COPY data bytes) from an exported file."""
    m = re.search(r'^COPY "([^"]+)" \((.*)\) FROM stdin;\n', sql, flags=re.M)
    assert m, "no COPY ... FROM stdin line"
    ddl = sql[: m.start()].replace("BEGIN;", "")
    lines = sql[m.end():].split("\n")
    end = lines.index("\\.")  # the terminator line; a data backslash is always written as \\
    data = "".join(line + "\n" for line in lines[:end])
    assert sql.rstrip().endswith("COMMIT;")
    columns = [c.strip().strip('"') for c in m.group(2).split(",")]
    return ddl, m.group(1), columns, data.encode("utf-8")


async def load_into_fresh_schema(superuser_dsn: str, sql: str) -> tuple[list[dict], list[str], asyncpg.Connection, str]:
    ddl, table, columns, data = split_export(sql)
    conn = await asyncpg.connect(superuser_dsn)
    schema = f"pbt_export_{secrets.token_hex(4)}"
    await conn.execute(f'CREATE SCHEMA "{schema}"')
    await conn.execute(f'SET search_path = "{schema}"')
    await conn.execute(ddl)
    # Everything unqualified, as in the file: the table lands in whatever schema search_path names.
    await conn.copy_to_table(table, source=io.BytesIO(data), columns=columns, format="text")
    rows = await conn.fetch(
        f'SELECT {", ".join(chr(34) + c + chr(34) for c in columns)} FROM "{schema}"."{table}" ORDER BY _lazarus_row')
    return [dict(r) for r in rows], columns, conn, schema


async def certificate_checksum(rp, table: str) -> str:
    async with rp.acquire() as conn:
        return await conn.fetchval(
            "SELECT normalised_table_checksum FROM lazarus_audit.resurrection_certificates "
            "WHERE target_table = $1 ORDER BY seq DESC LIMIT 1", table)


@pytest.mark.parametrize("sample", ["tl_2019_us_county.dbf", "ne_10m_admin_0_countries.dbf"])
async def test_export_round_trips_to_the_certificate_checksum(pools, resurrected, superuser_dsn, sample) -> None:  # noqa: F811
    _, rp = pools
    body = await resurrected((SAMPLE_DATA / sample).read_bytes(), f"pbt_export_{sample}")
    async with client() as c:
        r = await c.get(f"/api/resurrections/{body['resurrection_id']}/export.sql")
        again = await c.get(f"/api/resurrections/{body['resurrection_id']}/export.sql")
    assert r.status_code == 200, r.text
    assert r.headers["content-type"] == "application/sql; charset=utf-8"
    assert r.headers["content-disposition"] == f'attachment; filename="{body["table_name"]}-verified.sql"'
    sql = r.content.decode("utf-8")
    cert = await certificate_checksum(rp, body["table_name"])
    assert f"-- Source SHA-256: {__import__('hashlib').sha256((SAMPLE_DATA / sample).read_bytes()).hexdigest()}" in sql
    assert f"-- Table checksum (canonical, SHA-256 over normalised records): {cert}" in sql
    assert f"-- Records:       {body['row_count']} (header {body['row_count']}, table {body['row_count']})" in sql
    assert "-- Certificate:   verified" in sql and "-- Lazarus DB:    " in sql
    # Deterministic: two exports of the same resurrection are byte-identical
    assert r.content == again.content

    rows, columns, conn, schema = await load_into_fresh_schema(superuser_dsn, sql)
    try:
        names = [c for c in columns if c not in ("_lazarus_row", "_lazarus_deleted")]
        assert len(rows) == body["row_count"]
        assert canonical_checksum(rows, names) == cert
        # Same column types as the resurrected table, and the .dbf facts as column comments
        types = await conn.fetch(
            "SELECT column_name, data_type FROM information_schema.columns "
            "WHERE table_schema = $1 AND table_name = $2 ORDER BY ordinal_position", schema, body["table_name"])
        original = await conn.fetch(
            "SELECT column_name, data_type FROM information_schema.columns "
            "WHERE table_schema = 'resurrected' AND table_name = $1 ORDER BY ordinal_position", body["table_name"])
        assert [tuple(t) for t in types] == [tuple(t) for t in original]
        first = body["fields"][0]
        comment = await conn.fetchval(
            "SELECT col_description(($1 || '.' || quote_ident($2))::regclass, 1)", f'"{schema}"', body["table_name"])
        assert comment.startswith(f".dbf field {first['name']} {first['type']}({first['length']}")
        assert f"encoding {body['encoding']} ({body['encoding_source']})" in comment
    finally:
        await conn.execute(f'DROP SCHEMA "{schema}" CASCADE')
        await conn.close()


async def test_special_characters_survive(pools, resurrected, superuser_dsn) -> None:  # noqa: F811
    _, rp = pools
    values = ["O'Neil \"q\"", "tab\there", "back\\slash \\N", "Mayagüez £ ü", "line\nbreak", "\\.", ""]
    data = make_dbf(
        fields=[{"name": "NAME", "type": "C", "length": 30},
                {"name": "AMOUNT", "type": "N", "length": 8, "decimal_count": 2},
                {"name": "BORN", "type": "D", "length": 8}],
        records=[{"NAME": v, "AMOUNT": "   12.50" if i % 2 else "        ", "BORN": "19470102" if i % 3 else "        "}
                 for i, v in enumerate(values)],
        encoding="utf-8", lang_driver_byte=0x00, deleted_flags=[False, True] + [False] * (len(values) - 2),
    )
    body = await resurrected(data, "pbt_export_o'neil\nquote.dbf")
    async with client() as c:
        r = await c.get(f"/api/resurrections/{body['resurrection_id']}/export.sql")
    assert r.status_code == 200, r.text
    sql = r.content.decode("utf-8")
    # A line break in the source filename cannot end the header comment early
    assert "-- Source file:   pbt_export_o'neil quote.dbf" in sql
    rows, columns, conn, schema = await load_into_fresh_schema(superuser_dsn, sql)
    try:
        names = [c for c in columns if c not in ("_lazarus_row", "_lazarus_deleted")]
        assert canonical_checksum(rows, names) == await certificate_checksum(rp, body["table_name"])
        assert [r["name"] for r in rows] == values  # every character, and the empty value, exactly as stored
        assert [r["_lazarus_deleted"] for r in rows][:2] == [False, True]  # deleted records kept and flagged
        assert rows[0]["amount"] is None and str(rows[1]["amount"]) == "12.50"
    finally:
        await conn.execute(f'DROP SCHEMA "{schema}" CASCADE')
        await conn.close()


async def test_two_exports_are_byte_identical_and_dated_by_the_resurrection(pools, resurrected) -> None:  # noqa: F811
    import asyncio
    _, rp = pools
    body = await resurrected(make_dbf(fields=[{"name": "A", "type": "C", "length": 3}], records=[{"A": "x"}]),
                             "pbt_export_det.dbf")
    async with client() as c:
        first = (await c.get(f"/api/resurrections/{body['resurrection_id']}/export.sql")).content
        await asyncio.sleep(1.1)  # a wall-clock time in the file would now differ
        second = (await c.get(f"/api/resurrections/{body['resurrection_id']}/export.sql")).content
    assert first == second
    async with rp.acquire() as conn:
        created = await conn.fetchval("SELECT created_at FROM lazarus_meta.resurrections WHERE id = $1::uuid",
                                      str(body["resurrection_id"]))
    import datetime as dt
    assert f"-- Resurrected:   {created.astimezone(dt.timezone.utc).isoformat()}".encode() in first
    assert b"Exported at" not in first


async def test_the_file_is_atomic_portable_and_ordered(pools, resurrected, superuser_dsn) -> None:  # noqa: F811
    values = [f"r{i}" for i in range(1, 13)]
    body = await resurrected(make_dbf(fields=[{"name": "A", "type": "C", "length": 4}], records=[{"A": v} for v in values]),
                             "pbt_export_shape.dbf")
    async with client() as c:
        sql = (await c.get(f"/api/resurrections/{body['resurrection_id']}/export.sql")).content.decode("utf-8")
    lines = sql.split("\n")
    statements = [line for line in lines if line and not line.startswith("--")]
    # 2. Atomic: BEGIN; is the first statement and COMMIT; the last, so psql -f loads all or nothing.
    assert statements[0] == "BEGIN;" and statements[-1] == "COMMIT;"
    assert sql.count("BEGIN;") == 1 and sql.count("COMMIT;") == 1
    # 3. Portable: no schema anywhere in the SQL; every statement names the table unqualified.
    sql_part = "\n".join(line for line in lines if not line.startswith("--"))
    copy_at = sql_part.index(" FROM stdin;")
    assert "resurrected." not in sql_part[:copy_at]
    table = f'"{body["table_name"]}"'
    assert f"CREATE TABLE {table} (" in sql_part
    assert all(line.startswith(f"COMMENT ON COLUMN {table}.") for line in statements if line.startswith("COMMENT"))
    assert f"COPY {table} (" in sql_part
    # 4. COPY ... FROM stdin; ends with \. on its own line, and rows are in _lazarus_row order.
    start = lines.index(next(line for line in lines if line.startswith("COPY ")))
    end = lines.index("\\.")
    assert lines[end] == "\\." and end > start
    rows = [line.split("\t") for line in lines[start + 1:end]]
    assert [int(r[-2]) for r in rows] == list(range(1, 13))  # _lazarus_row, ascending
    assert [r[0] for r in rows] == values
    assert lines[end + 1:] == ["", "COMMIT;", ""]
    # And it loads into whatever schema search_path names, the whole file at once.
    conn = await asyncpg.connect(superuser_dsn)
    schema = f"pbt_export_{secrets.token_hex(4)}"
    try:
        await conn.execute(f'CREATE SCHEMA "{schema}"')
        await conn.execute(f'SET search_path = "{schema}"')
        ddl, tbl, columns, data = split_export(sql)
        await conn.execute(ddl)
        await conn.copy_to_table(tbl, source=io.BytesIO(data), columns=columns, format="text")  # unqualified: search_path
        assert await conn.fetchval(f'SELECT count(*) FROM {table}') == 12
        assert await conn.fetchval("SELECT table_schema FROM information_schema.tables WHERE table_name = $1 "
                                   "AND table_schema = $2", body["table_name"], schema) == schema
    finally:
        await conn.execute(f'DROP SCHEMA IF EXISTS "{schema}" CASCADE')
        await conn.close()


async def test_unverified_resurrections_are_refused(pools, loaded, resurrected, superuser_dsn) -> None:  # noqa: F811
    data = make_dbf(fields=[{"name": "A", "type": "C", "length": 5}], records=[{"A": "hello"}])
    no_cert = await loaded(data, "pbt_export_nocert.dbf")  # loaded without the verifier: no certificate
    tampered = await resurrected(make_dbf(fields=[{"name": "A", "type": "C", "length": 5}], records=[{"A": "abc"}]),
                                 "pbt_export_tamper.dbf")
    conn = await asyncpg.connect(superuser_dsn)  # demo-style tamper, superuser, test only
    try:
        await conn.execute(f'UPDATE resurrected."{tampered["table_name"]}" SET a = \'abd\' WHERE _lazarus_row = 1')
    finally:
        await conn.close()
    async with client() as c:
        a = await c.get(f"/api/resurrections/{no_cert.resurrection_id}/export.sql")
        b = await c.get(f"/api/resurrections/{tampered['resurrection_id']}/export.sql")
        unknown = await c.get("/api/resurrections/00000000-0000-0000-0000-000000000000/export.sql")
        bad = await c.get("/api/resurrections/not-a-uuid/export.sql")
    assert a.status_code == 409 and a.json()["detail"] == "This resurrection has no Resurrection Certificate"
    assert b.status_code == 409
    assert b.json()["detail"] == "The table no longer matches its certificate's checksum; re-verify it before exporting"
    assert unknown.status_code == 404 and bad.status_code == 404


async def test_exports_are_rate_limited(pools, resurrected, monkeypatch) -> None:  # noqa: F811
    monkeypatch.setattr(verifier_router, "export_limiter", RateLimiter(2, 60))
    body = await resurrected(make_dbf(fields=[{"name": "A", "type": "C", "length": 3}], records=[{"A": "x"}]),
                             "pbt_export_rate.dbf")
    async with client() as c:
        codes = [(await c.get(f"/api/resurrections/{body['resurrection_id']}/export.sql")).status_code for _ in range(3)]
    assert codes == [200, 200, 429]


def test_header_and_literals_cannot_be_broken_out_of() -> None:
    from app.verifier.export_sql import _literal, _one_line, column_comment
    assert _one_line("a\nb\r\nc\td") == "a b c d"
    assert _literal("it's") == "'it''s'"
    text = column_comment({"name": "O'X", "type": "N", "length": 8, "decimal_count": 2, "fallback": False}, "cp1252",
                          "Header-Extracted")
    assert text == ".dbf field O'X N(8,2); encoding cp1252 (Header-Extracted)"
