"""
backend/app/parsers/loader.py

Loads a normalised DBF into Postgres as a new table in the `resurrected`
schema using a single COPY transaction.  Also inserts a row into
`lazarus_meta.resurrections` within the same transaction.
"""
from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass
from pathlib import Path

import asyncpg

from .dbf import ParseResult
from .normalise import NormalisedField, NormalisedResult


# ---------------------------------------------------------------------------
# Identifier quoting
# ---------------------------------------------------------------------------

def _qi(name: str) -> str:
    """Double-quote a Postgres identifier, escaping internal double-quotes."""
    return '"' + name.replace('"', '""') + '"'


# ---------------------------------------------------------------------------
# Table name sanitisation
# ---------------------------------------------------------------------------

def _sanitise(filename: str) -> str:
    stem = Path(filename).stem
    name = re.sub(r"[^a-z0-9_]", "_", stem.lower())[:59]
    # Strip leading digits
    name = re.sub(r"^[0-9]+", "", name) or "dbf_table"
    return name or "dbf_table"


# ---------------------------------------------------------------------------
# Type mapping: NormalisedField.type → Postgres column type
# ---------------------------------------------------------------------------

_PG_TYPE: dict[str, str] = {
    "C": "TEXT",
    "N": "NUMERIC",
    "F": "NUMERIC",
    "D": "DATE",
    "L": "BOOLEAN",
    "M": "TEXT",  # dBASE III memo text (spec 11 Task D)
}


# ---------------------------------------------------------------------------
# Data structures
# ---------------------------------------------------------------------------

@dataclass
class Sidecar:
    """A sidecar file kept with its source (spec 11): a .cpg or a .dbt."""
    kind: str            # "cpg" | "dbt"
    filename: str
    data: bytes
    used: bool = True    # False when a user override outranked the .cpg
    declares: str | None = None  # the codec a .cpg declares

    @property
    def sha256(self) -> str:
        return hashlib.sha256(self.data).hexdigest()

    def listing(self) -> dict:
        out = {"kind": self.kind, "filename": self.filename, "sha256": self.sha256, "size": len(self.data), "used": self.used}
        if self.declares is not None:
            out["declares"] = self.declares
        return out


@dataclass
class LoadResult:
    table_name: str
    resurrection_id: str    # UUID as str
    row_count_loaded: int
    column_names: list[str]
    fields: list[NormalisedField]
    parse_result: ParseResult   # carried through for the verifier


# ---------------------------------------------------------------------------
# Main loader
# ---------------------------------------------------------------------------

async def load(
    normalised: NormalisedResult,
    parse_result: ParseResult,
    filename: str,
    raw_bytes: bytes,
    ingestor_pool: asyncpg.Pool,
    project_id: str | None = None,
    sidecars: list[Sidecar] | None = None,
    provenance: dict | None = None,
) -> LoadResult:
    """
    Load normalised records into a new Postgres table in schema `resurrected`.

    All operations (CREATE TABLE, COPY rows, INSERT into lazarus_meta.resurrections)
    run inside a single transaction.  On any failure the transaction rolls back,
    leaving no table and no metadata row.  project_id (spec 10) is written in the
    same transaction; None for a single file. sidecars and provenance (spec 11)
    are stored in the same transaction too.
    """
    sidecars = sidecars or []
    source_sha256 = hashlib.sha256(raw_bytes).hexdigest()
    base_name = _sanitise(filename)

    # --- Collision avoidance ---
    async with ingestor_pool.acquire() as check_conn:
        table_name = await _find_free_name(check_conn, base_name)

    # --- Build column definitions ---
    col_defs: list[str] = []
    for nf in normalised.fields:
        pg_type = "TEXT" if nf.fallback else _PG_TYPE.get(nf.type, "TEXT")
        col_defs.append(f"  {_qi(nf.column_name)} {pg_type}")
    col_defs.append("  _lazarus_row INT NOT NULL")
    col_defs.append("  _lazarus_deleted BOOLEAN NOT NULL")

    create_sql = (
        f"CREATE TABLE resurrected.{_qi(table_name)} (\n"
        + ",\n".join(col_defs)
        + "\n)"
    )

    # Column name list for COPY (unquoted — asyncpg handles quoting internally)
    data_col_names = [nf.column_name for nf in normalised.fields]
    copy_col_names = data_col_names + ["_lazarus_row", "_lazarus_deleted"]

    # Build rows as tuples matching copy_col_names order
    rows: list[tuple] = []
    for rec in normalised.records:
        values = tuple(rec[c] for c in data_col_names)
        values += (rec["_lazarus_row"], rec["_lazarus_deleted"])
        rows.append(values)

    # Serialise metadata
    byte_map_json = json.dumps(
        [{"offset": s.offset, "length": s.length, "name": s.name, "value_repr": s.value_repr}
         for s in parse_result.byte_map]
    )
    field_list_json = json.dumps(
        [{"name": nf.name, "column_name": nf.column_name, "type": nf.type,
          "length": nf.length, "decimal_count": nf.decimal_count, "fallback": nf.fallback}
         for nf in normalised.fields]
    )
    raw_header_bytes = raw_bytes[:4096]

    # --- Single transaction ---
    async with ingestor_pool.acquire() as conn:
        async with conn.transaction():
            await conn.execute(create_sql)
            await conn.copy_records_to_table(
                table_name,
                records=rows,
                columns=copy_col_names,
                schema_name="resurrected",
            )
            resurrection_id = await conn.fetchval(
                """
                INSERT INTO lazarus_meta.resurrections
                  (source_filename, source_sha256, target_table,
                   encoding, encoding_source, byte_map, field_list, raw_header_bytes, project_id,
                   sidecars, provenance)
                VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9, $10::jsonb, $11::jsonb)
                RETURNING id
                """,
                filename,
                source_sha256,
                table_name,
                parse_result.encoding,
                parse_result.encoding_source,
                byte_map_json,
                field_list_json,
                raw_header_bytes,
                project_id,
                json.dumps([s.listing() for s in sidecars]),
                json.dumps(provenance) if provenance is not None else None,
            )
            # Keep the source file (spec 06 R1), deduplicated by SHA-256, in
            # the same transaction: no resurrection without its source.
            await conn.execute(
                """
                INSERT INTO lazarus_meta.source_files (sha256, filename, bytes)
                VALUES ($1, $2, $3)
                ON CONFLICT (sha256) DO NOTHING
                """,
                source_sha256,
                filename,
                raw_bytes,
            )
            for s in sidecars:
                await conn.execute(
                    """
                    INSERT INTO lazarus_meta.sidecar_files (sha256, kind, filename, bytes)
                    VALUES ($1, $2, $3, $4)
                    ON CONFLICT (sha256) DO NOTHING
                    """,
                    s.sha256, s.kind, s.filename, s.data,
                )

    return LoadResult(
        table_name=table_name,
        resurrection_id=str(resurrection_id),
        row_count_loaded=len(rows),
        column_names=data_col_names,
        fields=normalised.fields,
        parse_result=parse_result,
    )


async def _find_free_name(conn: asyncpg.Connection, base_name: str) -> str:
    """Find a table name in schema `resurrected` that doesn't already exist."""
    candidate = base_name
    for suffix in [None] + list(range(2, 1000)):
        candidate = base_name if suffix is None else f"{base_name}_{suffix}"
        exists = await conn.fetchval(
            """
            SELECT 1 FROM information_schema.tables
             WHERE table_schema = 'resurrected'
               AND table_name   = $1
            """,
            candidate,
        )
        if not exists:
            return candidate
    raise RuntimeError(f"Could not find a free table name after 999 attempts (base={base_name!r})")
