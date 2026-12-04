"""
backend/app/parsers/pipeline.py

The spec 02 resurrection pipeline (parse, normalise, load, verify), shared by
POST /api/resurrect and the resurrect_and_verify tool.
"""
from __future__ import annotations

import logging
from typing import Any

from ..config import settings
from ..ingest.cpg import check_pair, parse_cpg
from ..ingest.limits import DBF_MAX_BYTES, DBT_MAX_BYTES
from ..ingest.security import IngestRejected, record_rejection
from .dbf import ParseError, UnsupportedDialectError, parse_dbf
from .loader import Sidecar, load
from .normalise import normalise
from ..verifier.verify import verify

logger = logging.getLogger(__name__)

MAX_UPLOAD_BYTES = DBF_MAX_BYTES  # 50 MB (app/ingest/limits.py)


def _is_memo_refusal(message: str) -> bool:
    return any(k in message for k in (".dbt", "memo pointer", "memo at offset", "memo byte", "dBASE IV", "FoxPro", "memo files"))


class PipelineError(Exception):
    """A pipeline failure with the HTTP status and detail the API returns."""

    def __init__(self, status: int, detail: str, reasons: list[str] | None = None) -> None:
        super().__init__(detail)
        self.status = status
        self.detail = detail
        self.reasons = reasons  # set when Lazarus refused the file (unsupported dialect)


async def resurrect_bytes(
    data: bytes,
    filename: str,
    encoding: str | None,
    ingestor_pool: Any,
    readonly_pool: Any,
    project_id: str | None = None,
    cpg: tuple[str, bytes] | None = None,
    provenance: dict[str, Any] | None = None,
    dbt: tuple[str, bytes] | None = None,
) -> dict[str, Any]:
    """Run the full pipeline on raw DBF bytes and return the API response body.

    project_id (spec 10) puts the resurrection in a project; cpg (spec 11) is a
    (filename, bytes) .cpg sidecar; provenance records where the bytes came from.
    Everything else is exactly the single-file pipeline.
    """
    if len(data) > MAX_UPLOAD_BYTES:
        raise PipelineError(413, "File exceeds 50 MB limit")

    sidecars: list[Sidecar] = []
    declared: str | None = None
    if cpg is not None:
        if not settings.ingest_cpg:
            raise PipelineError(403, ".cpg sidecars are turned off on this server (INGEST_CPG)")
        cpg_name, cpg_bytes = cpg
        try:
            check_pair(filename, cpg_name, ".cpg")
            declared = parse_cpg(cpg_bytes, cpg_name)
        except IngestRejected as exc:
            await record_rejection(ingestor_pool, exc)
            raise PipelineError(exc.status, exc.reason) from None
        # Precedence: a user override outranks the .cpg; the .cpg is still kept and listed.
        sidecars.append(Sidecar("cpg", cpg_name, cpg_bytes, used=not encoding, declares=declared))
    memo: bytes | None = None
    if dbt is not None:
        if not settings.ingest_memo_dbt:
            raise PipelineError(403, ".dbt memo files are turned off on this server (INGEST_MEMO_DBT)")
        dbt_name, dbt_bytes = dbt
        try:
            if dbt_name.casefold().endswith(".fpt"):
                raise IngestRejected(422, "FoxPro .fpt memo files are not supported; Lazarus reads only dBASE III .dbt memo files",
                                     "fpt_not_supported", len(dbt_bytes), f"upload:{dbt_name}")
            check_pair(filename, dbt_name, ".dbt")
            if len(dbt_bytes) > DBT_MAX_BYTES:
                raise IngestRejected(413, f"The .dbt exceeds the {DBT_MAX_BYTES // (1024 * 1024)} MB limit",
                                     "dbt_oversized", len(dbt_bytes), f"upload:{dbt_name}")
        except IngestRejected as exc:
            await record_rejection(ingestor_pool, exc)
            raise PipelineError(exc.status, exc.reason) from None
        memo = dbt_bytes
        sidecars.append(Sidecar("dbt", dbt_name, dbt_bytes))

    try:
        parse_result = parse_dbf(data, encoding_override=encoding or None, declared_encoding=declared, memo=memo)
    except UnsupportedDialectError as exc:
        # MemoFieldError or UnsupportedFieldTypeError: refused, with one reason per field.
        raise PipelineError(422, f"{type(exc).__name__}: {exc}", reasons=exc.reasons) from None
    except (ParseError, ValueError) as exc:
        if memo is not None and _is_memo_refusal(str(exc)):
            # A broken or hostile memo file: refused, and recorded (never its contents).
            await record_rejection(ingestor_pool, IngestRejected(
                422, str(exc), "dbt_refused", len(memo), f"upload:{dbt[0] if dbt else ''}"))
        raise PipelineError(422, str(exc)) from None

    try:
        normalised = normalise(parse_result)
    except (ParseError, ValueError) as exc:
        raise PipelineError(422, str(exc)) from None

    try:
        load_result = await load(
            normalised, parse_result, filename, data, ingestor_pool,
            project_id=project_id, sidecars=sidecars, provenance=provenance,
        )
    except Exception as exc:
        logger.exception("Load failed")
        raise PipelineError(500, f"Load error: {exc}") from None

    try:
        result = await verify(load_result, parse_result, normalised, ingestor_pool, readonly_pool)
    except Exception as exc:
        logger.exception("Verify failed")
        raise PipelineError(500, f"Verify error: {exc}") from None

    fields_out = [
        {
            "name": nf.name,
            "column_name": nf.column_name,
            "type": nf.type,
            "length": nf.length,
            "decimal_count": nf.decimal_count,
            "fallback": nf.fallback,
        }
        for nf in normalised.fields
    ]
    byte_map_out = [
        {"offset": s.offset, "length": s.length, "name": s.name, "value_repr": s.value_repr}
        for s in parse_result.byte_map
    ]
    return {
        "resurrection_id": load_result.resurrection_id,
        "table_name": load_result.table_name,
        "row_count": load_result.row_count_loaded,
        "encoding": parse_result.encoding,
        "encoding_source": parse_result.encoding_source,
        "sidecars": [s.listing() for s in sidecars],
        "provenance": provenance,
        "fields": fields_out,
        "byte_map": byte_map_out,
        "warnings": parse_result.warnings,
        "verification": {
            "record_count_ok": result.record_count_ok,
            "checksum_ok": result.checksum_ok,
            "round_trip_ok": result.round_trip_ok,
            "round_trip_verified": (
                result.record_count_ok and result.checksum_ok and result.round_trip_ok
            ),
            "source_checksum": result.source_checksum,
            "table_checksum": result.table_checksum,
            "verification_detail": result.verification_detail,
            "checks": result.checks,
        },
        "certificate_id": result.certificate_id,
        "property_tests": {
            "example_count": result.pbt_examples,
            "profile": result.pbt_profile,
            "last_run": result.pbt_last_run,
        },
    }
