"""
backend/app/tools/context.py

Shared context for the guarded tool layer. The API, the MCP server and the
tests each build a ToolContext with their own pools and pass it explicitly.
"""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any


@dataclass
class ToolContext:
    ingestor_pool: Any   # asyncpg.Pool as lazarus_ingestor
    readonly_pool: Any   # asyncpg.Pool as lazarus_readonly
    sample_data_dir: Path


class ToolError(Exception):
    """A tool failure whose message is safe to show to the caller."""


class NotFound(ToolError):
    """The requested resurrection or table does not exist."""
