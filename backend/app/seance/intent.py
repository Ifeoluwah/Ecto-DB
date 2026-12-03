"""
backend/app/seance/intent.py

Visual intent in a Séance question. A chart is offered only when the question
asks for one (chart, plot, graph, visualise, draw, histogram, bar, line, pie,
donut, trend, over time). The keyword says what was requested; the frontend
decides from the returned rows whether that chart is possible (lib/chart.ts).
The model never draws or supplies chart data: the planner hint below only asks
it for a query shape, and the query still goes through the three rings.
"""
from __future__ import annotations

import re

# (requested kind, pattern), checked in order: the most specific request wins.
_REQUESTS: list[tuple[str, re.Pattern[str]]] = [
    ("map", re.compile(r"\b(on|onto) a map\b|\bmap (of|every|all|the)\b|\bmapped\b", re.I)),
    ("donut", re.compile(r"\b(pie|donut|doughnut)s?\b", re.I)),
    ("line", re.compile(r"\b(line|lines|trend|trends|trending)\b|\bover time\b", re.I)),
    ("histogram", re.compile(r"\bhistograms?\b", re.I)),
    ("bar", re.compile(r"\bbars?\b", re.I)),
    ("any", re.compile(r"\b(chart|charts|charting|plot|plots|plotting|graph|graphs|graphing|"
                       r"visuali[sz]e|visuali[sz]ation|visuali[sz]ing|draw|draws|drawing)\b", re.I)),
]
# Only a hint inside a question that already has visual intent.
_SHARE = re.compile(r"\bshare\b", re.I)
_MAP = re.compile(r"\bmap\b", re.I)


def chart_intent(question: str) -> str | None:
    """The chart a question asks for ("any", "bar", "histogram", "line", "donut", "map"), or None."""
    text = question or ""
    found = [kind for kind, pattern in _REQUESTS if pattern.search(text)]
    if not found:
        return None
    if found == ["any"]:
        if _MAP.search(text):
            return "map"
        if _SHARE.search(text):
            return "donut"
    return found[0]


PLANNER_HINT = {
    "map": "The user wants the points on a map: return a label column plus latitude and longitude "
           "columns as numbers (cast text coordinates to numeric).",
    "line": "The user wants a trend: return one date or year column and one numeric column, "
            "ORDER BY the date or year.",
    "donut": "The user wants shares: return one label column and one aggregated numeric column, "
             "ORDER BY the value DESC, at most 6 rows.",
}
DEFAULT_HINT = ("The user wants a chart: prefer an aggregated query with exactly one label column and "
                "one numeric column, ORDER BY the numeric value DESC.")


def planner_hint(intent: str | None) -> str | None:
    if intent is None:
        return None
    return PLANNER_HINT.get(intent, DEFAULT_HINT) + (
        " The chart is drawn from the returned rows only, so the query must read the listed tables."
    )
