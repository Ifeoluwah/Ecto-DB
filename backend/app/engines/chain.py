"""
backend/app/engines/chain.py

Tries answer engines in order (Kiro, then the OpenAI-compatible model),
recording why each skipped engine was skipped. An optional `validate` callback
lets the caller reject unusable output (it raises ValueError), which also
moves the chain on to the next engine.
"""
from __future__ import annotations

from collections.abc import Callable
from dataclasses import replace

import httpx

from .base import (
    AllEnginesUnavailable,
    AnswerEngine,
    EngineResult,
    EngineUnavailable,
    Message,
    format_reasons,
)
from .groq import GroqEngine
from .kiro import KiroEngine


class EngineChain:
    def __init__(self, engines: list[AnswerEngine]):
        self.engines = list(engines)

    async def complete(
        self,
        messages: list[Message],
        validate: Callable[[str], object] | None = None,
    ) -> EngineResult:
        skipped: list[tuple[str, str]] = []
        for engine in self.engines:
            try:
                result = await engine.complete(messages)
            except EngineUnavailable as exc:
                skipped.append((engine.name, exc.reason))
                continue
            if validate is not None:
                try:
                    validate(result.text)
                except ValueError as exc:
                    skipped.append((engine.name, f"unusable output ({exc})"))
                    continue
            return replace(result, fallback_reason=format_reasons(skipped) or None)
        raise AllEnginesUnavailable(skipped)


def build_engine_chain(settings, transport: httpx.AsyncBaseTransport | None = None) -> EngineChain:
    """The production chain: Kiro (Tier 3, off by default), then Groq/OpenAI-compatible."""
    return EngineChain([
        KiroEngine(enabled=settings.kiro_engine_enabled),
        GroqEngine(
            base_url=settings.llm_base_url,
            model=settings.llm_model,
            api_key=settings.llm_api_key,
            transport=transport,
        ),
    ])
