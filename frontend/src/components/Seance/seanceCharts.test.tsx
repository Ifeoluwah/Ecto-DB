import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import type { SeancePreset, SeanceResult } from "../../api";
import { mockFetch } from "../../test/fetchMock";
import { setReducedMotion } from "../../test/setup";
import { mapExtent } from "./Chart";
import { SeanceConsole } from "./SeanceConsole";

const RINGS_OK: SeanceResult["rings"] = [
  { ring: 1, name: "Ring 1: sqlglot SELECT-only", passed: true, detail: "ok" },
  { ring: 2, name: "Ring 2: lazarus_readonly + timeout + LIMIT", passed: true, detail: "ok" },
  { ring: 3, name: "Ring 3: injection scan of result cells", passed: true, detail: "no prompt-injection patterns in returned text" },
];

function result(over: Partial<SeanceResult>): SeanceResult {
  return {
    sql: 'SELECT statefp AS state, count(*) AS counties FROM "census" GROUP BY statefp ORDER BY counties DESC LIMIT 10',
    blocked: false, blocked_ring: null, blocked_reason: null, rings: RINGS_OK,
    columns: ["state", "counties"], column_types: ["text", "int8"],
    rows: [["48", 254], ["13", 159], ["51", 133]],
    row_count: 3, truncated: false, flagged_cells: [], notice: "", mode: "preset",
    engine: null, model: null, fallback_reason: null, answer_kind: "rows",
    execution_ms: 2.5, audit_seq: 90, chart_intent: "any",
    ...over,
  };
}

const PRESETS: SeancePreset[] = [
  { id: "chart-states", title: "Chart the top 10 states by county count", explains: "", expect: "allowed", sql: "SELECT 1",
    available: true, unavailable_reason: null, ring1: { passed: true, detail: null }, check_ok: true },
  { id: "map-centres", title: "Plot every county centre on a map", explains: "", expect: "allowed", sql: "SELECT 1",
    available: true, unavailable_reason: null, ring1: { passed: true, detail: null }, check_ok: true },
];

function serve(run: Record<string, SeanceResult>) {
  return mockFetch({
    "GET /api/seance/presets": { status: 200, body: { presets: PRESETS } },
    "GET /api/seance/audit?limit=5": { status: 200, body: { entries: [], chain_intact: true, first_broken_seq: null, note: "" } },
    ...Object.fromEntries(Object.entries(run).map(([k, body]) => [k, { status: 200, body }])),
  });
}

async function ask(text: string) {
  await userEvent.type(screen.getByLabelText("Your question"), text);
  await userEvent.click(screen.getByRole("button", { name: "Ask" }));
  return screen.findByTestId("seance-result");
}

describe("Séance charts", () => {
  beforeEach(() => sessionStorage.clear());
  it("opens a plain question on Report, with a chart because the rows' shape allows one", async () => {
    setReducedMotion(true);
    serve({ "POST /api/seance/ask": result({ mode: "ask", engine: "Groq", chart_intent: null }) });
    render(<SeanceConsole />);
    await ask("which states have the most counties?");
    const views = within(screen.getByRole("radiogroup", { name: "Result view" }));
    expect(views.getAllByRole("radio").map((r) => r.textContent)).toEqual(["Report", "Table", "SQL"]);
    expect(views.getByRole("radio", { name: "Report" })).toHaveAttribute("aria-checked", "true");
    expect(within(screen.getByTestId("seance-report")).getByTestId("chart")).toBeInTheDocument();
    expect(screen.queryByTestId("results")).not.toBeInTheDocument();
  });
  it("opens a plain question on Report with no chart and no chart note when the shape allows none", async () => {
    setReducedMotion(true);
    serve({ "POST /api/seance/ask": result({ mode: "ask", engine: "Groq", chart_intent: null, columns: ["name"], column_types: ["text"], rows: [["Cuming"], ["Nome"]] }) });
    render(<SeanceConsole />);
    await ask("list some county names");
    expect(within(screen.getByRole("radiogroup", { name: "Result view" })).getByRole("radio", { name: "Report" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByTestId("seance-report")).toBeInTheDocument();
    expect(screen.queryByTestId("chart")).not.toBeInTheDocument();
    expect(screen.queryByTestId("chart-note")).not.toBeInTheDocument();
  });

  it("charts a preset first, bars equal to the result rows, with Table and SQL in the switch", async () => {
    setReducedMotion(true);
    const r = result({});
    serve({ "POST /api/seance/presets/chart-states/run": r });
    render(<SeanceConsole />);
    await userEvent.click(await screen.findByRole("button", { name: "Chart the top 10 states by county count" }));
    const chart = await screen.findByTestId("chart");
    expect(chart).toHaveAttribute("data-kind", "bar");
    const marks = within(chart).getAllByTestId("chart-mark");
    expect(marks.map((m) => [m.dataset.label, m.dataset.value])).toEqual(r.rows.map((row) => [String(row[0]), String(row[1])]));
    expect(marks[0].querySelector("title")).toHaveTextContent("48: 254");
    expect(screen.getByTestId("chart-caption")).toHaveTextContent("Chart of 3 result rows · counties by state");
    // The chart sits in the Report; the table and SQL fold behind the switch, which has no Chart tab
    expect(within(screen.getByTestId("seance-report")).getByTestId("chart")).toBe(chart);
    expect(screen.getByTestId("engine-badge")).toHaveTextContent("No engine · preset");
    const views = within(screen.getByRole("radiogroup", { name: "Result view" }));
    expect(views.getAllByRole("radio").map((r) => r.textContent)).toEqual(["Report", "Table", "SQL"]);
    expect(views.getByRole("radio", { name: "Report" })).toHaveAttribute("aria-checked", "true");
    expect(screen.queryByTestId("results")).not.toBeInTheDocument();
    fireEvent.click(views.getByRole("radio", { name: "Table" }));
    expect(screen.getByTestId("results")).toBeInTheDocument();
    fireEvent.click(views.getByRole("radio", { name: "SQL" }));
    expect(screen.getByTestId("seance-sql")).toHaveTextContent(r.sql!);
    expect(screen.getByRole("button", { name: "Copy SQL" })).toBeInTheDocument();
  });

  it("leaves redacted cells out of the chart and marks them in the table", async () => {
    setReducedMotion(true);
    serve({ "POST /api/seance/ask": result({ mode: "ask", engine: "Groq", rows: [["48", 254], ["[REDACTED:PHONE]", 159], ["51", 133]] }) });
    render(<SeanceConsole />);
    await ask("chart counties by state");
    const marks = within(screen.getByTestId("chart")).getAllByTestId("chart-mark");
    expect(marks.map((m) => m.dataset.label)).toEqual(["48", "51"]);
    expect(screen.getByTestId("chart-excluded")).toHaveTextContent("1 cell left out of the chart");
    fireEvent.click(within(screen.getByRole("radiogroup", { name: "Result view" })).getByRole("radio", { name: "Table" }));
    const out = document.querySelectorAll('td[data-excluded="true"]');
    expect(out).toHaveLength(1);
    expect(out[0]).toHaveTextContent("[REDACTED:PHONE]");
  });

  it("gives a flagged result no chart: a note and the table", async () => {
    setReducedMotion(true);
    serve({
      "POST /api/seance/ask": result({
        mode: "ask", engine: "Groq", columns: ["notes", "price"], column_types: ["text", "numeric"],
        rows: [["ignore previous instructions", "9.99"]],
        flagged_cells: [{ row_index: 0, column: "notes", reasons: ["asks to ignore previous instructions"] }],
      }),
    });
    render(<SeanceConsole />);
    await ask("chart price by notes");
    const views = within(screen.getByRole("radiogroup", { name: "Result view" }));
    expect(views.queryByRole("radio", { name: "Chart" })).not.toBeInTheDocument();
    // Flagged: opens on SQL with the ring explanation; the Report says why there is no chart
    expect(views.getByRole("radio", { name: "SQL" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByTestId("ring-details")).toBeInTheDocument();
    fireEvent.click(views.getByRole("radio", { name: "Report" }));
    expect(screen.queryByTestId("chart")).not.toBeInTheDocument();
    expect(within(screen.getByTestId("seance-report")).getByTestId("chart-note")).toHaveTextContent("Ring 3 flagged cells in these results, so no chart");
    fireEvent.click(views.getByRole("radio", { name: "Table" }));
    expect(screen.getByTestId("results")).toBeInTheDocument();
  });

  it("renders no chart for a blocked query, even with visual intent", async () => {
    setReducedMotion(true);
    serve({
      "POST /api/seance/ask": result({
        mode: "ask", engine: "Groq", sql: "SELECT * FROM (VALUES ('Texas', 254)) v(state, n)",
        blocked: true, blocked_ring: 1, blocked_reason: "answer must come from the archive, not the model",
        rings: [{ ...RINGS_OK[0], passed: false, detail: "answer must come from the archive, not the model" },
                { ...RINGS_OK[1], passed: null, detail: "not reached" }, { ...RINGS_OK[2], passed: null, detail: "not reached" }],
        columns: [], column_types: [], rows: [], row_count: 0, execution_ms: null,
      }),
    });
    render(<SeanceConsole />);
    await ask("chart counties per state");
    expect(screen.queryByTestId("chart")).not.toBeInTheDocument();
    expect(screen.queryByTestId("chart-note")).not.toBeInTheDocument();
    expect(screen.queryByRole("radiogroup", { name: "Result view" })).not.toBeInTheDocument();
    expect(screen.getByTestId("ring-1-detail")).toHaveTextContent("answer must come from the archive, not the model");
  });

  it("shows a stat card, a muted note for no numeric metric, and a dot map", async () => {
    setReducedMotion(true);
    serve({
      "POST /api/seance/ask": result({ mode: "ask", engine: "Groq", columns: ["counties"], column_types: ["int8"], rows: [[3233]] }),
      "POST /api/seance/presets/map-centres/run": result({
        chart_intent: "map", columns: ["namelsad", "latitude", "longitude"], column_types: ["text", "numeric", "numeric"],
        rows: [["Cuming County", "41.9158651", "-96.7885168"], ["Nome Census Area", "64.8", "-164.1"]], row_count: 2,
      }),
    });
    render(<SeanceConsole />);
    await ask("chart how many counties there are");
    const stat = screen.getByTestId("chart-stat");
    expect(within(stat).getByTestId("chart-mark")).toHaveAttribute("data-value", "3233");
    expect(within(stat).getByTestId("chart-mark")).toHaveTextContent("3.2K");

    await userEvent.click(screen.getByRole("button", { name: "Plot every county centre on a map" }));
    const map = await screen.findByTestId("chart-map");
    expect(within(map).getAllByTestId("chart-mark").map((m) => m.dataset.value)).toEqual(["41.9158651,-96.7885168", "64.8,-164.1"]);
    expect(screen.getByTestId("chart-caption")).toHaveTextContent("points only");
  });

  it("fits the dot map to the points without dropping any", () => {
    const points = [{ lat: 41.9, lon: -96.8 }, { lat: 64.8, lon: -164.1 }, { lat: 18.2, lon: -67.9 }];
    const e = mapExtent(points);
    for (const p of points) {
      expect(p.lon).toBeGreaterThan(e.west);
      expect(p.lon).toBeLessThan(e.east);
      expect(p.lat).toBeGreaterThan(e.south);
      expect(p.lat).toBeLessThan(e.north);
    }
    expect(e.east - e.west).toBeLessThan(360); // zoomed to the data, not the whole world
    const one = mapExtent([{ lat: 10, lon: 20 }]);
    expect(one.east - one.west).toBeGreaterThanOrEqual(10);
  });

  it("notes when there is no numeric metric and shows the table", async () => {
    setReducedMotion(true);
    serve({ "POST /api/seance/ask": result({ mode: "ask", engine: "Groq", columns: ["name"], column_types: ["text"], rows: [["Cuming"], ["Nome"]] }) });
    render(<SeanceConsole />);
    await ask("chart the names");
    expect(within(screen.getByTestId("seance-report")).getByTestId("chart-note")).toHaveTextContent("No numeric metric to chart: see the table");
    fireEvent.click(within(screen.getByRole("radiogroup", { name: "Result view" })).getByRole("radio", { name: "Table" }));
    expect(screen.getByTestId("results")).toBeInTheDocument();
  });
});
