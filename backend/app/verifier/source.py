"""
backend/app/verifier/source.py

Stored source files (spec 06 R1): backfill of sample files at startup, and
loading a resurrection's source for re-checking (proof, naive simulation,
re-verify). Re-parsing uses the resurrection's own encoding, so the values are
exactly the ones that were loaded.
"""
from __future__ import annotations

import hashlib
import logging
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from ..parsers.dbf import ParseResult, parse_dbf
from ..parsers.normalise import NormalisedResult, normalise
from ..tools.catalog import resurrection_row, sidecars_of
from ..tools.context import ToolContext, ToolError

logger = logging.getLogger(__name__)


class SourceMissing(ToolError):
    """The resurrection's source file is not stored (resurrected before spec 06)."""


@dataclass
class Source:
    row: Any                    # lazarus_meta.resurrections row
    data: bytes
    parse: ParseResult
    normalised: NormalisedResult
    memo: bytes | None = None   # the .dbt memo sidecar (spec 11 Task D)


async def load_source(ctx: ToolContext, resurrection_id: str) -> Source:
    """The resurrection row plus its stored source, re-parsed and normalised. Raises NotFound / SourceMissing."""
    row = await resurrection_row(ctx, resurrection_id)
    async with ctx.readonly_pool.acquire() as conn:
        data = await conn.fetchval(
            "SELECT bytes FROM lazarus_meta.source_files WHERE sha256 = $1", row["source_sha256"]
        )
    if data is None:
        raise SourceMissing(
            f"The source file of resurrection {resurrection_id} is not stored; it was resurrected "
            "before source files were kept. Resurrect it again to enable this check."
        )
    data = bytes(data)
    memo = await stored_memo(ctx, row)
    parse = parse_dbf(data, encoding_override=row["encoding"], memo=memo)
    return Source(row=row, data=data, parse=parse, normalised=normalise(parse), memo=memo)


async def stored_memo(ctx: ToolContext, row: Any) -> bytes | None:
    """The .dbt kept with this resurrection's source (spec 11 Task D), or None."""
    dbt = next((s for s in sidecars_of(row) if s.get("kind") == "dbt"), None)
    if dbt is None:
        return None
    async with ctx.readonly_pool.acquire() as conn:
        data = await conn.fetchval("SELECT bytes FROM lazarus_meta.sidecar_files WHERE sha256 = $1", dbt["sha256"])
    if data is None:
        raise SourceMissing(f"The .dbt memo file of resurrection {row['id']} is not stored.")
    return bytes(data)


def sample_files(sample_dir: Path) -> list[Path]:
    base = Path(sample_dir)
    files = [p for p in base.glob("*") if p.suffix.lower() == ".dbf" and p.is_file()]
    graveyard = base / "graveyard"
    if graveyard.is_dir():
        files += [p for p in graveyard.glob("*") if p.suffix.lower() == ".dbf" and p.is_file()]
    return sorted(files)


async def backfill_sample_sources(ctx: ToolContext) -> int:
    """Store sample files whose SHA-256 matches an existing resurrection but has no stored source."""
    stored = 0
    try:
        for path in sample_files(ctx.sample_data_dir):
            data = path.read_bytes()
            sha = hashlib.sha256(data).hexdigest()
            async with ctx.readonly_pool.acquire() as conn:
                needed = await conn.fetchval(
                    """
                    SELECT EXISTS (SELECT 1 FROM lazarus_meta.resurrections WHERE source_sha256 = $1)
                       AND NOT EXISTS (SELECT 1 FROM lazarus_meta.source_files WHERE sha256 = $1)
                    """,
                    sha,
                )
            if not needed:
                continue
            async with ctx.ingestor_pool.acquire() as conn:
                await conn.execute(
                    "INSERT INTO lazarus_meta.source_files (sha256, filename, bytes) VALUES ($1, $2, $3) "
                    "ON CONFLICT (sha256) DO NOTHING",
                    sha, path.name, data,
                )
            stored += 1
            logger.info("Stored source file %s for existing resurrections.", path.name)
    except Exception:
        logger.exception("Source backfill failed")
    return stored
