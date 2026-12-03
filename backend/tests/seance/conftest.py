"""Shared fixtures for spec 03: tool-layer pools/context plus a scripted fake engine."""
from __future__ import annotations

import pytest

from app.engines import EngineChain, EngineResult, EngineUnavailable
from tests.tools.conftest import ctx, loaded, pools  # noqa: F401  (fixtures)


class ScriptedEngine:
    """Replies with the scripted texts in turn and records every message list it receives."""

    name = "Groq"

    def __init__(self, replies: list[str] | None = None, unavailable: str | None = None):
        self.replies = list(replies or [])
        self.unavailable = unavailable
        self.calls: list[list[dict]] = []

    async def complete(self, messages):
        self.calls.append([dict(m) for m in messages])
        if self.unavailable:
            raise EngineUnavailable(self.unavailable)
        return EngineResult(text=self.replies.pop(0), engine_name=self.name, model="test-model")


class DisabledKiro:
    name = "Kiro"

    async def complete(self, messages):
        raise EngineUnavailable("disabled")


@pytest.fixture
def scripted():
    def _make(*replies: str, unavailable: str | None = None):
        engine = ScriptedEngine(list(replies), unavailable)
        return engine, EngineChain([DisabledKiro(), engine])
    return _make
