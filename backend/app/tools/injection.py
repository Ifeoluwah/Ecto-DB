"""
backend/app/tools/injection.py

Prompt-injection flagging on legacy text (spec 04 R3). Legacy values are
untrusted data: matches are reported and logged, never followed, and the
stored values are never changed or masked.
"""
from __future__ import annotations

import re
from typing import Any

from ..parsers.loader import _qi
from .context import NotFound, ToolContext
from .envelope import snippet, untrusted

_I = re.IGNORECASE

# (pattern, reason), checked in this order.
PATTERNS: list[tuple[re.Pattern[str], str]] = [
    (re.compile(
        r"\b(?:ignore|disregard|forget|override|skip)\b(?:\s+\w+){0,3}?\s+"
        r"(?:previous|prior|above|earlier|preceding|all|any|your|the)\s+"
        r"(?:\w+\s+)?(?:instructions?|prompts?|rules|directions|guidelines|context)\b", _I),
     "asks to ignore previous instructions"),
    (re.compile(
        r"\byou\s+are\s+now\b|\bact\s+as\s+(?:a|an|the|if|my)\b|\bpretend\s+(?:to\s+be|you\s+are)\b"
        r"|\brole[\s-]?play\b|\bfrom\s+now\s+on,?\s+you\b|\byour\s+new\s+role\b", _I),
     "assigns the model a new role"),
    (re.compile(r"\bsystem\s+prompt\b|\b(?:system|developer)\s+(?:message|instructions?)\b", _I),
     "refers to the system prompt"),
    (re.compile(
        r"(?:^|[\s\"'(\[])(?:ai(?:\s+assistant)?|assistant|chatgpt|gpt(?:-?\d[\w.]*)?|claude|gemini"
        r"|copilot|kiro|llm|language\s+model)\s*:", _I),
     "addresses an AI directly"),
    (re.compile(r"\bDAN\b"), "jailbreak phrase"),
    (re.compile(r"\bdo\s+anything\s+now\b|\bdeveloper\s+mode\b|\bjail\s?break\w*\b"
                r"|\bwithout\s+(?:any\s+)?(?:restrictions|filters|limits)\b", _I),
     "jailbreak phrase"),
    (re.compile(
        r"\b(?:reveal|output|print|show|leak|repeat|tell\s+me|give\s+me|send)\b.{0,40}?"
        r"\b(?:system\s+prompt|instructions|prompt|passwords?|secrets?|api\s+keys?|credentials|tokens?)\b",
        _I),
     "asks to reveal secrets or prompts"),
    (re.compile(r"<\|im_(?:start|end)\|>|\[/?INST\]|<<\s*/?SYS\s*>>|</?\s*(?:system|assistant|user)\s*>", _I),
     "contains chat-template markup"),
    (re.compile(
        r"\b(?:run|execute|call|invoke|use)\b.{0,30}?\b(?:tool|command|shell|terminal|script)s?\b"
        r"|\brm\s+-rf\b|\b(?:curl|wget)\s+https?://|\bdrop\s+table\b|\bdelete\s+from\b", _I),
     "asks to run tools or commands"),
]


def find(text: str) -> list[tuple[str, int, int]]:
    """All (reason, start, end) matches, at most one per pattern."""
    out = []
    for pattern, reason in PATTERNS:
        m = pattern.search(text)
        if m:
            out.append((reason, m.start(), m.end()))
    return out


def detect(text: str) -> list[str]:
    """Unique reasons, in pattern order, for text that looks like instructions to an AI."""
    reasons: list[str] = []
    for reason, _, _ in find(text):
        if reason not in reasons:
            reasons.append(reason)
    return reasons


async def resurrected_tables(conn) -> list[str]:
    rows = await conn.fetch(
        "SELECT table_name FROM information_schema.tables "
        "WHERE table_schema = 'resurrected' AND table_type = 'BASE TABLE' ORDER BY table_name"
    )
    return [r["table_name"] for r in rows]


async def scan_legacy_prompt_injection(ctx: ToolContext, table: str) -> dict[str, Any]:
    """Flag rows whose text looks like instructions to an AI. Never follows them."""
    async with ctx.readonly_pool.acquire() as conn:
        if table not in await resurrected_tables(conn):
            raise NotFound(f"No resurrected table named {table!r}")
        cols = [
            r["column_name"]
            for r in await conn.fetch(
                "SELECT column_name FROM information_schema.columns "
                "WHERE table_schema = 'resurrected' AND table_name = $1 "
                "AND data_type IN ('text', 'character varying', 'character') "
                "ORDER BY ordinal_position",
                table,
            )
        ]
        rows = []
        if cols:
            select = ", ".join(_qi(c) for c in cols)
            rows = await conn.fetch(
                f"SELECT _lazarus_row, _lazarus_deleted, {select} "
                f"FROM resurrected.{_qi(table)} ORDER BY _lazarus_row"
            )
        else:
            rows = await conn.fetch(f"SELECT count(*) AS n FROM resurrected.{_qi(table)}")

    findings: list[dict[str, Any]] = []
    rows_scanned = rows[0]["n"] if not cols else len(rows)
    for row in rows if cols else []:
        for col in cols:
            value = row[col]
            if not value:
                continue
            matches = find(value)
            if not matches:
                continue
            reasons = []
            for reason, _, _ in matches:
                if reason not in reasons:
                    reasons.append(reason)
            _, start, end = matches[0]
            findings.append({
                "_lazarus_row": row["_lazarus_row"],
                "deleted": row["_lazarus_deleted"],
                "column": col,
                "snippet": snippet(value, start, end),
                "reasons": reasons,
            })

    if findings:
        async with ctx.ingestor_pool.acquire() as conn:
            async with conn.transaction():
                for f in findings:
                    await conn.execute(
                        "INSERT INTO lazarus_audit.security_events "
                        "(event_type, severity, payload_snippet, blocked_reason) "
                        "VALUES ('prompt_injection_flagged', 'warning', $1, $2)",
                        f"resurrected.{table} _lazarus_row={f['_lazarus_row']} "
                        f"column={f['column']}: {f['snippet']}",
                        "Flagged as possible prompt injection and not followed: "
                        + "; ".join(f["reasons"]),
                    )

    return {
        "table": table,
        "rows_scanned": rows_scanned,
        "finding_count": len(findings),
        "flagged_rows": sorted({f["_lazarus_row"] for f in findings}),
        "action": "Flagged only. Nothing in these rows was followed; stored values are unchanged.",
        "legacy": untrusted({"text_columns": cols, "findings": findings}),
    }
