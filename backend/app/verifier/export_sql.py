"""
backend/app/verifier/export_sql.py

Verified SQL export: GET /api/resurrections/{id}/export.sql.

One UTF-8 file that recreates the resurrected table in any schema:
  - a header comment (source file, SHA-256, Lazarus version, the time of the
    resurrection (from the database, so the file never depends on when it was
    downloaded), table checksum, record count, certificate status);
  - BEGIN; ... COMMIT; around every statement, so `psql -f` loads all or nothing;
  - unqualified table names throughout, so it loads into the caller's search_path;
  - CREATE TABLE with the table's own column types, and COMMENT ON COLUMN giving
    each column's original .dbf type, length and decimals plus the encoding and
    where it came from;
  - the data as COPY ... FROM stdin, written by Postgres itself
    (COPY (SELECT ...) TO STDOUT, text format: its own escaping, NULL as \\N),
    including _lazarus_row and _lazarus_deleted, ordered by _lazarus_row, and
    ended by \\. on its own line.

Everything is read as lazarus_readonly in a read-only transaction. Only a
verified resurrection is exported: its latest certificate must be
round_trip_verified for these bytes with matching record counts, and the table
as it is now must still match the certificate's checksum. Two exports of the
same resurrection are byte-identical.
"""
from __future__ import annotations

import datetime as _dt
import io
import json
from dataclasses import dataclass
from typing import Any

from ..parsers.loader import _qi
from ..tools.catalog import resurrection_row
from ..tools.context import ToolContext, ToolError
from ..version import VERSION
from .proof import table_readback
from .verify import canonical_checksum


class NotVerified(ToolError):
    """The resurrection cannot be exported as verified (the reason says why)."""


def _one_line(value: Any) -> str:
    """User-supplied text for a -- comment line: never a line break (which would end the comment)."""
    return " ".join(str(value).split())


def _literal(value: str) -> str:
    """A standard SQL string literal (standard_conforming_strings: only ' needs doubling)."""
    return "'" + value.replace("'", "''") + "'"


def column_comment(field: dict[str, Any], encoding: str, encoding_source: str) -> str:
    dbf = f"{field['type']}({field['length']}" + (f",{field['decimal_count']})" if field.get("decimal_count") else ")")
    text = f".dbf field {field['name']} {dbf}; encoding {encoding} ({encoding_source})"
    if field.get("fallback"):
        text += "; kept as text because a value was not valid for the declared type"
    return text


LAZARUS_COMMENTS = {
    "_lazarus_row": "Lazarus: the record's 1-based position in the .dbf file",
    "_lazarus_deleted": "Lazarus: the record's .dbf deletion flag (deleted records are kept)",
}


@dataclass
class VerifiedTable:
    """A resurrection that may be exported as verified, with its table read back as lazarus_readonly."""
    row: Any
    cert: Any
    fields: list[dict[str, Any]]
    names: list[str]
    readback: list[dict[str, Any]]
    checksum: str


async def verified_table(ctx: ToolContext, resurrection_id: str) -> VerifiedTable:
    """The checks every verified export makes. Raises NotFound, or NotVerified with the reason."""
    row = await resurrection_row(ctx, resurrection_id)
    table = row["target_table"]
    fields = row["field_list"]
    fields = json.loads(fields) if isinstance(fields, str) else fields
    async with ctx.readonly_pool.acquire() as conn:
        exists = await conn.fetchval(
            "SELECT EXISTS (SELECT 1 FROM information_schema.tables "
            "WHERE table_schema = 'resurrected' AND table_name = $1)", table)
        cert = await conn.fetchrow(
            "SELECT id, seq, source_sha256, header_record_count, loaded_record_count, "
            "normalised_table_checksum, round_trip_verified "
            "FROM lazarus_audit.resurrection_certificates WHERE target_table = $1 "
            "ORDER BY (source_sha256 = $2) DESC, seq DESC LIMIT 1",
            table, row["source_sha256"])
        chain_broken = await conn.fetchval("SELECT lazarus_audit.verify_chain('resurrection_certificates')")
    if not exists:
        raise NotVerified(f"The table resurrected.{table} no longer exists")
    if cert is None:
        raise NotVerified("This resurrection has no Resurrection Certificate")
    if cert["source_sha256"] != row["source_sha256"]:
        raise NotVerified("The latest certificate for this table is for different source bytes")
    if not cert["round_trip_verified"]:
        raise NotVerified("The Resurrection Certificate is not verified (a check failed)")
    if cert["header_record_count"] != cert["loaded_record_count"]:
        raise NotVerified("The certificate's record counts do not match")
    if chain_broken is not None:
        raise NotVerified(f"The certificate audit chain is broken at seq {chain_broken}")

    names = [f["column_name"] for f in fields]
    readback = await table_readback(ctx, table, names)
    checksum = canonical_checksum(readback, names)
    if checksum != cert["normalised_table_checksum"]:
        raise NotVerified("The table no longer matches its certificate's checksum; re-verify it before exporting")
    if len(readback) != cert["loaded_record_count"]:
        raise NotVerified("The table's record count no longer matches its certificate")
    return VerifiedTable(row, cert, fields, names, readback, checksum)


async def export_sql(ctx: ToolContext, resurrection_id: str) -> tuple[str, bytes]:
    """(filename, UTF-8 bytes). Raises NotFound, or NotVerified with the reason."""
    v = await verified_table(ctx, resurrection_id)
    row, cert, fields, names, checksum = v.row, v.cert, v.fields, v.names, v.checksum
    table = row["target_table"]

    columns = names + ["_lazarus_row", "_lazarus_deleted"]
    col_list = ", ".join(_qi(c) for c in columns)
    async with ctx.readonly_pool.acquire() as conn:
        async with conn.transaction(readonly=True):
            types = await conn.fetch(
                """
                SELECT a.attname, format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull
                  FROM pg_attribute a
                 WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped
                 ORDER BY a.attnum
                """,
                f"resurrected.{_qi(table)}",
            )
            data = io.BytesIO()
            await conn.copy_from_query(
                f"SELECT {col_list} FROM resurrected.{_qi(table)} ORDER BY _lazarus_row",
                output=data, format="text",
            )
    by_name = {t["attname"]: t for t in types}
    if [t["attname"] for t in types] != columns:
        raise NotVerified("The table's columns no longer match the resurrection's field list")

    # The resurrection's own time, from lazarus_meta.resurrections: never the wall clock.
    resurrected_at = row["created_at"].astimezone(_dt.timezone.utc).isoformat()
    records = cert["loaded_record_count"]
    lines = [
        "-- Lazarus DB verified SQL export",
        f"-- Source file:   {_one_line(row['source_filename'])}",
        f"-- Source SHA-256: {row['source_sha256']}",
        f"-- Encoding:      {row['encoding']} ({row['encoding_source']})",
        f"-- Lazarus DB:    {VERSION}",
        f"-- Resurrected:   {resurrected_at}",
        f"-- Table checksum (canonical, SHA-256 over normalised records): {checksum}",
        f"-- Records:       {records} (header {cert['header_record_count']}, table {records})",
        f"-- Certificate:   verified (seq {cert['seq']}): record count, checksum and DBF round trip passed; "
        "the table still matches its checksum at export time",
        "-- Hash-based verification; this file is not signed. Recompute the checksum to confirm it.",
        "-- Verify offline: python verify.py <original.dbf> <this file>  (canonical form: docs/canonical-form.md)",
        "-- Load with: psql -v ON_ERROR_STOP=1 -f <this file> (into an empty schema of your choice).",
        "",
        "BEGIN;",
        "",
        f"CREATE TABLE {_qi(table)} (",
        ",\n".join(
            f"    {_qi(c)} {by_name[c]['type']}" + (" NOT NULL" if by_name[c]["attnotnull"] else "")
            for c in columns
        ),
        ");",
        "",
    ]
    for f in fields:
        lines.append(f"COMMENT ON COLUMN {_qi(table)}.{_qi(f['column_name'])} IS "
                     f"{_literal(column_comment(f, row['encoding'], row['encoding_source']))};")
    for c, text in LAZARUS_COMMENTS.items():
        lines.append(f"COMMENT ON COLUMN {_qi(table)}.{_qi(c)} IS {_literal(text)};")
    lines += ["", f"COPY {_qi(table)} ({col_list}) FROM stdin;"]
    head = ("\n".join(lines) + "\n").encode("utf-8")
    tail = b"\\.\n\nCOMMIT;\n"
    return f"{table}-verified.sql", head + data.getvalue() + tail
