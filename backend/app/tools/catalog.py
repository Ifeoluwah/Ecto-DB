"""
backend/app/tools/catalog.py

Read-only catalog tools: list_tables, read_certificate, inspect_hex_headers
(spec 04 R4). All reads go through the lazarus_readonly pool.
"""
from __future__ import annotations

import datetime as _dt
import json
import uuid
from typing import Any

from ..parsers.evidence import encoding_evidence
from .context import NotFound, ToolContext
from .envelope import redacted, untrusted

VERSION_MEANING = {
    0x02: "FoxBASE",
    0x03: "dBASE III, no memo",
    0x04: "dBASE IV, no memo",
    0x30: "Visual FoxPro",
    0x31: "Visual FoxPro, autoincrement",
    0x83: "dBASE III with memo",
    0x8B: "dBASE IV with memo",
    0xF5: "FoxPro with memo",
}

CHAIN_NOTE = (
    "Hash-based verification of the append-only, hash-chained audit log: "
    "chain_intact is true when every row's hash links to the previous one."
)


def _json(value: Any) -> Any:
    return json.loads(value) if isinstance(value, str) else value


async def resurrection_row(ctx: ToolContext, resurrection_id: str) -> Any:
    """The lazarus_meta.resurrections row, or NotFound for unknown or malformed ids."""
    try:
        rid = uuid.UUID(str(resurrection_id).strip())
    except ValueError:
        raise NotFound(f"Resurrection {resurrection_id!r} not found") from None
    async with ctx.readonly_pool.acquire() as conn:
        row = await conn.fetchrow("SELECT * FROM lazarus_meta.resurrections WHERE id = $1", rid)
    if row is None:
        raise NotFound(f"Resurrection {resurrection_id!r} not found")
    return row


async def list_tables(ctx: ToolContext) -> dict[str, Any]:
    """Resurrected tables that exist, newest first, with their latest certificate."""
    async with ctx.readonly_pool.acquire() as conn:
        rows = await conn.fetch(
            """
            SELECT r.id, r.source_filename, r.source_sha256, r.target_table,
                   r.encoding, r.encoding_source, r.created_at,
                   c.loaded_record_count, c.round_trip_verified
              FROM lazarus_meta.resurrections r
              JOIN information_schema.tables t
                ON t.table_schema = 'resurrected' AND t.table_name = r.target_table
              LEFT JOIN LATERAL (
                    SELECT loaded_record_count, round_trip_verified
                      FROM lazarus_audit.resurrection_certificates c
                     WHERE c.target_table = r.target_table
                     ORDER BY c.seq DESC LIMIT 1
              ) c ON true
             ORDER BY r.created_at DESC
            """
        )
    return {
        "schema": "resurrected",
        "table_count": len(rows),
        "tables": [
            {
                "table": r["target_table"],
                "resurrection_id": str(r["id"]),
                "source_filename": redacted(r["source_filename"]),
                "source_sha256": r["source_sha256"],
                "encoding": r["encoding"],
                "encoding_source": r["encoding_source"],
                "created_at": r["created_at"].isoformat(),
                "loaded_record_count": r["loaded_record_count"],
                "round_trip_verified": r["round_trip_verified"],
            }
            for r in rows
        ],
    }


def _jsonish(value: Any) -> Any:
    return json.loads(value) if isinstance(value, str) else value


def sidecars_of(row: Any) -> list[dict[str, Any]]:
    """The sidecars a resurrection used (spec 11), [] for rows from before migration 009."""
    try:
        return list(_jsonish(row["sidecars"]) or [])
    except (KeyError, IndexError):
        return []


def provenance_of(row: Any) -> dict[str, Any] | None:
    try:
        return _jsonish(row["provenance"])
    except (KeyError, IndexError):
        return None


async def read_certificate(ctx: ToolContext, resurrection_id: str) -> dict[str, Any]:
    """The latest Resurrection Certificate for the resurrection's table, plus a chain check."""
    row = await resurrection_row(ctx, resurrection_id)
    async with ctx.readonly_pool.acquire() as conn:
        cert = await conn.fetchrow(
            """
            SELECT * FROM lazarus_audit.resurrection_certificates
             WHERE target_table = $1
             ORDER BY (source_sha256 = $2) DESC, seq DESC
             LIMIT 1
            """,
            row["target_table"], row["source_sha256"],
        )
        broken_at = await conn.fetchval(
            "SELECT lazarus_audit.verify_chain('resurrection_certificates')"
        )
    if cert is None:
        raise NotFound(f"No certificate recorded for resurrection {resurrection_id!r}")
    return {
        "resurrection_id": str(row["id"]),
        "certificate": {
            "certificate_id": str(cert["id"]),
            "seq": cert["seq"],
            "created_at": cert["created_at"].isoformat(),
            "source_filename": redacted(cert["source_filename"]),
            "source_sha256": cert["source_sha256"],
            "target_table": cert["target_table"],
            "header_record_count": cert["header_record_count"],
            "loaded_record_count": cert["loaded_record_count"],
            "records_lost": (
                cert["header_record_count"] - cert["loaded_record_count"]
                if cert["header_record_count"] is not None and cert["loaded_record_count"] is not None
                else None
            ),
            "normalised_table_checksum": cert["normalised_table_checksum"],
            "round_trip_verified": cert["round_trip_verified"],
            "property_test_example_count": cert["property_test_example_count"],
            "prev_hash": cert["prev_hash"],
            "row_hash": cert["row_hash"],
        },
        # Spec 11: sidecar files kept with the source (each with its SHA-256) and where the bytes came from.
        "sidecars": sidecars_of(row),
        "provenance": provenance_of(row),
        "audit_chain": {
            "table": "lazarus_audit.resurrection_certificates",
            "chain_intact": broken_at is None,
            "first_broken_seq": broken_at,
            "note": CHAIN_NOTE,
        },
    }


def header_facts(byte_map: list[dict[str, Any]]) -> dict[str, Any]:
    """Header-Extracted facts from the stored byte map (mirrors the X-Ray view)."""
    values = {s["name"]: s["value_repr"] for s in byte_map}

    def num(name: str) -> int | None:
        raw = str(values.get(name, "")).strip()
        try:
            return int(raw, 16) if raw.lower().startswith("0x") else int(raw, 10)
        except ValueError:
            return None

    version_raw = values.get("version", "")
    version = num("version")
    yy, mm, dd = num("last_update_yy"), num("last_update_mm"), num("last_update_dd")
    last_update = None
    if None not in (yy, mm, dd):
        try:
            last_update = _dt.date(1900 + yy, mm, dd).isoformat()  # dBASE YY = years since 1900
        except ValueError:
            last_update = None
    return {
        "label": "Header-Extracted",
        "version": {
            "raw": version_raw,
            "meaning": VERSION_MEANING.get(version, "unknown variant") if version is not None else "unknown",
        },
        "last_update": {"date": last_update, "raw": f"YY={yy} MM={mm} DD={dd}"},
        "record_count": num("record_count"),
        "header_length": num("header_length"),
        "record_length": num("record_length"),
        "language_driver_byte": values.get("language_driver_byte"),
    }


async def inspect_hex_headers(ctx: ToolContext, resurrection_id: str) -> dict[str, Any]:
    """Header facts, encoding and evidence, field descriptors and the byte map."""
    row = await resurrection_row(ctx, resurrection_id)
    byte_map = _json(row["byte_map"])
    fields = _json(row["field_list"])
    evidence = None
    if row["encoding_source"] in ("Detected", "Assumed"):
        async with ctx.readonly_pool.acquire() as conn:
            evidence = await encoding_evidence(conn, row["target_table"], fields, row["encoding"])
    header_bytes = bytes(row["raw_header_bytes"])
    return {
        "resurrection_id": str(row["id"]),
        "table": row["target_table"],
        "source_sha256": row["source_sha256"],
        "header_facts": header_facts(byte_map),
        "header_bytes_length": len(header_bytes),
        "field_count": len(fields),
        "encoding": {
            "encoding": row["encoding"],
            "source": row["encoding_source"],
            "non_ascii_bytes": evidence["non_ascii_bytes"] if evidence else None,
        },
        "legacy": untrusted({
            "source_filename": row["source_filename"],
            "field_descriptors": fields,
            "byte_map": byte_map,
            "encoding_evidence_example": evidence["example"] if evidence else None,
        }),
    }
