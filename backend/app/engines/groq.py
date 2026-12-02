"""
backend/app/engines/groq.py

OpenAI-compatible chat engine (Groq in the demo; any compatible endpoint,
including a local model, works). Configured by LLM_BASE_URL, LLM_MODEL and
LLM_API_KEY. Every failure is reported as EngineUnavailable so the chain can
fall through; the key is never included in a reason or log line.
"""
from __future__ import annotations

from urllib.parse import urlparse

import httpx

from .base import EngineResult, EngineUnavailable, Message

TIMEOUT_SECONDS = 30.0


def _is_groq(base_url: str) -> bool:
    host = urlparse(base_url).hostname or ""
    return host == "groq.com" or host.endswith(".groq.com")


class GroqEngine:
    def __init__(
        self,
        base_url: str,
        model: str,
        api_key: str = "",
        transport: httpx.AsyncBaseTransport | None = None,
    ):
        self.base_url = base_url.strip()
        self.model = model.strip()
        self.api_key = api_key.strip()
        self.transport = transport
        self.name = "Groq" if _is_groq(self.base_url) else "OpenAI-compatible"

    async def complete(self, messages: list[Message]) -> EngineResult:
        if not self.base_url or not self.model:
            raise EngineUnavailable("not configured (LLM_BASE_URL or LLM_MODEL empty)")
        if _is_groq(self.base_url) and not self.api_key:
            raise EngineUnavailable("LLM_API_KEY not set")

        headers = {"Content-Type": "application/json"}
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"
        body = {"model": self.model, "temperature": 0, "messages": messages}
        url = self.base_url.rstrip("/") + "/chat/completions"
        try:
            async with httpx.AsyncClient(timeout=TIMEOUT_SECONDS, transport=self.transport) as client:
                resp = await client.post(url, json=body, headers=headers)
        except httpx.HTTPError as exc:
            raise EngineUnavailable(f"request failed ({exc.__class__.__name__})") from None

        if not 200 <= resp.status_code < 300:
            raise EngineUnavailable(f"HTTP {resp.status_code}")
        try:
            content = resp.json()["choices"][0]["message"]["content"]
        except (ValueError, KeyError, IndexError, TypeError):
            raise EngineUnavailable("response missing choices[0].message.content") from None
        if not isinstance(content, str) or not content.strip():
            raise EngineUnavailable("empty response")
        return EngineResult(text=content, engine_name=self.name, model=self.model)
