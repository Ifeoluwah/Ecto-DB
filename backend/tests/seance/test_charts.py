"""
On-demand charts (Séance): visual intent, the planner hint, column types for
the frontend's chart rules, the two chart presets, and that a chart request
still goes through the rings (a VALUES-only "chart" is blocked).
"""
from __future__ import annotations

import json

import pytest

from app.seance.engine import build_messages
from app.seance.intent import chart_intent, planner_hint
from tests.seance.test_endpoints import RecordingModel, app_with, fresh_limiter, table  # noqa: F401
from tests.seance.test_presets_audit import client, demos  # noqa: F401


@pytest.mark.parametrize("question, intent", [
    ("Which counties have the most water?", None),
    ("List the ten largest counties", None),
    ("How many counties are in Texas?", None),
    ("Show the barrow records", None),          # "bar" only as a whole word
    ("What is the deadline field?", None),       # "line" only as a whole word
    ("Chart the top 10 states by county count", "any"),
    ("plot water area by state", "any"),
    ("Graph it", "any"),
    ("Visualise land area", "any"),
    ("visualize land area", "any"),
    ("Draw the counties per state", "any"),
    ("a histogram of land area", "histogram"),
    ("bar chart of counties per state", "bar"),
    ("line chart of records per year", "line"),
    ("show the trend in land area", "line"),
    ("counties added over time", "line"),
    ("pie chart of counties by state", "donut"),
    ("donut of the top states", "donut"),
    ("chart each state's share of counties", "donut"),
    ("Plot every county centre on a map", "map"),
    ("chart a map of county centres", "map"),
])
def test_chart_intent(question, intent) -> None:
    assert chart_intent(question) == intent


def test_planner_hint_only_with_intent() -> None:
    assert planner_hint(None) is None
    assert "one label column and one numeric column, ORDER BY the numeric value DESC" in planner_hint("any")
    assert "latitude and longitude" in planner_hint("map")
    assert "date or year" in planner_hint("line")
    assert "at most 6 rows" in planner_hint("donut")
    for intent in ("any", "bar", "map", "line", "donut"):
        assert "must read the listed tables" in planner_hint(intent)
    with_hint = build_messages([], "chart it", planner_hint("any"))[1]["content"]
    assert "Query shape: The user wants a chart" in with_hint
    assert "Query shape" not in build_messages([], "list it")[1]["content"]


async def test_ask_with_visual_intent_sends_the_hint_and_returns_types(ctx, table, app_with) -> None:  # noqa: F811
    sql = f'SELECT name, n FROM "{table.table_name}" ORDER BY n DESC'
    model = RecordingModel(sql, sql)
    scope = {"resurrection_id": str(table.resurrection_id)}
    async with app_with(model) as c:
        r = await c.post("/api/seance/ask", json={"question": "chart n by name", **scope})
        plain = await c.post("/api/seance/ask", json={"question": "list n by name", **scope})
    body = r.json()
    assert body["chart_intent"] == "any"
    assert body["columns"] == ["name", "n"] and body["column_types"] == ["text", "numeric"]
    sent = json.loads(model.bodies[0])["messages"][-1]["content"]
    assert "Query shape: The user wants a chart" in sent
    assert plain.json()["chart_intent"] is None
    assert "Query shape" not in json.loads(model.bodies[1])["messages"][-1]["content"]


async def test_values_only_chart_is_blocked(ctx, table, app_with) -> None:  # noqa: F811
    invented = "SELECT * FROM (VALUES ('Texas', 254), ('Georgia', 159)) AS v(state, counties)"
    model = RecordingModel(invented, invented)
    async with app_with(model) as c:
        r = await c.post("/api/seance/ask", json={"question": "chart counties per state",
                                                  "resurrection_id": str(table.resurrection_id)})
    body = r.json()
    assert body["chart_intent"] == "any"
    assert body["blocked"] is True and body["blocked_ring"] == 1
    assert body["blocked_reason"] == "answer must come from the archive, not the model"
    assert body["rows"] == [] and body["column_types"] == []


async def test_chart_presets_return_rows_from_the_archive(ctx, demos) -> None:  # noqa: F811
    async with client() as c:
        bars = (await c.post("/api/seance/presets/chart-states/run")).json()
        pins = (await c.post("/api/seance/presets/map-centres/run")).json()
        async with ctx.readonly_pool.acquire() as conn:
            truth = await conn.fetch(
                f'SELECT statefp, count(*) AS n FROM resurrected."{demos["census"]}" WHERE NOT _lazarus_deleted '
                "GROUP BY statefp ORDER BY n DESC, statefp LIMIT 10"
            )
    assert bars["chart_intent"] == "any" and bars["blocked"] is False
    assert bars["columns"] == ["state", "counties"] and bars["column_types"] == ["text", "int8"]
    assert bars["rows"] == [[r["statefp"], r["n"]] for r in truth]
    assert [x["passed"] for x in bars["rings"]] == [True, True, True]

    assert pins["chart_intent"] == "map" and pins["blocked"] is False
    assert pins["columns"] == ["namelsad", "latitude", "longitude"]
    assert pins["column_types"] == ["text", "numeric", "numeric"]
    assert pins["row_count"] == 200 and pins["truncated"] is True  # Ring 2's limit, unchanged
    lat, lon = (float(pins["rows"][0][1]), float(pins["rows"][0][2]))
    assert -90 <= lat <= 90 and -180 <= lon <= 180
