"""
Spec 11 Task E: zip -> project. A 3-file happy path (with .cpg and .dbt sidecars
and ignored entries), then every refusal: zip slip, absolute paths, drive
letters, zip bombs (ratio, total, and a lying header caught while streaming),
nested archives, encrypted entries, symlinks, too many files, duplicate and
over-long names, oversize and non-zip uploads, the flag, and the temp directory
being removed even on failure. A refused zip creates no project.
"""
from __future__ import annotations

import io
import json
import os
import struct
import zipfile

import httpx
import pytest

from app.config import settings
from app.ingest import limits, zipsafe
from app.projects import router as projects_router
from app.demo.ratelimit import RateLimiter
from tests.helpers.dbf_writer import make_dbf
from tests.ingest.test_dbt import memo_pair
from tests.projects.test_projects import cleanup
from tests.tools.conftest import pools  # noqa: F401


@pytest.fixture(autouse=True)
def roomy_limiter(monkeypatch):
    monkeypatch.setattr(projects_router, "limiter", RateLimiter(1000, 60))


def client() -> httpx.AsyncClient:
    from app.main import app
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test", timeout=180)


def parish(encoding="cp437", lang=0x00) -> bytes:
    return make_dbf(fields=[{"name": "NAME", "type": "C", "length": 12}],
                    records=[{"NAME": "Düsseldorf"}, {"NAME": "Köln"}], encoding=encoding, lang_driver_byte=lang)


def ledger() -> bytes:
    return make_dbf(fields=[{"name": "ITEM", "type": "C", "length": 8}, {"name": "COST", "type": "N", "length": 6, "decimal_count": 2}],
                    records=[{"ITEM": "Candles", "COST": "  1.50"}, {"ITEM": "Shroud", "COST": "  9.00"}])


def make_zip(entries: list[tuple[str, bytes] | zipfile.ZipInfo | tuple[zipfile.ZipInfo, bytes]], method=zipfile.ZIP_DEFLATED) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=method) as zf:
        for e in entries:
            if isinstance(e, tuple) and isinstance(e[0], zipfile.ZipInfo):
                zf.writestr(e[0], e[1])
            else:
                zf.writestr(e[0], e[1])
    return buf.getvalue()


def set_encrypted_flag(data: bytes) -> bytes:
    """Mark every entry encrypted (bit 0 of the general purpose flags) in local and central headers."""
    b = bytearray(data)
    i = 0
    while (i := b.find(b"PK\x03\x04", i)) != -1:
        struct.pack_into("<H", b, i + 6, struct.unpack_from("<H", b, i + 6)[0] | 1)
        i += 4
    i = 0
    while (i := b.find(b"PK\x01\x02", i)) != -1:
        struct.pack_into("<H", b, i + 8, struct.unpack_from("<H", b, i + 8)[0] | 1)
        i += 4
    return bytes(b)


async def project_count(rp) -> int:
    async with rp.acquire() as conn:
        return await conn.fetchval("SELECT count(*) FROM lazarus_meta.projects")


async def last_event(rp) -> dict:
    async with rp.acquire() as conn:
        row = await conn.fetchrow("SELECT payload_snippet, blocked_reason FROM lazarus_audit.security_events "
                                  "WHERE event_type = 'ingest_rejected' ORDER BY seq DESC LIMIT 1")
    return {**json.loads(row["payload_snippet"]), "reason": row["blocked_reason"]}


async def post_zip(data: bytes, name="pbt_zip_archive.zip"):
    async with client() as c:
        return await c.post("/api/projects/import-zip", files={"file": (name, data, "application/zip")})


# --- happy path ----------------------------------------------------------------------

async def test_three_files_become_a_verified_project(pools):
    ip, rp = pools
    vestry_dbf, vestry_dbt = memo_pair()
    data = make_zip([
        ("parish/PBT_ZIP_PARISH.DBF", parish()),
        ("parish/pbt_zip_parish.cpg", b"437"),
        ("pbt_zip_ledger.dbf", ledger()),
        ("pbt_zip_vestry.dbf", vestry_dbf),
        ("pbt_zip_vestry.dbt", vestry_dbt),
        ("README.txt", b"hello"),
        ("orphan.cpg", b"1252"),
        ("docs/", b""),
    ])
    r = await post_zip(data, "Parish archive (1).zip")
    assert r.status_code == 201, r.text
    body = r.json()
    pid = body["project_id"]
    try:
        assert body["name"] == "Parish archive (1)"
        assert (body["files"], body["verified"], body["summary"]) == (3, 3, "3 of 3 verified")
        by_name = {x["filename"]: x for x in body["results"]}
        assert set(by_name) == {"PBT_ZIP_PARISH.DBF", "pbt_zip_ledger.dbf", "pbt_zip_vestry.dbf"}
        assert by_name["PBT_ZIP_PARISH.DBF"]["encoding_source"] == "Sidecar-declared (.cpg)"
        assert [s["kind"] for s in by_name["pbt_zip_vestry.dbf"]["sidecars"]] == ["dbt"]
        assert {(i["name"], i["reason"]) for i in body["ignored"]} == {
            ("README.txt", "not a .dbf, .cpg or .dbt"),
            ("orphan.cpg", "no .dbf with the same name for this .cpg"),
        }
        async with client() as c:
            detail = (await c.get(f"/api/projects/{pid}")).json()
            assert len(detail["files"]) == 3
            rid = by_name["pbt_zip_ledger.dbf"]["resurrection_id"]
            one = (await c.get(f"/api/resurrections/{rid}")).json()
        assert one["provenance"]["kind"] == "zip" and one["provenance"]["entry"] == "pbt_zip_ledger.dbf"
        assert len(one["provenance"]["zip_sha256"]) == 64
    finally:
        await cleanup(ip, [pid])


async def test_per_file_failures_are_listed_not_hidden(pools):
    ip, _ = pools
    memo_dbf, _ = memo_pair()
    r = await post_zip(make_zip([("pbt_zip_ok.dbf", ledger()), ("pbt_zip_memo.dbf", memo_dbf)]))
    assert r.status_code == 201
    body = r.json()
    try:
        assert body["summary"] == "1 of 2 verified"
        failed = next(x for x in body["results"] if x["filename"] == "pbt_zip_memo.dbf")
        assert failed["status"] == "refused" and failed["reasons"]
    finally:
        await cleanup(ip, [body["project_id"]])


# --- refusals ----------------------------------------------------------------------------

def _bomb() -> bytes:
    return make_zip([("pbt_zip_bomb.dbf", b"\x00" * (10 * limits.MB))])


def _symlink() -> bytes:
    info = zipfile.ZipInfo("pbt_zip_link.dbf")
    info.create_system = 3
    info.external_attr = (0o120777 << 16)
    return make_zip([(info, b"/etc/passwd")])


def _long_name() -> bytes:
    return make_zip([("d" * 252 + ".dbf", ledger())])


REFUSALS = [
    ("zip slip", lambda: make_zip([("../../pbt_zip_evil.dbf", ledger())]), "zip_slip", "'..'"),
    ("zip slip (backslash)", lambda: make_zip([("..\\pbt_zip_evil.dbf", ledger())]), "zip_slip", "'..'"),
    ("absolute path", lambda: make_zip([("/etc/pbt_zip_evil.dbf", ledger())]), "zip_absolute_path", "absolute path"),
    ("drive letter", lambda: make_zip([("C:/pbt_zip_evil.dbf", ledger())]), "zip_absolute_path", "absolute path"),
    ("drive letter mid-path", lambda: make_zip([("data/C:evil.dbf", ledger())]), "zip_drive_letter", "drive letter"),
    ("zip bomb (ratio)", _bomb, "zip_bomb_ratio", "ratio over 100:1"),
    ("nested zip", lambda: make_zip([("inner.zip", make_zip([("pbt_zip_a.dbf", ledger())]))]), "zip_nested", "nested archives"),
    ("zip disguised as .dbf", lambda: make_zip([("pbt_zip_inner.dbf", make_zip([("pbt_zip_a.dbf", ledger())]))], zipfile.ZIP_STORED), "zip_nested", "archive inside"),
    ("encrypted entry", lambda: set_encrypted_flag(make_zip([("pbt_zip_secret.dbf", ledger())])), "zip_encrypted", "encrypted"),
    ("symlink", _symlink, "zip_symlink", "symbolic link"),
    ("too many .dbf", lambda: make_zip([(f"pbt_zip_{i}.dbf", ledger()) for i in range(limits.ZIP_MAX_DBF_ENTRIES + 1)]), "zip_too_many_dbf", "more than 20 .dbf"),
    ("too many entries", lambda: make_zip([(f"note{i}.txt", b"x") for i in range(limits.ZIP_MAX_ENTRIES + 1)]), "zip_too_many_entries", "limit is 60"),
    ("duplicate names", lambda: make_zip([("PBT_ZIP_DUP.dbf", ledger()), ("pbt_zip_dup.DBF", ledger())]), "zip_duplicate_name", "same name"),
    ("duplicate names in folders", lambda: make_zip([("a/pbt_zip_dup.dbf", ledger()), ("b/pbt_zip_dup.dbf", ledger())]), "zip_duplicate_name", "same name"),
    ("name over 255 bytes", _long_name, "zip_name_too_long", "longer than 255 bytes"),
    ("not a zip", lambda: b"this is not a zip archive at all", "zip_unreadable", "not a readable zip"),
    ("no .dbf", lambda: make_zip([("notes.txt", b"x")]), "zip_no_dbf", "no .dbf"),
]


@pytest.mark.parametrize("label,make,kind,needle", REFUSALS, ids=[r[0] for r in REFUSALS])
async def test_refused_zips_create_nothing_and_are_recorded(pools, label, make, kind, needle):
    _, rp = pools
    before = await project_count(rp)
    data = make()
    r = await post_zip(data)
    assert r.status_code == 422, (label, r.status_code, r.text)
    assert needle in r.json()["detail"], r.json()["detail"]
    assert await project_count(rp) == before
    ev = await last_event(rp)
    assert ev["kind"] == kind and ev["source"] == "zip:pbt_zip_archive.zip"
    # Entry names may appear in the reason; entry contents never do.
    assert "Candles" not in json.dumps(ev) and "passwd" not in json.dumps(ev)


async def test_total_uncompressed_limit(pools, monkeypatch):
    monkeypatch.setattr(limits, "ZIP_MAX_TOTAL_UNCOMPRESSED", 2_000)
    r = await post_zip(make_zip([(f"pbt_zip_t{i}.dbf", os.urandom(900)) for i in range(3)]))
    assert r.status_code == 422 and "uncompressed" in r.json()["detail"]


async def test_a_lying_header_is_caught_while_streaming(pools, monkeypatch):
    """With the declared-size checks bypassed (a header that lies), extraction still stops at the ratio cap."""
    real_plan = zipsafe.plan

    def trusting_plan(zf, source):
        for info in zf.infolist():
            info.file_size = 1  # the lie: claim tiny contents
        saved = limits.ZIP_MAX_RATIO
        try:
            limits.ZIP_MAX_RATIO = 10**9  # the declared check passes
            return real_plan(zf, source)
        finally:
            limits.ZIP_MAX_RATIO = saved

    monkeypatch.setattr(zipsafe, "plan", trusting_plan)
    r = await post_zip(_bomb())
    assert r.status_code == 422, r.text
    assert "while extracting" in r.json()["detail"] or "cannot be extracted" in r.json()["detail"]


async def test_temp_directory_is_removed_even_on_failure(pools, monkeypatch):
    import tempfile
    made = []
    real = tempfile.mkdtemp

    def spy(*a, **k):
        made.append(real(*a, **k))
        return made[-1]

    monkeypatch.setattr(zipsafe.tempfile, "mkdtemp", spy)
    r = await post_zip(make_zip([("pbt_zip_ok.dbf", ledger()), ("pbt_zip_inner2.dbf", make_zip([("x.dbf", b"y")]))], zipfile.ZIP_STORED))
    assert r.status_code == 422
    assert made and not os.path.exists(made[0])


async def test_oversized_wrong_extension_and_flag(pools, monkeypatch):
    r = await post_zip(b"PK" + bytes(limits.ZIP_MAX_BYTES))
    assert r.status_code == 413
    r = await post_zip(make_zip([("pbt_zip_ok.dbf", ledger())]), name="archive.tar")
    assert r.status_code == 422 and ".zip" in r.json()["detail"]
    monkeypatch.setattr(settings, "ingest_zip", False)
    r = await post_zip(make_zip([("pbt_zip_ok.dbf", ledger())]))
    assert r.status_code == 403 and "INGEST_ZIP" in r.json()["detail"]


def test_names_are_sanitised_and_project_names_are_printable():
    assert zipsafe.sanitise("St Mary's <vestry>.dbf") == "St Mary_s _vestry_.dbf"
    assert zipsafe.project_name("../../Evil <script>.zip") == "Evil script"
    assert zipsafe.project_name(".zip") == "Imported archive"
    assert len(zipsafe.project_name("x" * 300 + ".zip")) == 80
