import { describe, expect, it } from "vitest";
import type { SeanceResult } from "../api";
import {
  compact,
  coordinateColumns,
  DONUT_NOTE,
  FLAGGED_NOTE,
  MAX_BARS,
  NO_COORDS_NOTE,
  NO_NUMERIC_NOTE,
  NOT_TIME_NOTE,
  planChart,
  type ChartPlan,
} from "./chart";

type In = Parameters<typeof planChart>[0];
const input = (over: Partial<In>): In => ({
  columns: ["state", "counties"],
  column_types: ["text", "int8"],
  rows: [["48", 254], ["13", 159], ["51", 133]],
  flagged_cells: [],
  blocked: false,
  answer_kind: "rows",
  chart_intent: "any",
  ...over,
});
const kind = (p: ChartPlan) => p.kind;
function as<K extends ChartPlan["kind"]>(p: ChartPlan, k: K): Extract<ChartPlan, { kind: K }> {
  expect(p.kind).toBe(k);
  return p as Extract<ChartPlan, { kind: K }>;
}

describe("when to chart", () => {
  it("draws nothing without visual intent, for a block, or for a schema answer", () => {
    expect(planChart(input({ chart_intent: null }))).toEqual({ kind: "none" });
    expect(planChart(input({ chart_intent: undefined }))).toEqual({ kind: "none" });
    expect(planChart(input({ blocked: true, rows: [] }))).toEqual({ kind: "none" });
    expect(planChart(input({ answer_kind: "schema" as SeanceResult["answer_kind"], rows: [] }))).toEqual({ kind: "none" });
  });

  it("gives flagged results no chart, only a note", () => {
    const p = planChart(input({ flagged_cells: [{ row_index: 0, column: "state", reasons: ["x"] }] }));
    expect(p).toEqual({ kind: "note", note: FLAGGED_NOTE });
  });

  it("notes when there is no numeric metric", () => {
    expect(planChart(input({ columns: ["name"], column_types: ["text"], rows: [["a"], ["b"]] }))).toEqual({ kind: "note", note: NO_NUMERIC_NOTE });
    expect(planChart(input({ rows: [] }))).toEqual({ kind: "note", note: "No rows to chart" });
  });
});

describe("which chart", () => {
  it("1 row × 1 numeric column is a stat card", () => {
    const p = as(planChart(input({ columns: ["counties"], column_types: ["int8"], rows: [[3233]] })), "stat");
    expect(p.mark).toEqual({ label: "counties", value: 3233, raw: "3233", row: 0 });
    expect(p.caption).toBe("Chart of 1 result row · counties");
  });

  it("label + numeric is bars, sorted desc, values exactly the rows'", () => {
    const rows: unknown[][] = [["13", 159], ["48", 254], ["51", "133"]];
    const p = as(planChart(input({ rows })), "bar");
    expect(p.marks.map((m) => [m.label, m.raw, m.row])).toEqual([["48", "254", 1], ["13", "159", 0], ["51", "133", 2]]);
    for (const m of p.marks) expect(m.raw).toBe(String(rows[m.row][1]));
    expect(p.caption).toBe("Chart of 3 result rows · counties by state");
    expect(p.more).toBe(0);
    expect(p.note).toBeNull();
  });

  it("caps bars at 15 with the rest counted for the table", () => {
    const rows = Array.from({ length: 22 }, (_, i) => [`s${i}`, i + 1]);
    const p = as(planChart(input({ rows })), "bar");
    expect(p.marks).toHaveLength(MAX_BARS);
    expect(p.marks[0].value).toBe(22);
    expect(p.more).toBe(7);
  });

  it("line only for a date or year-like x, sorted by x; otherwise bars with a note", () => {
    const years = as(planChart(input({ chart_intent: "line", columns: ["year", "n"], column_types: ["text", "int8"], rows: [["2001", 5], ["1999", 3], ["2000", 4]] })), "line");
    expect(years.marks.map((m) => m.label)).toEqual(["1999", "2000", "2001"]);
    const dates = as(planChart(input({ chart_intent: "line", columns: ["day", "n"], column_types: ["date", "int8"], rows: [["2020-02-01", 2], ["2020-01-01", 1]] })), "line");
    expect(dates.marks.map((m) => m.raw)).toEqual(["1", "2"]);
    const states = as(planChart(input({ chart_intent: "line" })), "bar");
    expect(states.note).toBe(NOT_TIME_NOTE);
  });

  it("donut only for ≤6 positive categories; otherwise bars with a note", () => {
    expect(kind(planChart(input({ chart_intent: "donut" })))).toBe("donut");
    const seven = Array.from({ length: 7 }, (_, i) => [`s${i}`, i + 1]);
    expect(as(planChart(input({ chart_intent: "donut", rows: seven })), "bar").note).toBe(DONUT_NOTE);
    expect(as(planChart(input({ chart_intent: "donut", rows: [["a", 3], ["b", 0]] })), "bar").note).toBe(DONUT_NOTE);
    expect(as(planChart(input({ chart_intent: "donut", rows: [["a", 3], ["b", -1]] })), "bar").note).toBe(DONUT_NOTE);
  });

  it("detects plausible lat/lon and draws a dot map with exact coordinates", () => {
    const rows = [["Cuming County", "41.9158651", "-96.7885168"], ["Nome Census Area", "64.8", "-164.1"]];
    const p = as(planChart(input({ chart_intent: "map", columns: ["namelsad", "latitude", "longitude"], column_types: ["text", "numeric", "numeric"], rows })), "map");
    expect(p.points.map((x) => [x.label, x.rawLat, x.rawLon])).toEqual([
      ["Cuming County", "41.9158651", "-96.7885168"],
      ["Nome Census Area", "64.8", "-164.1"],
    ]);
    expect(p.caption).toBe("Chart of 2 result rows · latitude by longitude · points only");
    // Text coordinates with a sign, as the census stores them, also count
    expect(coordinateColumns(["intptlat", "intptlon"], [["+41.9", "-096.7"]])).toEqual({ lat: 0, lon: 1 });
  });

  it("rejects coordinates when more than 5% of rows are out of range", () => {
    const good = Array.from({ length: 19 }, (_, i) => [`p${i}`, 10 + i, 20 + i]);
    const columns = ["name", "lat", "lon"];
    expect(coordinateColumns(columns, [...good, ["bad", 120, 20]])).toEqual({ lat: 1, lon: 2 }); // 95% exactly
    expect(coordinateColumns(columns, [...good, ["bad", 120, 20], ["bad2", 10, 400]])).toBeNull();
    const p = planChart(input({ chart_intent: "map", columns, column_types: ["text", "numeric", "numeric"], rows: [["a", 95, 10], ["b", 91, 10]] }));
    expect(as(p, "bar").note).toBe(NO_COORDS_NOTE);
  });
});

describe("integrity", () => {
  it("leaves redacted and empty cells out of the chart and lists them for the table", () => {
    const rows = [["48", 254], ["[REDACTED:PHONE]", 159], ["51", null], ["13", "[REDACTED:EMAIL]"]];
    const p = as(planChart(input({ rows })), "bar");
    expect(p.marks.map((m) => m.row)).toEqual([0]);
    expect([...p.excluded].sort()).toEqual(["1:state", "2:counties", "3:counties"]);
    expect(p.excludedCount).toBe(3);
    // Rows are never changed
    expect(rows[1][0]).toBe("[REDACTED:PHONE]");
  });

  it("formats compact axis labels", () => {
    expect(compact(25_900_000_000)).toBe("25.9B");
    expect(compact(1_234_567)).toBe("1.2M");
    expect(compact(950)).toBe("950");
    expect(compact(26_000_000_000)).toBe("26.0B");
  });
});
