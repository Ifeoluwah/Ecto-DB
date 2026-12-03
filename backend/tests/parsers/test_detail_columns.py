"""GET /api/resurrections/{id} reports the table's actual Postgres column types."""
from __future__ import annotations

import httpx

from tests.helpers.dbf_writer import make_dbf
from tests.tools.conftest import ctx, loaded, pools  # noqa: F401


async def test_detail_lists_actual_column_types(ctx, loaded) -> None:  # noqa: F811
    lr = await loaded(make_dbf(
        fields=[
            {"name": "NAME", "type": "C", "length": 10},
            {"name": "AMOUNT", "type": "N", "length": 6, "decimal_count": 2},
            {"name": "CODE", "type": "N", "length": 4},
            {"name": "BORN", "type": "D", "length": 8},
            {"name": "OK", "type": "L", "length": 1},
        ],
        records=[{"NAME": "a", "AMOUNT": "  1.50", "CODE": "  x1", "BORN": "19990101", "OK": "T"}],
    ))
    from app.main import app
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
        body = (await c.get(f"/api/resurrections/{lr.resurrection_id}")).json()
    assert body["columns"] == [
        {"name": "name", "data_type": "TEXT"},
        {"name": "amount", "data_type": "NUMERIC"},
        {"name": "code", "data_type": "TEXT"},  # a value did not parse as a number: kept as text
        {"name": "born", "data_type": "DATE"},
        {"name": "ok", "data_type": "BOOLEAN"},
        {"name": "_lazarus_row", "data_type": "INTEGER"},
        {"name": "_lazarus_deleted", "data_type": "BOOLEAN"},
    ]
    async with ctx.ingestor_pool.acquire() as conn:
        await conn.execute(f'DROP TABLE resurrected."{lr.table_name}"')
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
        assert (await c.get(f"/api/resurrections/{lr.resurrection_id}")).json()["columns"] is None
