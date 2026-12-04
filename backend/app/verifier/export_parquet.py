"""
backend/app/verifier/export_parquet.py

Verified Parquet export: GET /api/resurrections/{id}/export.parquet.

The same checks as the verified SQL export (export_sql.verified_table): the
latest certificate is verified for these bytes, the audit chain is intact, and
the table as it is now still matches the certificate's checksum. The table is
read as lazarus_readonly, in _lazarus_row order, with _lazarus_row and
_lazarus_deleted.

Exact types, never rounded:
  N / F -> decimal128 (decimal256 above 38 digits) with the declared length and
           decimals when every value has that scale, else the values' own
           common scale. A column whose values carry different scales (Postgres
           NUMERIC keeps each value's scale, and the canonical checksum counts
           it) is written as its exact decimal text, and the file metadata says so.
  D -> date32, L -> bool, C and M -> string; a column kept as text (fallback) -> string.

File metadata (key-value, "lazarus." keys): source file, SHA-256, encoding and
provenance, table checksum, record count, certificate, Lazarus version. The
file is not signed. Two exports of the same resurrection are byte-identical.
"""
from __future__ import annotations

import datetime as _dt
import decimal
import io
import json
from typing import Any

import pyarrow as pa
import pyarrow.parquet as pq

from ..tools.catalog import provenance_of, sidecars_of
from ..tools.context import ToolContext
from ..version import VERSION
from .export_sql import NotVerified, verified_table

NOTE = ("Lazarus DB verified Parquet export. Hash-based verification; this file is not signed. "
        "Recompute the canonical checksum (docs/canonical-form.md) over the rows to confirm lazarus.table_checksum.")
DECIMAL_TEXT = "decimal-text"


def _scale(d: decimal.Decimal) -> int:
    return max(0, -d.as_tuple().exponent)


def _digits(d: decimal.Decimal, scale: int) -> int:
    q = d.quantize(decimal.Decimal(1).scaleb(-scale), context=decimal.Context(prec=200))
    return max(len(q.as_tuple().digits), scale + 1)


def decimal_type(field: dict[str, Any], values: list[Any]) -> tuple[pa.DataType, str]:
    """(arrow type, label) for an N/F column; decimal text when the scales differ or the precision is too large."""
    present = [v for v in values if v is not None]
    scales = {_scale(v) for v in present}
    declared_scale = int(field.get("decimal_count") or 0)
    if len(scales) > 1:
        return pa.string(), DECIMAL_TEXT
    scale = scales.pop() if scales else declared_scale
    need = max([_digits(v, scale) for v in present], default=1)
    precision = max(need, scale + 1)
    length = int(field.get("length") or 0)
    if scale == declared_scale and precision < length <= 38:
        precision = length  # the declared N(length, decimals), when it holds every value
    if precision <= 38:
        return pa.decimal128(precision, scale), f"decimal128({precision},{scale})"
    if precision <= 76:
        return pa.decimal256(precision, scale), f"decimal256({precision},{scale})"
    return pa.string(), DECIMAL_TEXT


def _arrow_columns(fields: list[dict[str, Any]], rows: list[dict[str, Any]]) -> tuple[list[pa.Field], list[pa.Array], dict[str, str]]:
    arrow_fields: list[pa.Field] = []
    arrays: list[pa.Array] = []
    labels: dict[str, str] = {}
    for f in fields:
        name = f["column_name"]
        values = [r[name] for r in rows]
        ftype = f["type"]
        if f.get("fallback"):
            typ, label = pa.string(), "string (kept as text)"
        elif ftype in ("N", "F"):
            typ, label = decimal_type(f, values)
            if label == DECIMAL_TEXT:
                values = [None if v is None else format(v, "f") for v in values]
            else:
                scale = typ.scale
                values = [None if v is None else v.quantize(decimal.Decimal(1).scaleb(-scale),
                                                            context=decimal.Context(prec=200)) for v in values]
        elif ftype == "D":
            typ, label = pa.date32(), "date32"
        elif ftype == "L":
            typ, label = pa.bool_(), "bool"
        else:  # C, M
            typ, label = pa.string(), "string"
        arrow_fields.append(pa.field(name, typ, nullable=True))
        arrays.append(pa.array(values, type=typ))
        labels[name] = label
    arrow_fields += [pa.field("_lazarus_row", pa.int32(), nullable=False), pa.field("_lazarus_deleted", pa.bool_(), nullable=False)]
    arrays += [pa.array([r["_lazarus_row"] for r in rows], type=pa.int32()),
               pa.array([r["_lazarus_deleted"] for r in rows], type=pa.bool_())]
    labels["_lazarus_row"], labels["_lazarus_deleted"] = "int32", "bool"
    return arrow_fields, arrays, labels


async def export_parquet(ctx: ToolContext, resurrection_id: str) -> tuple[str, bytes]:
    """(filename, Parquet bytes). Raises NotFound, or NotVerified with the reason."""
    v = await verified_table(ctx, resurrection_id)
    row, cert = v.row, v.cert
    fields_arrow, arrays, labels = _arrow_columns(v.fields, v.readback)
    metadata = {
        "lazarus.source_filename": row["source_filename"],
        "lazarus.source_sha256": row["source_sha256"],
        "lazarus.encoding": row["encoding"],
        "lazarus.encoding_source": row["encoding_source"],
        "lazarus.provenance": json.dumps(provenance_of(row), sort_keys=True),
        "lazarus.sidecars": json.dumps(sidecars_of(row), sort_keys=True),
        "lazarus.table": f"resurrected.{row['target_table']}",
        "lazarus.table_checksum": v.checksum,
        "lazarus.record_count": str(cert["loaded_record_count"]),
        "lazarus.certificate_id": str(cert["id"]),
        "lazarus.certificate_seq": str(cert["seq"]),
        "lazarus.resurrected_at": row["created_at"].astimezone(_dt.timezone.utc).isoformat(),
        "lazarus.version": VERSION,
        "lazarus.column_types": json.dumps(labels),
        "lazarus.signed": "false",
        "lazarus.note": NOTE,
    }
    schema = pa.schema(fields_arrow, metadata=metadata)
    table = pa.Table.from_arrays(arrays, schema=schema)
    buf = io.BytesIO()
    # Fixed settings and no timestamps, so the same table always gives the same bytes.
    pq.write_table(table, buf, compression="zstd", compression_level=3, use_dictionary=True,
                   write_statistics=True, row_group_size=max(1, len(v.readback)), store_schema=True)
    if buf.tell() == 0:
        raise NotVerified("The Parquet file could not be written")
    return f"{row['target_table']}-verified.parquet", buf.getvalue()


def records_from_parquet(data: bytes) -> tuple[list[dict[str, Any]], list[str], dict[str, str]]:
    """(records, data column names, metadata) read back from an export, typed as Lazarus loaded them."""
    table = pq.read_table(io.BytesIO(data))
    meta = {k.decode(): v.decode() for k, v in (table.schema.metadata or {}).items()}
    labels = json.loads(meta["lazarus.column_types"])
    names = [n for n in table.column_names if n not in ("_lazarus_row", "_lazarus_deleted")]
    rows = table.to_pylist()
    for r in rows:
        for n in names:
            if labels[n] == DECIMAL_TEXT and r[n] is not None:
                r[n] = decimal.Decimal(r[n])
    return rows, names, meta
