"""
backend/app/tools/resurrect.py

resurrect_and_verify(path): the one tool that writes, and only through the
spec 02 pipeline, from .dbf files inside the configured sample-data directory
(spec 04 R4.4).
"""
from __future__ import annotations

from pathlib import Path
from typing import Any

from ..parsers.pipeline import MAX_UPLOAD_BYTES, PipelineError, resurrect_bytes
from .context import ToolContext, ToolError


def resolve_sample_path(base_dir: Path, path: str) -> Path:
    """Resolve `path` (relative to base_dir, or absolute) to a .dbf file inside base_dir."""
    if not path or not str(path).strip():
        raise ToolError("A path to a .dbf file under sample-data/ is required")
    base = Path(base_dir).resolve()
    candidate = Path(str(path).strip())
    if not candidate.is_absolute():
        # Accept "sample-data/x.dbf" as well as "x.dbf".
        parts = candidate.parts
        if parts and parts[0] == "sample-data":
            candidate = Path(*parts[1:]) if len(parts) > 1 else Path(".")
        candidate = base / candidate
    try:
        real = candidate.resolve(strict=True)
    except (FileNotFoundError, OSError):
        raise ToolError(f"File not found under sample-data/: {path}") from None
    if not real.is_relative_to(base):
        raise ToolError("Only files inside sample-data/ can be resurrected")
    if real.suffix.lower() != ".dbf":
        raise ToolError("Only .dbf files can be resurrected")
    if not real.is_file():
        raise ToolError(f"Not a regular file: {path}")
    if real.stat().st_size > MAX_UPLOAD_BYTES:
        raise ToolError("File exceeds 50 MB limit")
    return real


async def resurrect_and_verify(ctx: ToolContext, path: str) -> dict[str, Any]:
    """Run parse, normalise, load and verify on a sample-data file; return the certificate summary."""
    real = resolve_sample_path(ctx.sample_data_dir, path)
    try:
        body = await resurrect_bytes(
            real.read_bytes(), real.name, None, ctx.ingestor_pool, ctx.readonly_pool
        )
    except PipelineError as exc:
        raise ToolError(f"Resurrection failed ({exc.status}): {exc.detail}") from None
    v = body["verification"]
    return {
        "resurrection_id": str(body["resurrection_id"]),
        "table": body["table_name"],
        "source_file": f"sample-data/{real.relative_to(Path(ctx.sample_data_dir).resolve()).as_posix()}",
        "row_count": body["row_count"],
        "encoding": body["encoding"],
        "encoding_source": body["encoding_source"],
        "verification": {
            "record_count_ok": v["record_count_ok"],
            "checksum_ok": v["checksum_ok"],
            "round_trip_ok": v["round_trip_ok"],
            "round_trip_verified": v["round_trip_verified"],
            "source_checksum": v["source_checksum"],
            "table_checksum": v["table_checksum"],
        },
        "certificate_id": str(body["certificate_id"]) if body["certificate_id"] else None,
        "property_test_example_count": body["property_tests"]["example_count"],
    }
