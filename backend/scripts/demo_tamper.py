"""
backend/scripts/demo_tamper.py  (DEV / DEMO ONLY)

Creates a dedicated tampered copy of the census demo table so the Ghost Diff
page can show a failing re-verify. The original table is never modified: the
script copies it to resurrected."<table>_tampered", adds a lazarus_meta row
labelled "(tampered demo copy)" that points at the same stored source file,
and changes one value in the copy.

    DEMO_TAMPER=1 SUPERUSER_DATABASE_URL=postgresql://... py backend/scripts/demo_tamper.py

On the host, SUPERUSER_DATABASE_URL must point at localhost (the value of
TEST_SUPERUSER_DATABASE_URL in .env); inside Docker it is the postgres host.
Running it again rebuilds the copy. It refuses to run unless DEMO_TAMPER=1.
"""
from __future__ import annotations

import asyncio
import hashlib
import os
import sys
from pathlib import Path

import asyncpg

CENSUS_FILE = "tl_2019_us_county.dbf"
SUFFIX = "_tampered"
LABEL = " (tampered demo copy)"
TAMPER_ROW = 1
TAMPER_COLUMN = "name"


def _qi(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'


async def make_tampered_copy(conn: asyncpg.Connection, sample_dir: Path) -> dict:
    sha = hashlib.sha256((sample_dir / CENSUS_FILE).read_bytes()).hexdigest()
    orig = await conn.fetchrow(
        """
        SELECT r.* FROM lazarus_meta.resurrections r
          JOIN information_schema.tables t
            ON t.table_schema = 'resurrected' AND t.table_name = r.target_table
          JOIN LATERAL (
                SELECT round_trip_verified FROM lazarus_audit.resurrection_certificates c
                 WHERE c.target_table = r.target_table AND c.source_sha256 = r.source_sha256
                 ORDER BY c.seq DESC LIMIT 1
          ) c ON true
         WHERE r.source_sha256 = $1 AND c.round_trip_verified AND r.target_table NOT LIKE '%' || $2
           AND r.project_id IS NULL  -- the demo's own single-file table, never a project's (spec 10)
         ORDER BY r.created_at DESC LIMIT 1
        """,
        sha, SUFFIX,
    )
    if orig is None:
        raise SystemExit("No verified census resurrection found; use 'Try the Census archive' first.")
    original = orig["target_table"]
    copy = (original + SUFFIX)[:63]
    if copy == original or not copy.endswith(SUFFIX):
        raise SystemExit("Refusing: the copy name would not be a dedicated _tampered table.")
    has_source = await conn.fetchval("SELECT EXISTS (SELECT 1 FROM lazarus_meta.source_files WHERE sha256 = $1)", sha)
    if not has_source:
        raise SystemExit("The census source file is not stored yet; restart the backend so it is backfilled.")

    async with conn.transaction():
        # Only the dedicated copy and its metadata row are ever dropped.
        await conn.execute(f"DROP TABLE IF EXISTS resurrected.{_qi(copy)}")
        await conn.execute("DELETE FROM lazarus_meta.resurrections WHERE target_table = $1", copy)
        await conn.execute(f"CREATE TABLE resurrected.{_qi(copy)} AS SELECT * FROM resurrected.{_qi(original)}")
        await conn.execute(f"ALTER TABLE resurrected.{_qi(copy)} OWNER TO lazarus_ingestor")
        await conn.execute(f"GRANT SELECT ON resurrected.{_qi(copy)} TO lazarus_readonly")
        rid = await conn.fetchval(
            """
            INSERT INTO lazarus_meta.resurrections
              (source_filename, source_sha256, target_table, encoding, encoding_source,
               byte_map, field_list, raw_header_bytes)
            SELECT source_filename || $2, source_sha256, $3, encoding, encoding_source,
                   byte_map, field_list, raw_header_bytes
              FROM lazarus_meta.resurrections WHERE id = $1
            RETURNING id
            """,
            orig["id"], LABEL, copy,
        )
        before = await conn.fetchval(
            f"SELECT {_qi(TAMPER_COLUMN)} FROM resurrected.{_qi(copy)} WHERE _lazarus_row = $1", TAMPER_ROW)
        after = await conn.fetchval(
            f"UPDATE resurrected.{_qi(copy)} SET {_qi(TAMPER_COLUMN)} = {_qi(TAMPER_COLUMN)} || ' (tampered)' "
            f"WHERE _lazarus_row = $1 RETURNING {_qi(TAMPER_COLUMN)}",
            TAMPER_ROW,
        )
    return {
        "original_table": original,
        "tampered_table": copy,
        "resurrection_id": str(rid),
        "row": TAMPER_ROW,
        "column": TAMPER_COLUMN,
        "before": before,
        "after": after,
    }


async def main() -> int:
    if os.environ.get("DEMO_TAMPER") != "1":
        print("demo_tamper: refusing to run. This dev/demo script changes data in a copied table; "
              "set DEMO_TAMPER=1 to confirm.", file=sys.stderr)
        return 2
    dsn = os.environ.get("SUPERUSER_DATABASE_URL")
    if not dsn:
        print("demo_tamper: SUPERUSER_DATABASE_URL is not set.", file=sys.stderr)
        return 2
    sample_dir = Path(os.environ.get("SAMPLE_DATA_DIR") or Path(__file__).resolve().parents[2] / "sample-data")
    conn = await asyncpg.connect(dsn)
    try:
        result = await make_tampered_copy(conn, sample_dir)
    finally:
        await conn.close()
    print(f"Tampered copy resurrected.{result['tampered_table']} (original resurrected.{result['original_table']} untouched)")
    print(f"  changed _lazarus_row={result['row']} column={result['column']}: {result['before']!r} -> {result['after']!r}")
    print(f"  re-verify it: open the Ghost Diff page for resurrection {result['resurrection_id']}")
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
