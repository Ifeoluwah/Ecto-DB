"""
backend/tests/labels/test_labels.py

POST /api/resurrections/{id}/labels (spec 05 R6, R7.2).

Runs in-process: the FastAPI app is driven through httpx.ASGITransport with
connection pools built from the TEST_* DSNs, and the model endpoint is an
httpx.MockTransport that records every request it receives.
"""
from __future__ import annotations

import json
import os
import sys
import uuid

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", ".."))

import asyncpg
import httpx
import pytest
import pytest_asyncio

from app.labels.llm import LabelError, parse_labels
from app.parsers.dbf import parse_dbf
from app.parsers.loader import load
from app.parsers.normalise import normalise
from tests.helpers.dbf_writer import make_dbf

AUDIT_TABLES = ["resurrection_certificates", "security_events", "query_audit_log"]

EMAIL = "jane.doe@example.org"
NOTES_PHONE = "555-123-4567"
PHONE_FIELD_VALUE = "205-555-0142"
DELETED_SECRET = "ZZDELETEDSECRET"


# ---------------------------------------------------------------------------
# parse_labels (no database)
# ---------------------------------------------------------------------------

def test_parse_labels_plain_object() -> None:
    assert parse_labels('{"NAME": "County name"}', ["NAME"]) == {"NAME": "County name"}


def test_parse_labels_fenced_and_wrapped() -> None:
    content = '```json\n{"labels": {"name": "County name", "notes": "Free text"}}\n```'
    assert parse_labels(content, ["NAME", "NOTES"]) == {"NAME": "County name", "NOTES": "Free text"}


def test_parse_labels_sanitises_and_drops_unknown() -> None:
    content = json.dumps({"NAME": "  County\n\tname\x07  " + "x" * 100, "BOGUS": "nope", "NOTES": 5})
    labels = parse_labels(content, ["NAME", "NOTES"])
    assert list(labels) == ["NAME"]
    assert labels["NAME"].startswith("County name ")
    assert len(labels["NAME"]) <= 60
    assert all(ord(ch) >= 0x20 for ch in labels["NAME"])


@pytest.mark.parametrize("content", ["", "not json", "[1, 2]", '{"BOGUS": "x"}', '{"NAME": ""}'])
def test_parse_labels_rejects_unusable_output(content: str) -> None:
    with pytest.raises(LabelError):
        parse_labels(content, ["NAME"])


# ---------------------------------------------------------------------------
# Fixtures
# ---------------------------------------------------------------------------

class FakeModel:
    """Records requests; replies with `content`, a status, or raises."""

    def __init__(self, content: str | None = None, status: int = 200, fail: bool = False):
        self.content = content if content is not None else json.dumps({
            "NAME": "County name", "PHONE": "Contact phone",
            "NOTES": "Free-text notes", "AMOUNT": "Amount",
        })
        self.status = status
        self.fail = fail
        self.requests: list[dict] = []
        self.raw_bodies: list[str] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.raw_bodies.append(request.content.decode("utf-8"))
        self.requests.append(json.loads(request.content))
        if self.fail:
            raise httpx.ConnectError("model unreachable", request=request)
        return httpx.Response(self.status, json={"choices": [{"message": {"content": self.content}}]})

    @property
    def transport(self) -> httpx.MockTransport:
        return httpx.MockTransport(self.handler)


@pytest_asyncio.fixture
async def pools(ingestor_dsn, readonly_dsn):
    import app.db.pools as pool_module
    ip = await asyncpg.create_pool(ingestor_dsn, min_size=1, max_size=3)
    rp = await asyncpg.create_pool(readonly_dsn, min_size=1, max_size=3)
    old = (pool_module.ingestor_pool, pool_module.readonly_pool)
    pool_module.ingestor_pool, pool_module.readonly_pool = ip, rp
    try:
        yield ip, rp
    finally:
        pool_module.ingestor_pool, pool_module.readonly_pool = old
        await ip.close()
        await rp.close()


@pytest_asyncio.fixture
async def resurrection(pools):
    """A loaded DBF with PII in a hinted field, PII in free text, and a deleted row."""
    ip, _ = pools
    data = make_dbf(
        fields=[
            {"name": "NAME",   "type": "C", "length": 20},
            {"name": "PHONE",  "type": "C", "length": 15},
            {"name": "NOTES",  "type": "C", "length": 60},
            {"name": "AMOUNT", "type": "N", "length": 8, "decimal_count": 2},
        ],
        records=[
            {"NAME": "Autauga", "PHONE": PHONE_FIELD_VALUE, "NOTES": f"email {EMAIL} now", "AMOUNT": "   12.50"},
            {"NAME": "Baldwin", "PHONE": "", "NOTES": f"call {NOTES_PHONE}", "AMOUNT": "    3.00"},
            {"NAME": DELETED_SECRET, "PHONE": "", "NOTES": "ZZDELETEDNOTE", "AMOUNT": "    1.00"},
        ],
        deleted_flags=[False, False, True],
    )
    parsed = parse_dbf(data)
    lr = await load(normalise(parsed), parsed, "labels_fixture.dbf", data, ip)
    try:
        yield lr
    finally:
        async with ip.acquire() as conn:
            await conn.execute(f'DROP TABLE IF EXISTS resurrected."{lr.table_name}"')
            await conn.execute("DELETE FROM lazarus_meta.resurrections WHERE id = $1::uuid", lr.resurrection_id)


GROQ_URL = "https://api.groq.com/openai/v1"
GROQ_MODEL = "openai/gpt-oss-120b"


@pytest.fixture
def llm_settings(monkeypatch):
    """Demo configuration: Kiro off, Groq fallback. The key is a fake; no real calls."""
    from app.config import settings
    monkeypatch.setattr(settings, "llm_base_url", GROQ_URL)
    monkeypatch.setattr(settings, "llm_model", GROQ_MODEL)
    monkeypatch.setattr(settings, "llm_api_key", "gsk-test")
    monkeypatch.setattr(settings, "kiro_engine_enabled", False)
    return settings


@pytest_asyncio.fixture
async def call(llm_settings):
    """Returns post(id, fake, **params) driving the app in-process.

    The real chain is built from settings, with Groq's HTTP replaced by the
    recording mock transport, so every request that would leave is captured.
    """
    from app.engines import build_engine_chain
    from app.labels.router import get_engine_chain
    from app.main import app

    async def _post(resurrection_id: str, fake: FakeModel, **params) -> httpx.Response:
        app.dependency_overrides[get_engine_chain] = lambda: build_engine_chain(
            llm_settings, transport=fake.transport
        )
        try:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
                return await client.post(f"/api/resurrections/{resurrection_id}/labels", params=params)
        finally:
            app.dependency_overrides.pop(get_engine_chain, None)

    return _post


async def _cached_labels(rp, resurrection_id: str):
    async with rp.acquire() as conn:
        return await conn.fetchval(
            "SELECT labels FROM lazarus_meta.resurrections WHERE id = $1::uuid", resurrection_id
        )


# ---------------------------------------------------------------------------
# Endpoint behaviour
# ---------------------------------------------------------------------------

async def test_success_then_cached(call, resurrection, pools) -> None:
    fake = FakeModel()
    first = await call(resurrection.resurrection_id, fake)
    assert first.status_code == 200, first.text
    body = first.json()
    assert body["cached"] is False
    assert body["engine"] == "Groq"
    assert body["model"] == GROQ_MODEL
    assert body["fallback_reason"] == "Kiro: disabled"
    assert body["labels"] == {
        "NAME": "County name", "PHONE": "Contact phone",
        "NOTES": "Free-text notes", "AMOUNT": "Amount",
    }
    assert len(fake.requests) == 1
    assert json.loads(await _cached_labels(pools[1], resurrection.resurrection_id)) == body["labels"]
    async with pools[1].acquire() as conn:
        stored = await conn.fetchrow(
            "SELECT labels_engine, labels_model FROM lazarus_meta.resurrections WHERE id = $1::uuid",
            resurrection.resurrection_id,
        )
    assert (stored["labels_engine"], stored["labels_model"]) == ("Groq", GROQ_MODEL)

    second = await call(resurrection.resurrection_id, fake)
    assert second.status_code == 200
    assert second.json()["cached"] is True
    assert second.json()["engine"] == "Groq"
    assert second.json()["fallback_reason"] == "Kiro: disabled"
    assert second.json()["labels"] == body["labels"]
    assert len(fake.requests) == 1, "cached labels must not reach the engine again"


async def test_cached_labels_keep_the_fallback_reason(call, resurrection, pools, llm_settings, monkeypatch) -> None:
    """The reason is stored with the labels, survives the cache, and is replaced on refresh."""
    first = await call(resurrection.resurrection_id, FakeModel())
    assert first.json()["fallback_reason"] == "Kiro: disabled"
    async with pools[1].acquire() as conn:
        stored = await conn.fetchval(
            "SELECT labels_fallback_reason FROM lazarus_meta.resurrections WHERE id = $1::uuid",
            resurrection.resurrection_id,
        )
    assert stored == "Kiro: disabled"

    fake = FakeModel()
    cached = await call(resurrection.resurrection_id, fake)
    assert cached.json()["cached"] is True
    assert (cached.json()["engine"], cached.json()["fallback_reason"]) == ("Groq", "Kiro: disabled")
    assert fake.requests == []

    # If the first engine answers on refresh, the stored reason is cleared, not left stale
    from app.engines import EngineChain, GroqEngine
    from app.labels.router import get_engine_chain
    from app.main import app

    direct = FakeModel()
    app.dependency_overrides[get_engine_chain] = lambda: EngineChain([
        GroqEngine(llm_settings.llm_base_url, llm_settings.llm_model, llm_settings.llm_api_key, direct.transport)
    ])
    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            refreshed = await client.post(
                f"/api/resurrections/{resurrection.resurrection_id}/labels", params={"refresh": "true"}
            )
    finally:
        app.dependency_overrides.pop(get_engine_chain, None)
    assert refreshed.json()["fallback_reason"] is None
    again = await call(resurrection.resurrection_id, FakeModel())
    assert again.json()["cached"] is True
    assert again.json()["fallback_reason"] is None


async def test_refresh_calls_model_again(call, resurrection) -> None:
    fake = FakeModel()
    assert (await call(resurrection.resurrection_id, fake)).status_code == 200
    again = await call(resurrection.resurrection_id, fake, refresh="true")
    assert again.status_code == 200
    assert again.json()["cached"] is False
    assert len(fake.requests) == 2


async def test_payload_has_only_allowed_keys_and_redacted_samples(call, resurrection) -> None:
    fake = FakeModel()
    resp = await call(resurrection.resurrection_id, fake)
    assert resp.status_code == 200, resp.text

    request = fake.requests[0]
    assert set(request) == {"model", "temperature", "messages"}
    assert request["temperature"] == 0
    user = json.loads(request["messages"][1]["content"])
    assert set(user) == {"fields"}
    by_name = {f["name"]: f for f in user["fields"]}
    assert list(by_name) == ["NAME", "PHONE", "NOTES", "AMOUNT"]
    for f in user["fields"]:
        assert set(f) == {"name", "type", "length", "decimal_count", "samples"}
        assert len(f["samples"]) <= 3
        assert all(len(s) <= 60 for s in f["samples"])

    # Hinted field: whole value withheld. Free text: patterns redacted.
    assert by_name["PHONE"]["samples"] == ["[REDACTED:PHONE]"]
    notes = by_name["NOTES"]["samples"]
    assert any("[REDACTED:EMAIL]" in s for s in notes)
    assert any("[REDACTED:PHONE]" in s for s in notes)
    assert sorted(by_name["NAME"]["samples"]) == ["Autauga", "Baldwin"]

    raw = fake.raw_bodies[0]
    for leaked in (EMAIL, NOTES_PHONE, PHONE_FIELD_VALUE, DELETED_SECRET, "ZZDELETEDNOTE",
                   resurrection.table_name, "labels_fixture.dbf"):
        assert leaked not in raw, f"{leaked!r} must not be sent to the model"
    assert resp.json()["redaction_count"] == 3


async def test_redaction_writes_security_event_without_values(call, resurrection, pools) -> None:
    _, rp = pools
    async with rp.acquire() as conn:
        before = await conn.fetchval("SELECT count(*) FROM lazarus_audit.security_events")
    resp = await call(resurrection.resurrection_id, FakeModel())
    assert resp.status_code == 200, resp.text
    async with rp.acquire() as conn:
        after = await conn.fetchval("SELECT count(*) FROM lazarus_audit.security_events")
        event = await conn.fetchrow(
            "SELECT event_type, severity, payload_snippet, blocked_reason "
            "FROM lazarus_audit.security_events ORDER BY seq DESC LIMIT 1"
        )
        for table in AUDIT_TABLES:
            assert await conn.fetchval("SELECT lazarus_audit.verify_chain($1)", table) is None
    assert after == before + 1
    assert event["event_type"] == "pii_redacted"
    assert event["severity"] == "info"
    assert resurrection.resurrection_id in event["payload_snippet"]
    assert "PHONE" in event["payload_snippet"] and "NOTES" in event["payload_snippet"]
    for value in (EMAIL, NOTES_PHONE, PHONE_FIELD_VALUE):
        assert value not in event["payload_snippet"]


@pytest.mark.parametrize("content", ["not json", '{"BOGUS": "x"}', ""])
async def test_invalid_output_is_503_and_not_cached(call, resurrection, pools, content) -> None:
    resp = await call(resurrection.resurrection_id, FakeModel(content=content))
    assert resp.status_code == 503
    assert await _cached_labels(pools[1], resurrection.resurrection_id) is None


async def test_unreachable_model_is_503(call, resurrection, pools) -> None:
    resp = await call(resurrection.resurrection_id, FakeModel(fail=True))
    assert resp.status_code == 503
    assert await _cached_labels(pools[1], resurrection.resurrection_id) is None


async def test_model_http_error_is_503(call, resurrection) -> None:
    resp = await call(resurrection.resurrection_id, FakeModel(status=500))
    assert resp.status_code == 503


@pytest.mark.parametrize("attr, value, reason", [
    ("llm_base_url", "", "not configured"),
    ("llm_model", "", "not configured"),
    ("llm_api_key", "", "LLM_API_KEY not set"),
])
async def test_unconfigured_fallback_is_503_without_any_call(
    call, resurrection, llm_settings, monkeypatch, attr, value, reason
) -> None:
    monkeypatch.setattr(llm_settings, attr, value)
    fake = FakeModel()
    resp = await call(resurrection.resurrection_id, fake)
    assert resp.status_code == 503
    detail = resp.json()["detail"]
    assert "Kiro: disabled" in detail and reason in detail
    assert fake.requests == []


@pytest.mark.parametrize("rid", [str(uuid.uuid4()), "not-a-uuid"])
async def test_unknown_id_is_404(call, pools, rid) -> None:
    fake = FakeModel()
    resp = await call(rid, fake)
    assert resp.status_code == 404
    assert fake.requests == []


async def test_missing_table_sends_fields_without_samples(call, resurrection, pools) -> None:
    ip, _ = pools
    async with ip.acquire() as conn:
        await conn.execute(f'DROP TABLE resurrected."{resurrection.table_name}"')
    fake = FakeModel()
    resp = await call(resurrection.resurrection_id, fake)
    assert resp.status_code == 200, resp.text
    user = json.loads(fake.requests[0]["messages"][1]["content"])
    assert [f["samples"] for f in user["fields"]] == [[], [], [], []]
    assert resp.json()["redaction_count"] == 0


async def test_bearer_token_sent_only_when_configured(call, resurrection, llm_settings, monkeypatch) -> None:
    seen: list[tuple[str, str | None]] = []

    class HeaderModel(FakeModel):
        def handler(self, request):
            seen.append((str(request.url), request.headers.get("authorization")))
            return super().handler(request)

    # Groq with a key
    resp = await call(resurrection.resurrection_id, HeaderModel())
    assert resp.status_code == 200
    # A local OpenAI-compatible model needs no key
    monkeypatch.setattr(llm_settings, "llm_base_url", "http://host.docker.internal:11434/v1")
    monkeypatch.setattr(llm_settings, "llm_api_key", "")
    local = await call(resurrection.resurrection_id, HeaderModel(), refresh="true")
    assert local.status_code == 200
    assert local.json()["engine"] == "OpenAI-compatible"
    assert seen == [
        (f"{GROQ_URL}/chat/completions", "Bearer gsk-test"),
        ("http://host.docker.internal:11434/v1/chat/completions", None),
    ]
