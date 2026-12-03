"""
Projects: data model, API and audit (spec 10 Task A: R1, R2, R3, R7.1).
"""
from __future__ import annotations

import asyncio

import httpx
import pytest

from app.demo.ratelimit import RateLimiter
from app.projects import router as projects_router
from app.projects import service
from tests.helpers.dbf_writer import make_dbf
from tests.tools.conftest import drop_resurrection, pools  # noqa: F401


@pytest.fixture(autouse=True)
def roomy_limiter(monkeypatch):
    monkeypatch.setattr(projects_router, "limiter", RateLimiter(1000, 60))


def client() -> httpx.AsyncClient:
    from app.main import app
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test", timeout=180)


def parish() -> bytes:
    return make_dbf(
        fields=[{"name": "NAME", "type": "C", "length": 12}, {"name": "CODE", "type": "C", "length": 5}],
        records=[{"NAME": "Ponce", "CODE": "00716"}, {"NAME": "Arecibo", "CODE": "00612"},
                 {"NAME": "Caguas", "CODE": "00725"}],
    )


def ledger() -> bytes:
    data = bytearray(make_dbf(
        fields=[{"name": "ITEM", "type": "C", "length": 8},
                {"name": "COST", "type": "N", "length": 6, "decimal_count": 2}],
        records=[{"ITEM": "Candles", "COST": "  1.50"}, {"ITEM": "Shroud", "COST": "  9.00"}],
    ))
    data[1:4] = bytes([97, 3, 14])  # header date 1997-03-14
    return bytes(data)


def chapel() -> bytes:
    return make_dbf(fields=[{"name": "SAINT", "type": "C", "length": 10}],
                    records=[{"SAINT": "Bede"}, {"SAINT": "Aidan"}, {"SAINT": "Hilda"}, {"SAINT": "Chad"}])


async def cleanup(ip, project_ids: list[str], extra: list[tuple[str, str]] = ()) -> None:
    async with ip.acquire() as conn:
        rows = await conn.fetch(
            "SELECT id::text, target_table FROM lazarus_meta.resurrections WHERE project_id = ANY($1::text[])",
            project_ids,
        )
    for r in rows:
        await drop_resurrection(ip, r["target_table"], r["id"])
    for table, rid in extra:
        await drop_resurrection(ip, table, rid)
    async with ip.acquire() as conn:
        await conn.execute("DELETE FROM lazarus_meta.projects WHERE id = ANY($1::text[])", project_ids)


async def wait_for_tools(c: httpx.AsyncClient, pid: str, seconds: float = 150) -> dict:
    for _ in range(int(seconds / 1.5)):
        body = (await c.get(f"/api/projects/{pid}")).json()
        if body["totals"]["tools_pending"] == 0:
            return body
        await asyncio.sleep(1.5)
    raise AssertionError("real-tool comparison did not finish")


def test_ids_are_unguessable() -> None:
    ids = {service.new_id() for _ in range(2000)}
    assert len(ids) == 2000  # no repeats
    assert all(service.ID_RE.match(i) for i in ids)
    # 22 URL-safe characters from 16 random bytes: 128 bits, far beyond guessing
    assert all(len(i) == 22 for i in ids)
    assert not service.valid_id("../etc") and not service.valid_id("x" * 21) and not service.valid_id("")


async def test_create_project_is_audited(pools) -> None:  # noqa: F811
    ip, rp = pools
    async with client() as c:
        r = await c.post("/api/projects", json={"name": "  Parish   records  "})
        assert r.status_code == 201, r.text
        project = r.json()
        try:
            assert service.valid_id(project["id"]) and project["name"] == "Parish records"
            got = (await c.get(f"/api/projects/{project['id']}")).json()
            assert got["name"] == "Parish records" and got["files"] == []
            assert got["totals"] == {"files": 0, "records": 0, "verified": 0, "tools_altered": None,
                                     "tools_pending": 0, "lazarus_altered": None}
            summary = (await c.get(f"/api/projects/{project['id']}/summary")).json()
            assert summary == {"id": project["id"], "name": "Parish records", "file_count": 0}
            async with rp.acquire() as conn:
                snippet = await conn.fetchval(
                    "SELECT payload_snippet FROM lazarus_audit.security_events "
                    "WHERE event_type = 'project_created' ORDER BY seq DESC LIMIT 1")
                broken = await conn.fetchval("SELECT lazarus_audit.verify_chain('security_events')")
            assert snippet == f"project {project['id']}: Parish records"
            assert broken is None
        finally:
            await cleanup(ip, [project["id"]])


@pytest.mark.parametrize("name", ["", "   ", "x" * 81])
async def test_project_name_is_validated(pools, name) -> None:  # noqa: F811
    async with client() as c:
        r = await c.post("/api/projects", json={"name": name})
    assert r.status_code == 422


@pytest.mark.parametrize("pid", ["nope", "x" * 22, "../../etc/passwd", "a" * 23])
async def test_unknown_or_malformed_ids_are_404(pools, pid) -> None:  # noqa: F811
    async with client() as c:
        for path in (f"/api/projects/{pid}", f"/api/projects/{pid}/summary"):
            assert (await c.get(path)).status_code == 404
        r = await c.post(f"/api/projects/{pid}/files", files=[("files", ("pbt_x.dbf", parish(), "x"))])
        assert r.status_code == 404


async def test_several_files_each_verified_with_correct_totals(pools) -> None:  # noqa: F811
    ip, rp = pools
    extra: list[tuple[str, str]] = []
    async with client() as c:
        pid = (await c.post("/api/projects", json={"name": "pbt project"})).json()["id"]
        try:
            two = await c.post(f"/api/projects/{pid}/files", files=[
                ("files", ("pbt_proj_parish.dbf", parish(), "application/octet-stream")),
                ("files", ("pbt_proj_ledger.dbf", ledger(), "application/octet-stream")),
            ])
            one = await c.post(f"/api/projects/{pid}/files",
                               files=[("files", ("pbt_proj_chapel.dbf", chapel(), "x"))])
            results = two.json()["results"] + one.json()["results"]
            assert [r["status"] for r in results] == ["resurrected"] * 3
            assert all(r["verification"]["round_trip_verified"] for r in results)
            assert [r["row_count"] for r in results] == [3, 2, 4]

            body = await wait_for_tools(c, pid)
            files = body["files"]
            assert [f["filename"] for f in files] == ["pbt_proj_parish.dbf", "pbt_proj_ledger.dbf", "pbt_proj_chapel.dbf"]
            assert [f["records"] for f in files] == [3, 2, 4]
            assert all(f["certificate"]["verified"] and f["certificate"]["records_match"] for f in files)
            assert files[1]["header_date"] == "1997-03-14"
            assert all(f["real_tools_status"] == "ready" and len(f["real_tools"]) == 3 for f in files)
            worst = [max((t["total_altered"] for t in f["real_tools"] if t["status"] == "ok"), default=None)
                     for f in files]
            assert [f["real_tool_total"] for f in files] == worst
            t = body["totals"]
            assert t["files"] == 3 and t["records"] == 9 and t["verified"] == 3
            assert t["tools_altered"] == sum(w or 0 for w in worst)
            assert t["tools_pending"] == 0 and t["lazarus_altered"] == 0
            # The CSV round trip drops the leading zeros of the digit-only codes in parish (3 values)
            assert files[0]["real_tool_total"] >= 3

            # Each file knows its project; the public single-file list does not show them
            detail = (await c.get(f"/api/resurrections/{files[0]['resurrection_id']}")).json()
            assert detail["project_id"] == pid
            listed = {r["id"] for r in (await c.get("/api/resurrections")).json()}
            assert not listed & {f["resurrection_id"] for f in files}

            # The same bytes again: already in this project, nothing new
            again = (await c.post(f"/api/projects/{pid}/files",
                                  files=[("files", ("pbt_proj_parish.dbf", parish(), "x"))])).json()["results"][0]
            assert again["status"] == "already_in_project"
            assert again["resurrection_id"] == files[0]["resurrection_id"]
            assert (await c.get(f"/api/projects/{pid}/summary")).json()["file_count"] == 3

            # Single-file flow unchanged: the same bytes uploaded alone are not deduped against the project
            single = (await c.post("/api/resurrect", files={"file": ("pbt_proj_parish.dbf", parish(), "x")})).json()
            extra.append((single["table_name"], single["resurrection_id"]))
            assert single["already_resurrected"] is False
            assert single["resurrection_id"] not in {f["resurrection_id"] for f in files}
            assert single["resurrection_id"] in {r["id"] for r in (await c.get("/api/resurrections")).json()}
            again_single = (await c.post("/api/resurrect", files={"file": ("pbt_proj_parish.dbf", parish(), "x")})).json()
            assert again_single["already_resurrected"] is True
            assert again_single["resurrection_id"] == single["resurrection_id"]

            async with rp.acquire() as conn:
                added = await conn.fetch(
                    "SELECT payload_snippet FROM lazarus_audit.security_events "
                    "WHERE event_type = 'project_file_added' AND payload_snippet LIKE $1 ORDER BY seq",
                    f"project {pid}:%")
                broken = await conn.fetchval("SELECT lazarus_audit.verify_chain('security_events')")
            assert len(added) == 3 and "pbt_proj_ledger.dbf" in added[1]["payload_snippet"]
            assert "(2 records, verified=true)" in added[1]["payload_snippet"]
            assert broken is None
        finally:
            await cleanup(ip, [pid], extra)


async def test_refusals_limits_and_audit(pools, monkeypatch) -> None:  # noqa: F811
    ip, rp = pools
    monkeypatch.setattr(service, "MAX_FILES", 1)
    async with client() as c:
        pid = (await c.post("/api/projects", json={"name": "pbt limits"})).json()["id"]
        try:
            big = b"\x03" + b"\x00" * (50 * 1024 * 1024)
            res = (await c.post(f"/api/projects/{pid}/files", files=[
                ("files", ("pbt_big.dbf", big, "x")),
                ("files", ("pbt_notes.dbf", b"not a dbf at all", "x")),
                ("files", ("pbt_proj_chapel.dbf", chapel(), "x")),
                ("files", ("pbt_proj_parish.dbf", parish(), "x")),
            ])).json()["results"]
            assert [(r["status"], r.get("http_status")) for r in res] == [
                ("refused", 413), ("refused", 422), ("resurrected", None), ("refused", 409)]
            assert res[0]["detail"] == "File exceeds 50 MB limit"
            assert (await c.get(f"/api/projects/{pid}/summary")).json()["file_count"] == 1
            async with rp.acquire() as conn:
                refused = await conn.fetchval(
                    "SELECT count(*) FROM lazarus_audit.security_events "
                    "WHERE event_type = 'project_file_refused' AND payload_snippet LIKE $1", f"project {pid}:%")
            assert refused == 1  # the parse refusal; size and count limits are checked before the pipeline
        finally:
            await cleanup(ip, [pid])


async def test_project_writes_are_rate_limited(pools, monkeypatch) -> None:  # noqa: F811
    ip, _ = pools
    monkeypatch.setattr(projects_router, "limiter", RateLimiter(2, 60))
    made = []
    async with client() as c:
        try:
            codes = []
            for i in range(3):
                r = await c.post("/api/projects", json={"name": f"pbt rate {i}"})
                codes.append(r.status_code)
                if r.status_code == 201:
                    made.append(r.json()["id"])
            assert codes == [201, 201, 429]
            assert (await c.post(f"/api/projects/{made[0]}/files",
                                 files=[("files", ("pbt_proj_chapel.dbf", chapel(), "x"))])).status_code == 429
            assert (await c.get(f"/api/projects/{made[0]}")).status_code == 200  # reads are not limited
        finally:
            await cleanup(ip, made)


async def test_no_delete_routes() -> None:
    from app.main import app
    for route in app.routes:
        if getattr(route, "path", "").startswith("/api/projects"):
            assert "DELETE" not in route.methods and "PUT" not in route.methods and "PATCH" not in route.methods


def test_header_date_from_the_byte_map() -> None:
    bm = [{"name": "last_update_yy", "value_repr": "97"}, {"name": "last_update_mm", "value_repr": "3"},
          {"name": "last_update_dd", "value_repr": "14"}]
    assert service.header_date(bm) == "1997-03-14"
    assert service.header_date([{"name": "last_update_yy", "value_repr": "97"}]) is None
    feb31 = [{"name": "last_update_yy", "value_repr": "97"}, {"name": "last_update_mm", "value_repr": "2"},
             {"name": "last_update_dd", "value_repr": "31"}]
    assert service.header_date(feb31) is None  # an impossible header date is not invented
