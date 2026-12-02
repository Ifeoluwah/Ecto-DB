"""
backend/tests/engines/test_engines.py

Answer-engine chain (roadmap claim 4): Kiro first, then the OpenAI-compatible
fallback (Groq). All HTTP goes to an httpx.MockTransport; no real calls.
"""
from __future__ import annotations

import json
import os
import sys
from types import SimpleNamespace

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", ".."))

import httpx
import pytest

from app.engines import (
    AllEnginesUnavailable,
    EngineChain,
    EngineResult,
    EngineUnavailable,
    GroqEngine,
    KiroEngine,
    build_engine_chain,
)
from app.labels.llm import build_messages, parse_labels
from app.privacy.pii import redact_sample

GROQ_URL = "https://api.groq.com/openai/v1"
MESSAGES = [{"role": "user", "content": "hello"}]


class Recorder:
    def __init__(self, status: int = 200, content: object = "ok", fail: bool = False):
        self.status, self.content, self.fail = status, content, fail
        self.requests: list[httpx.Request] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self.fail:
            raise httpx.ConnectTimeout("timed out", request=request)
        return httpx.Response(self.status, json={"choices": [{"message": {"content": self.content}}]})

    @property
    def transport(self) -> httpx.MockTransport:
        return httpx.MockTransport(self.handler)


def groq(rec: Recorder, **kw) -> GroqEngine:
    args = {"base_url": GROQ_URL, "model": "openai/gpt-oss-120b", "api_key": "gsk-test"} | kw
    return GroqEngine(transport=rec.transport, **args)


class Fixed:
    """A stand-in engine returning fixed text (or raising)."""

    def __init__(self, name: str, text: str | None = None, reason: str | None = None):
        self.name, self.text, self.reason = name, text, reason
        self.calls = 0

    async def complete(self, messages):
        self.calls += 1
        if self.reason:
            raise EngineUnavailable(self.reason)
        return EngineResult(text=self.text, engine_name=self.name)


# ---------------------------------------------------------------------------
# KiroEngine (stub until Tier 3)
# ---------------------------------------------------------------------------

async def test_kiro_disabled_by_default() -> None:
    with pytest.raises(EngineUnavailable) as exc:
        await KiroEngine().complete(MESSAGES)
    assert exc.value.reason == "disabled"


async def test_kiro_enabled_is_not_implemented_yet() -> None:
    with pytest.raises(EngineUnavailable) as exc:
        await KiroEngine(enabled=True).complete(MESSAGES)
    assert "Tier 3" in exc.value.reason


# ---------------------------------------------------------------------------
# GroqEngine
# ---------------------------------------------------------------------------

async def test_groq_success_sends_openai_compatible_request() -> None:
    rec = Recorder(content="answer")
    result = await groq(rec).complete(MESSAGES)
    assert result == EngineResult(text="answer", engine_name="Groq", model="openai/gpt-oss-120b")
    (req,) = rec.requests
    assert str(req.url) == f"{GROQ_URL}/chat/completions"
    assert req.headers["authorization"] == "Bearer gsk-test"
    assert json.loads(req.content) == {"model": "openai/gpt-oss-120b", "temperature": 0, "messages": MESSAGES}


@pytest.mark.parametrize("kw, reason", [
    ({"base_url": ""}, "not configured"),
    ({"model": ""}, "not configured"),
    ({"api_key": ""}, "LLM_API_KEY not set"),
])
async def test_groq_unconfigured_makes_no_request(kw, reason) -> None:
    rec = Recorder()
    with pytest.raises(EngineUnavailable) as exc:
        await groq(rec, **kw).complete(MESSAGES)
    assert reason in exc.value.reason
    assert rec.requests == []


@pytest.mark.parametrize("rec, reason", [
    (Recorder(fail=True), "request failed (ConnectTimeout)"),
    (Recorder(status=401), "HTTP 401"),
    (Recorder(status=500), "HTTP 500"),
    (Recorder(content=None), "empty response"),
    (Recorder(content="   "), "empty response"),
])
async def test_groq_failures_are_unavailable(rec, reason) -> None:
    with pytest.raises(EngineUnavailable) as exc:
        await groq(rec).complete(MESSAGES)
    assert exc.value.reason == reason
    assert "gsk-test" not in exc.value.reason


async def test_non_groq_endpoint_is_named_openai_compatible_and_needs_no_key() -> None:
    rec = Recorder()
    engine = groq(rec, base_url="http://host.docker.internal:11434/v1", api_key="")
    assert engine.name == "OpenAI-compatible"
    await engine.complete(MESSAGES)
    assert "authorization" not in rec.requests[0].headers


# ---------------------------------------------------------------------------
# EngineChain
# ---------------------------------------------------------------------------

def _settings(**kw):
    base = {"kiro_engine_enabled": False, "llm_base_url": GROQ_URL,
            "llm_model": "openai/gpt-oss-120b", "llm_api_key": "gsk-test"}
    return SimpleNamespace(**(base | kw))


async def test_kiro_disabled_falls_back_to_groq_with_reason() -> None:
    rec = Recorder(content="from groq")
    chain = build_engine_chain(_settings(), transport=rec.transport)
    assert [e.name for e in chain.engines] == ["Kiro", "Groq"]
    result = await chain.complete(MESSAGES)
    assert result.text == "from groq"
    assert result.engine_name == "Groq"
    assert result.fallback_reason == "Kiro: disabled"
    assert len(rec.requests) == 1


async def test_groq_failing_means_all_unavailable() -> None:
    rec = Recorder(status=503)
    chain = build_engine_chain(_settings(), transport=rec.transport)
    with pytest.raises(AllEnginesUnavailable) as exc:
        await chain.complete(MESSAGES)
    assert exc.value.reasons == [("Kiro", "disabled"), ("Groq", "HTTP 503")]
    assert str(exc.value) == "Kiro: disabled; Groq: HTTP 503"


async def test_first_engine_answering_is_used_without_reason() -> None:
    first, second = Fixed("A", text="a"), Fixed("B", text="b")
    result = await EngineChain([first, second]).complete(MESSAGES)
    assert (result.engine_name, result.fallback_reason) == ("A", None)
    assert second.calls == 0


async def test_unusable_output_moves_to_next_engine() -> None:
    def validate(text: str) -> None:
        if text != "good":
            raise ValueError("not good")

    chain = EngineChain([Fixed("A", text="bad"), Fixed("B", text="good")])
    result = await chain.complete(MESSAGES, validate=validate)
    assert result.engine_name == "B"
    assert result.fallback_reason == "A: unusable output (not good)"


async def test_empty_chain_is_unavailable() -> None:
    with pytest.raises(AllEnginesUnavailable):
        await EngineChain([]).complete(MESSAGES)


# ---------------------------------------------------------------------------
# PII never reaches the engine
# ---------------------------------------------------------------------------

async def test_labels_payload_reaches_groq_redacted() -> None:
    raw = {"NOTES": "mail jane.doe@example.org or 555-123-4567", "TEL": "020 7946 0958", "NAME": "Autauga"}
    payload = []
    for name, value in raw.items():
        redacted, _ = redact_sample(name, value)
        payload.append({"name": name, "type": "C", "length": 40, "decimal_count": 0, "samples": [redacted]})

    rec = Recorder(content=json.dumps({"NOTES": "Notes", "TEL": "Phone", "NAME": "County"}))
    chain = build_engine_chain(_settings(), transport=rec.transport)
    result = await chain.complete(build_messages(payload), validate=lambda t: parse_labels(t, list(raw)))
    assert parse_labels(result.text, list(raw)) == {"NOTES": "Notes", "TEL": "Phone", "NAME": "County"}

    sent = rec.requests[0].content.decode("utf-8")
    for secret in ("jane.doe@example.org", "555-123-4567", "020 7946 0958"):
        assert secret not in sent
    assert "[REDACTED:EMAIL]" in sent and "[REDACTED:PHONE]" in sent
    assert "Autauga" in sent  # ordinary values still go through
