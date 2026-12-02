"""
backend/app/engines/kiro.py

Kiro engine stub. The real implementation (headless Kiro CLI with
KIRO_API_KEY, --trust-tools limited to the read-only Lazarus MCP tools, daily
cap, per-visitor rate limit, timeout) is Tier 3 and is enabled only with
KIRO_ENGINE_ENABLED=true, pending organiser confirmation that this use is
permitted. Until then it always reports itself unavailable.
"""
from __future__ import annotations

from .base import EngineResult, EngineUnavailable, Message


class KiroEngine:
    name = "Kiro"

    def __init__(self, enabled: bool = False):
        self.enabled = enabled

    async def complete(self, messages: list[Message]) -> EngineResult:
        if not self.enabled:
            raise EngineUnavailable("disabled")
        raise EngineUnavailable("not implemented yet (Tier 3)")
