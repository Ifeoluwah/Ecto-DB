"""
backend/app/engines/base.py

The answer-engine abstraction (roadmap claim 4). Plain-English features call
an EngineChain, never a model directly, so the engine can be swapped (Kiro,
an OpenAI-compatible model such as Groq, later preset queries) and the UI can
show which engine answered and why earlier ones were skipped.

Callers are responsible for sending only schema metadata, user questions,
PII-redacted sample values and query results.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Protocol

Message = dict[str, str]  # {"role": "system" | "user" | "assistant", "content": ...}


class EngineUnavailable(Exception):
    """This engine cannot answer right now; the chain moves on to the next."""

    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason


class AllEnginesUnavailable(Exception):
    """Every engine in the chain was skipped or failed."""

    def __init__(self, reasons: list[tuple[str, str]]):
        self.reasons = reasons
        super().__init__(format_reasons(reasons) or "no engines configured")


@dataclass(frozen=True)
class EngineResult:
    text: str
    engine_name: str
    fallback_reason: str | None = None  # why earlier engines were skipped
    model: str | None = None


class AnswerEngine(Protocol):
    name: str

    async def complete(self, messages: list[Message]) -> EngineResult: ...


def format_reasons(reasons: list[tuple[str, str]]) -> str:
    return "; ".join(f"{name}: {reason}" for name, reason in reasons)
