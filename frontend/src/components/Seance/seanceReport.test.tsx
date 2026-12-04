import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import type { SeanceResult, TableProvenance } from "../../api";
import { compact, planChart } from "../../lib/chart";
import { barList, buildReport, certificateText, excludedNote, localTime, mainMetric, summarise, toMarkdown } from "../../lib/report";
import { unitOf } from "../../lib/units";
import { mockFetch } from "../../test/fetchMock";
import { setReducedMotion } from "../../test/setup";
import { SeanceConsole } from "./SeanceConsole";

const SHA = "84bc32b9113f4671269aca897c9aa8ab8183a3fe63defdb3a1338fd2a5b0224a";
const PROV: TableProvenance = {
  table: "tl_2019_us_county_24", resurrection_id: "r1", source_filename: "tl_2019_us_county.dbf", source_sha256: SHA,
  certificate: { seq: 727, round_trip_verified: true, records: 3233, records_match: true, same_source: true, verified: true, issued_at: "2026-12-03T09:00:00+00:00" },
};
const RINGS: SeanceResult["rings"] = [
  { ring: 1, name: "Ring 1: sqlglot SELECT-only", passed: true, detail: "single SELECT reading resurrected tables" },
  { ring: 2, name: "Ring 2: lazarus_readonly + timeout + LIMIT", passed: true, detail: "ran as lazarus_readonly" },
  { ring: 3, name: "Ring 3: injection scan of result cells", passed: true, detail: "no prompt-injection patterns in returned text" },
];
// Water area: a named label column, a code column, and AWATER (documented unit m²)
const WATER_ROWS: unknown[][] = [
  ["Lake and Peninsula Borough", "02", 25973300388],
  ["Aleutians West Census Area", "02", 25179951971],
  ["Nome Census Area", "02", 13779318627],
];

function result(over: Partial<SeanceResult> = {}): SeanceResult {
  return {
    sql: 'SELECT namelsad, statefp, awater FROM "tl_2019_us_county_24" ORDER BY awater DESC LIMIT 3',
    blocked: false, blocked_ring: null, blocked_reason: null, rings: RINGS,
    columns: ["namelsad", "statefp", "awater"], column_types: ["text", "text", "int8"],
    rows: WATER_ROWS, row_count: 3, truncated: false, flagged_cells: [], notice: "", mode: "ask",
    engine: "Groq", model: "openai/gpt-oss-120b", fallback_reason: "Kiro: disabled", attempts: 1, retry_reason: null,
    answer_kind: "rows", execution_ms: 2.5, audit_seq: 1450, chart_intent: null,
    column_stats: [{ column: "awater", type: "int8", count: 3, nulls: 0, redacted: 0, flagged: 0,
                     min: "13779318627", max: "25973300388", sum: "64932570986", mean: "21644190328.66666666666666667" }],
    redacted_cells: 0, provenance: [PROV], executed_at: "2026-12-03T10:15:00.123456+00:00",
    chain_intact: true, first_broken_seq: null,
    ...over,
  };
}

function serve(body: SeanceResult) {
  return mockFetch({
    "GET /api/seance/presets": { status: 200, body: { presets: [] } },
    "GET /api/seance/audit?limit=5": { status: 200, body: { entries: [], chain_intact: true, first_broken_seq: null, note: "" } },
    "POST /api/seance/ask": { status: 200, body },
  });
}

async function openReport(body: SeanceResult, question = "largest water areas") {
  setReducedMotion(true);
  serve(body);
  render(<SeanceConsole />);
  await userEvent.type(screen.getByLabelText("Your question"), question);
  await userEvent.click(screen.getByRole("button", { name: "Ask" }));
  await screen.findByTestId("seance-result");
  fireEvent.click(within(screen.getByRole("radiogroup", { name: "Result view" })).getByRole("radio", { name: "Report" }));
  return screen.getByTestId("seance-report");
}

/** What the Report builds for a result (the same plan the view uses: shape rules, any intent). */
const reportOf = (r: SeanceResult) => buildReport(r, planChart({ ...r, chart_intent: r.chart_intent ?? "any" }));

describe("Séance Report: visual brief", () => {
  beforeEach(() => sessionStorage.clear());

  it("includes the chart without visual intent when the shape allows, bars labelled by the label column", async () => {
    const report = await openReport(result());
    // No visual intent: the switch has no Chart view, but the Report still charts the rows
    expect(within(screen.getByRole("radiogroup", { name: "Result view" })).queryByRole("radio", { name: "Chart" })).toBeNull();
    const chart = within(report).getByTestId("chart");
    const marks = within(chart).getAllByTestId("chart-mark");
    expect(marks.map((m) => m.dataset.label)).toEqual(WATER_ROWS.map((r) => r[0]));
    expect(marks.map((m) => m.dataset.value)).toEqual(WATER_ROWS.map((r) => String(r[2])));
  });

  it("shows tiles from the rows: rows, the labelled largest, the total and the labelled smallest, in m²", async () => {
    const report = await openReport(result());
    expect(within(report).getByTestId("tile-rows-value")).toHaveTextContent("3");
    expect(within(report).getByTestId("tile-max-label")).toHaveTextContent("Lake and Peninsula Borough");
    expect(within(report).getByTestId("tile-max-value")).toHaveTextContent(`${compact(25973300388)} m²`);
    expect(within(report).getByTestId("tile-max-value")).toHaveAttribute("data-exact", "25973300388 m²");
    expect(within(report).getByTestId("tile-total-value")).toHaveAttribute("data-exact", "64932570986 m²");
    expect(within(report).getByTestId("tile-min-label")).toHaveTextContent("Nome Census Area");
    expect(within(report).getByTestId("tile-min")).toHaveAttribute("title", "13779318627 m²");
  });

  it("uses units only where the column's definition states one", async () => {
    expect(unitOf("AWATER")).toBe("m²");
    expect(unitOf("aland")).toBe("m²");
    expect(unitOf("counties")).toBeNull();
    expect(unitOf("total_water")).toBeNull(); // an alias states nothing
    const counts = result({
      columns: ["state", "counties"], column_types: ["text", "int8"], rows: [["48", 254], ["13", 159]], row_count: 2,
      column_stats: [{ column: "counties", type: "int8", count: 2, nulls: 0, redacted: 0, flagged: 0, min: "159", max: "254", sum: "413", mean: "206.5" }],
    });
    const report = await openReport(counts);
    expect(within(report).getByTestId("tile-max-value").textContent).toBe("254");
    expect(within(report).getByTestId("report-tiles").textContent).not.toContain("m²");
  });

  it("summarises the top label and value and the spread, compact with units", () => {
    const r = result();
    const m = mainMetric(r, planChart({ ...r, chart_intent: "any" }));
    expect(summarise(r, m)).toBe(
      `3 rows from tl_2019_us_county.dbf. Lake and Peninsula Borough has the largest awater: ${compact(25973300388)} m², ` +
      `${(25973300388 / 13779318627).toLocaleString("en-US", { maximumFractionDigits: 1 })}× the smallest (Nome Census Area, ${compact(13779318627)} m²).`,
    );
    const cut = result({ truncated: true, row_count: 200 });
    expect(summarise(cut, mainMetric(cut, planChart({ ...cut, chart_intent: "any" })))).toMatch(/^The first 200 rows from tl_2019_us_county\.dbf \(Ring 2 limit\)\. /);
  });

  it("shows a proof chain whose nodes reflect the real statuses and expand to their details", async () => {
    const r = result();
    const report = await openReport(r);
    const chain = within(report).getByTestId("proof-chain");
    expect(["source", "certificate", "rings", "engine", "audit"].map((id) => within(chain).getByTestId(`chain-${id}`).dataset.state))
      .toEqual(["pass", "pass", "pass", "pass", "pass"]);
    expect(within(chain).getByTestId("chain-source")).toHaveTextContent(SHA.slice(0, 12));
    expect(within(chain).getByTestId("chain-certificate")).toHaveTextContent("#727 verified");
    expect(within(chain).getByTestId("chain-rings")).toHaveTextContent("3/3 passed");
    expect(within(chain).getByTestId("chain-engine")).toHaveTextContent("Groq · Kiro off");
    expect(within(chain).getByTestId("chain-audit")).toHaveTextContent("#1450 · chain intact");
    expect(within(chain).queryByTestId("chain-details")).not.toBeInTheDocument();

    fireEvent.click(within(chain).getByTestId("chain-source"));
    expect(within(chain).getByTestId("chain-source")).toHaveAttribute("aria-expanded", "true");
    expect(within(chain).getByTestId("chain-details")).toHaveTextContent(SHA);
    expect(within(chain).getByRole("button", { name: "Copy SHA-256" })).toBeInTheDocument();
    fireEvent.click(within(chain).getByTestId("chain-rings"));
    expect(within(chain).getByTestId("chain-details")).toHaveTextContent("Ring 3: injection scan of result cells");
    expect(within(chain).getByTestId("chain-details")).toHaveTextContent("no prompt-injection patterns in returned text");
    fireEvent.click(within(chain).getByTestId("chain-engine"));
    expect(within(chain).getByTestId("chain-details")).toHaveTextContent(r.sql!);
    fireEvent.click(within(chain).getByTestId("chain-audit"));
    expect(within(chain).getByTestId("chain-details")).toHaveTextContent(localTime(r.executed_at!));

    // The column stats are one click away
    expect(within(report).queryByTestId("report-stats")).not.toBeInTheDocument();
    fireEvent.click(within(report).getByRole("button", { name: /All column stats/ }));
    expect(within(report).getByTestId("stat-awater-sum")).toHaveAttribute("data-exact", "64932570986");
  });

  it("marks failing and missing links in the chain", () => {
    const bad = reportOf(result({
      provenance: [{ ...PROV, certificate: { ...PROV.certificate!, verified: false, round_trip_verified: false } }],
      chain_intact: false, first_broken_seq: 1200,
      flagged_cells: [{ row_index: 0, column: "namelsad", reasons: ["x"] }],
    }));
    const state = Object.fromEntries(bad.chain.map((n) => [n.id, n.state]));
    expect(state).toEqual({ source: "pass", certificate: "fail", rings: "warn", engine: "pass", audit: "fail" });
    expect(bad.chain.find((n) => n.id === "rings")!.value).toBe("3/3 passed · 1 flagged");
    const none = reportOf(result({ provenance: [{ ...PROV, certificate: null }] }));
    expect(none.chain.find((n) => n.id === "certificate")).toMatchObject({ state: "warn", value: "none" });
    expect(certificateText({ ...PROV, certificate: null })).toBe("no certificate for this table");
  });

  it("the Markdown carries the same content, with the chart as a text bar list", () => {
    const r = result();
    const report = reportOf(r);
    const md = toMarkdown(report, "largest water areas");
    expect(md).toContain(report.summary);
    for (const t of report.tiles) expect(md).toContain(`${t.label}${t.detail ? ` · ${t.detail}` : ""}: ${t.exact}`);
    for (const line of barList(report.bars)) expect(md).toContain(line);
    expect(barList(report.bars)[0]).toMatch(/^Lake and Peninsula Borough\s+█{24} 25973300388$/);
    for (const n of report.chain) {
      expect(md).toContain(`**${n.title}:** ${n.value}`);
      for (const d of n.details) expect(md).toContain(`${d.label}: ${d.value}`);
    }
    expect(md).toContain("| awater | 3 | 13779318627 | 25973300388 | 64932570986 | 21644190328.66666666666666667 |");
    expect(md).toContain(r.sql!);
    expect(md).toContain("**Question:** largest water areas");
  });

  it("counts redacted cells and keeps them out of tiles and stats", async () => {
    const r = result({
      rows: [["Lake and Peninsula Borough", "02", "[REDACTED:PHONE]"], ["Nome Census Area", "02", 13779318627]],
      row_count: 2, redacted_cells: 1,
      column_stats: [{ column: "awater", type: "int8", count: 1, nulls: 0, redacted: 1, flagged: 0, min: "13779318627", max: "13779318627", sum: "13779318627", mean: "13779318627" }],
    });
    const report = await openReport(r);
    expect(within(report).getByTestId("tile-max-label")).toHaveTextContent("Nome Census Area");
    expect(within(report).getByTestId("report-excluded")).toHaveTextContent("Left out of the stats: 1 redacted cell.");
    expect(excludedNote(reportOf(r))).toBe("Left out of the stats: 1 redacted cell.");
  });

  it("opens a chart question on Report with the chart; a choice lasts for that answer only", async () => {
    setReducedMotion(true);
    serve(result({ chart_intent: "any" }));
    const { unmount } = render(<SeanceConsole />);
    await userEvent.type(screen.getByLabelText("Your question"), "chart water");
    await userEvent.click(screen.getByRole("button", { name: "Ask" }));
    const views = () => within(screen.getByRole("radiogroup", { name: "Result view" }));
    await waitFor(() => expect(views().getByRole("radio", { name: "Report" })).toHaveAttribute("aria-checked", "true"));
    expect(within(screen.getByTestId("seance-report")).getByTestId("chart")).toBeInTheDocument();
    expect(views().queryByRole("radio", { name: "Chart" })).not.toBeInTheDocument();
    fireEvent.click(views().getByRole("radio", { name: "SQL" }));
    expect(views().getByRole("radio", { name: "SQL" })).toHaveAttribute("aria-checked", "true");
    unmount();
    serve(result());
    render(<SeanceConsole />);
    await userEvent.type(screen.getByLabelText("Your question"), "again");
    await userEvent.click(screen.getByRole("button", { name: "Ask" }));
    await waitFor(() => expect(views().getByRole("radio", { name: "Report" })).toHaveAttribute("aria-checked", "true"));
    expect(sessionStorage.getItem("lazarus:seance:view")).toBeNull();
  });
});
