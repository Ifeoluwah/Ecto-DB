"""
Verified Parquet export: GET /api/resurrections/{id}/export.parquet.
The proof test reads each exported file back with pyarrow and recomputes the
canonical checksum: it must equal the certificate's table checksum.
"""
from __future__ import annotations

import io
import json

import asyncpg
import httpx
import pyarrow as pa
import pyarrow.parquet as pq
import pytest

from app.demo.ratelimit import RateLimiter
from app.verifier import router as verifier_router
from app.verifier.export_parquet import DECIMAL_TEXT, decimal_type, records_from_parquet
from app.verifier.verify import canonical_checksum
from app.version import VERSION
from tests.helpers.dbf_writer import make_dbf
from tests.tools.conftest import SAMPLE_DATA, pools  # noqa: F401
from tests.verifier.test_export_sql import resurrected  # noqa: F401


@pytest.fixture(autouse=True)
def roomy_limiter(monkeypatch):
    monkeypatch.setattr(verifier_router, "export_limiter", RateLimiter(1000, 60))


def client() -> httpx.AsyncClient:
    from app.main import app
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test", timeout=180)


async def export(rid: str) -> httpx.Response:
    async with client() as c:
        return await c.get(f"/api/resurrections/{rid}/export.parquet")


@pytest.mark.parametrize("rel", ["tl_2019_us_county.dbf", "ne_10m_admin_0_countries.dbf", "graveyard/Scheduled_Monuments.dbf"])
async def test_proof_the_parquet_checksum_equals_the_certificate(resurrected, rel):  # noqa: F811
    path = SAMPLE_DATA / rel
    if not path.is_file():
        pytest.skip("sample-data not mounted")
    body = await resurrected(path.read_bytes(), "pbt_parquet_" + path.name)
    rid = str(body["resurrection_id"])
    r = await export(rid)
    assert r.status_code == 200, r.text
    assert r.headers["content-type"] == "application/vnd.apache.parquet"
    assert r.headers["content-disposition"] == f'attachment; filename="{body["table_name"]}-verified.parquet"'
    rows, names, meta = records_from_parquet(r.content)
    assert canonical_checksum(rows, names) == body["verification"]["table_checksum"] == meta["lazarus.table_checksum"]
    assert [x["_lazarus_row"] for x in rows] == list(range(1, len(rows) + 1))
    assert meta["lazarus.record_count"] == str(body["row_count"]) == str(len(rows))
    assert meta["lazarus.source_sha256"] and meta["lazarus.signed"] == "false" and meta["lazarus.version"] == VERSION
    assert meta["lazarus.certificate_id"] == str(body["certificate_id"])
    assert "not signed" in meta["lazarus.note"] and "signed" not in meta["lazarus.note"].replace("not signed", "")
    # Exact types: one per .dbf type, nothing rounded or widened to float.
    schema = pq.read_schema(io.BytesIO(r.content))
    by_field = {f["column_name"]: f for f in body["fields"]}
    for name in names:
        t, f = schema.field(name).type, by_field[name]
        if f["fallback"]:
            assert t == pa.string()
        elif f["type"] in ("N", "F"):
            assert pa.types.is_decimal(t) or json.loads(meta["lazarus.column_types"])[name] == DECIMAL_TEXT
        elif f["type"] == "D":
            assert t == pa.date32()
        elif f["type"] == "L":
            assert t == pa.bool_()
        else:
            assert t == pa.string()
    assert schema.field("_lazarus_row").type == pa.int32() and schema.field("_lazarus_deleted").type == pa.bool_()
    # Deterministic: the same bytes twice.
    assert (await export(rid)).content == r.content


async def test_types_on_a_hand_built_file(resurrected):  # noqa: F811
    data = make_dbf(
        fields=[{"name": "NAME", "type": "C", "length": 8}, {"name": "COST", "type": "N", "length": 8, "decimal_count": 2},
                {"name": "BORN", "type": "D", "length": 8}, {"name": "LIVE", "type": "L", "length": 1}],
        records=[{"NAME": "Ada", "COST": "   12.50", "BORN": "18151210", "LIVE": "F"},
                 {"NAME": "Bede", "COST": "", "BORN": "", "LIVE": "?"}],
        deleted_flags=[False, True],
    )
    body = await resurrected(data, "pbt_parquet_types.dbf")
    r = await export(str(body["resurrection_id"]))
    schema = pq.read_schema(io.BytesIO(r.content))
    assert schema.field("cost").type == pa.decimal128(8, 2)  # the declared N(8,2)
    assert schema.field("born").type == pa.date32() and schema.field("live").type == pa.bool_()
    rows, names, _ = records_from_parquet(r.content)
    assert [str(x["cost"]) for x in rows] == ["12.50", "None"] and rows[1]["_lazarus_deleted"] is True
    assert canonical_checksum(rows, names) == body["verification"]["table_checksum"]


def test_mixed_scales_are_kept_as_exact_text():
    import decimal
    f = {"type": "F", "length": 19, "decimal_count": 11}
    t, label = decimal_type(f, [decimal.Decimal("0.214314221291"), decimal.Decimal("1.5")])
    assert (t, label) == (pa.string(), DECIMAL_TEXT)
    t, label = decimal_type(f, [decimal.Decimal("1.00000000000"), None])
    assert t == pa.decimal128(19, 11)
    t, _ = decimal_type({"type": "N", "length": 4, "decimal_count": 0}, [decimal.Decimal("4E+4")])
    assert t == pa.decimal128(5, 0)  # the value needs 5 digits; never truncated to the declared 4


async def test_refused_unless_verified_and_unchanged(resurrected, superuser_dsn):  # noqa: F811
    data = make_dbf(fields=[{"name": "NAME", "type": "C", "length": 8}], records=[{"NAME": "Ada"}, {"NAME": "Bede"}])
    body = await resurrected(data, "pbt_parquet_tamper.dbf")
    rid = str(body["resurrection_id"])
    assert (await export(rid)).status_code == 200
    su = await asyncpg.connect(superuser_dsn)
    try:
        await su.execute(f'UPDATE resurrected."{body["table_name"]}" SET name = \'Eve\' WHERE _lazarus_row = 2')
    finally:
        await su.close()
    r = await export(rid)
    assert r.status_code == 409 and "no longer matches" in r.json()["detail"]
    async with client() as c:
        assert (await c.get("/api/resurrections/00000000-0000-0000-0000-000000000000/export.parquet")).status_code == 404


async def test_rate_limited(resurrected, monkeypatch):  # noqa: F811
    body = await resurrected(make_dbf(fields=[{"name": "A", "type": "C", "length": 2}], records=[{"A": "x"}]), "pbt_parquet_rate.dbf")
    monkeypatch.setattr(verifier_router, "export_limiter", RateLimiter(1, 60))
    assert (await export(str(body["resurrection_id"]))).status_code == 200
    assert (await export(str(body["resurrection_id"]))).status_code == 429
