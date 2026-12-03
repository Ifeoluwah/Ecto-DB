"""
Census ALAND (numeric land area) is never redacted, even where a value happens
to pass the NHS Modulus 11 check (Val Verde County was shown as [REDACTED:NHS]).
"""
from __future__ import annotations

import hashlib

import httpx

from app.privacy.pii import nhs_checksum_ok
from app.tools.guarded_query import guarded_query
from tests.tools.conftest import SAMPLE_DATA, ctx, pools  # noqa: F401


async def test_census_aland_never_redacted(ctx) -> None:  # noqa: F811
    from app.demo.router import find_verified
    from app.main import app
    sha = hashlib.sha256((SAMPLE_DATA / "tl_2019_us_county.dbf").read_bytes()).hexdigest()
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test", timeout=300) as c:
        found = await find_verified(ctx.readonly_pool, sha)
        if found is None:
            await c.post("/api/demo/resurrect", params={"name": "census"})
            found = await find_verified(ctx.readonly_pool, sha)
        table = found["table_name"]
        async with ctx.readonly_pool.acquire() as conn:
            rows = await conn.fetch(f'SELECT _lazarus_row, namelsad, aland FROM resurrected."{table}"')
        # The values that would trip the NHS detector: 10 digits passing Modulus 11
        tripping = [r for r in rows if nhs_checksum_ok(str(r["aland"]))]
        assert any(r["namelsad"] == "Val Verde County" for r in tripping)

        # Séance / MCP path: guarded_query rows
        ids = ", ".join(str(r["_lazarus_row"]) for r in tripping[:200])
        result = await guarded_query(
            ctx, f'SELECT namelsad, aland FROM "{table}" WHERE _lazarus_row IN ({ids}) ORDER BY _lazarus_row')
        shown = result["legacy"]["untrusted_legacy_data"]["content"]["rows"]
        expected = {r["namelsad"]: str(r["aland"]) for r in tripping[:200]}
        assert {name: str(aland) for name, aland in shown} == expected
        assert all("REDACTED" not in str(aland) for _, aland in shown)

        # Ghost Diff path: raw text and typed value of Val Verde's ALAND
        val_verde = next(r for r in tripping if r["namelsad"] == "Val Verde County")
        rid = found["resurrection_id"]
        ghost = (await c.get(f"/api/resurrections/{rid}/ghost", params={"row": val_verde["_lazarus_row"], "limit": 1})).json()
        aland = next(f for f in ghost["records"][0]["fields"] if f["field"] == "ALAND")
        assert aland["typed"] == str(val_verde["aland"])
        assert aland["raw_text"].strip() == str(val_verde["aland"])
        assert aland["pii_withheld"] is False and aland["raw_hex"] is not None
