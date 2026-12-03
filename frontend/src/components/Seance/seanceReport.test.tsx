import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import type { SeanceResult, TableProvenance } from "../../api";
import { planChart } from "../../lib/chart";
import { buildReport, certificateText, excludedNote, summarise, toMarkdown } from "../../lib/report";
import { mockFetch } from "../../test/fetchMock";
import { setReducedMotion } from "../../test/setup";
import { SeanceConsole } from "./SeanceConsole";

const SHA = "84bc32b9113f4671269aca897c9aa8ab8183a3fe63defdb3a1338fd2a5b0224a";
const PROV: TableProvenance = {
  table: "tl_2019_us_county_24", resurrection_id: "r1", source_filename: "tl_2019_us_county.dbf", source_sha256: SHA,
  certificate: { seq: 727, round_trip_verified: true, records: 3233, records_match: true, same_source: true, verified: true, issued_at: "2026-12-03T09:00:00+00:00" },
};

function result(over: Partial<SeanceResult> = {}): SeanceResult {
  return {
    sql: 'SELECT statefp AS state, count(*) AS counties FROM "tl_2019_us_county_24" GROUP BY statefp ORDER BY counties DESC LIMIT 3',
    blocked: false, blocked_ring: null, blocked_reason: null,
    rings: [
      { ring: 1, name: "Ring 1: sqlglot SELECT-only", passed: true, detail: "ok" },
      { ring: 2, name: "Ring 2: lazarus_readonly + timeout + LIMIT", passed: true, detail: "ok" },
      { ring: 3, name: "Ring 3: injection scan of result cells", passed: true, detail: "ok" },
    ],
    columns: ["state", "counties"], column_types: ["text", "int8"],
    rows: [["48", 254], ["13", 159], ["51", 133]],
    row_count: 3, truncated: false, flagged_cells: [], notice: "", mode: "ask",
    engine: "Groq", model: "openai/gpt-oss-120b", fallback_reason: "Kiro: disabled", attempts: 1, retry_reason: null,
    answer_kind: "rows", execution_ms: 2.5, audit_seq: 1450, chart_intent: null,
    column_stats: [{ column: "counties", type: "int8", count: 3, nulls: 0, redacted: 0, flagged: 0,
                     min: "133", max: "254", sum: "546", mean: "182" }],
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

async function ask(text: string) {
  await userEvent.type(screen.getByLabelText("Your question"), text);
  await userEvent.click(screen.getByRole("button", { name: "Ask" }));
  return screen.findByTestId("seance-result");
}

const views = () => within(screen.getByRole("radiogroup", { name: "Result view" }));

describe("Séance Report", () => {
  beforeEach(() => sessionStorage.clear());

  it("shows the summary, exact stats and provenance from the result's real records", async () => {
    setReducedMotion(true);
    const r = result();
    serve(r);
    render(<SeanceConsole />);
    await ask("counties per state");
    fireEvent.click(views().getByRole("radio", { name: "Report" }));
    const report = screen.getByTestId("seance-report");
    expect(within(report).getByText(/summary of results/i)).toBeInTheDocument();
    expect(screen.getByTestId("report-summary")).toHaveTextContent(
      "3 rows from tl_2019_us_county.dbf. counties ranges from 133 to 254 across 3 values.",
    );
    expect(screen.getByTestId("report-rows")).toHaveTextContent("3");
    // Stats are the backend's exact values, compact in the cell and exact on hover
    for (const k of ["min", "max", "sum", "mean"] as const) {
      const cell = screen.getByTestId(`stat-counties-${k}`);
      expect(cell).toHaveAttribute("data-exact", r.column_stats![0][k]);
      expect(cell).toHaveAttribute("title", r.column_stats![0][k]);
    }
    // Provenance
    expect(screen.getByTestId("prov-source")).toHaveTextContent("tl_2019_us_county.dbf → tl_2019_us_county_24");
    expect(screen.getByTestId("prov-sha")).toHaveTextContent(SHA.slice(0, 12));
    expect(within(screen.getByTestId("prov-sha")).getByRole("button", { name: "Copy SHA-256" })).toBeInTheDocument();
    expect(screen.getByTestId("prov-certificate")).toHaveTextContent("verified · certificate #727 · 3,233 records");
    expect(screen.getByTestId("prov-rings")).toHaveTextContent("Ring 1: sqlglot SELECT-only: passed");
    expect(screen.getByTestId("prov-engine")).toHaveTextContent("Groq · Kiro off");
    expect(screen.getByTestId("prov-audit")).toHaveTextContent("audit #1450 · chain intact ✓");
    expect(screen.getByTestId("prov-time")).toHaveTextContent(r.executed_at!);
    expect(screen.getByTestId("prov-sql")).toHaveTextContent(r.sql!);
    expect(screen.getByRole("button", { name: "Download report (.md)" })).toBeInTheDocument();
  });

  it("the Markdown carries the same content as the view", () => {
    const r = result();
    const report = buildReport(r, planChart(r));
    const md = toMarkdown(report, "counties per state");
    for (const text of [
      report.summary, "summary of results", "| counties | 3 | 133 | 254 | 546 | 182 |",
      `SHA-256 ${SHA}`, "verified · certificate #727 · 3,233 records", "Ring 3: injection scan of result cells: passed",
      "Engine: Groq · Kiro off", "audit #1450 · chain intact ✓", `Run at: ${r.executed_at}`, r.sql!, "**Question:** counties per state",
    ]) {
      expect(md).toContain(text);
    }
  });

  it("counts redacted and flagged cells and keeps them out of the stats", async () => {
    setReducedMotion(true);
    const r = result({
      columns: ["name", "phone", "n"], column_types: ["text", "numeric", "int8"],
      rows: [["a", "[REDACTED:PHONE]", 2], ["b", "[REDACTED:PHONE]", 3]],
      row_count: 2, redacted_cells: 2,
      column_stats: [
        { column: "phone", type: "numeric", count: 0, nulls: 0, redacted: 2, flagged: 0, min: null, max: null, sum: null, mean: null },
        { column: "n", type: "int8", count: 2, nulls: 0, redacted: 0, flagged: 0, min: "2", max: "3", sum: "5", mean: "2.5" },
      ],
    });
    serve(r);
    render(<SeanceConsole />);
    await ask("phones");
    fireEvent.click(views().getByRole("radio", { name: "Report" }));
    expect(screen.getByTestId("report-excluded")).toHaveTextContent("Left out of the stats: 2 redacted cells.");
    expect(screen.getByTestId("stat-phone-sum")).toHaveTextContent("—");
    expect(screen.getByTestId("stat-n-sum")).toHaveAttribute("data-exact", "5");
    expect(screen.getByTestId("seance-report").textContent).not.toContain("5551234567");
    expect(excludedNote(buildReport({ ...r, flagged_cells: [{ row_index: 0, column: "name", reasons: ["x"] }] }, planChart(r))))
      .toBe("Left out of the stats: 2 redacted cells, 1 flagged cell.");
  });

  it("offers Chart only when one applies, defaults to it, and remembers the choice for the session", async () => {
    setReducedMotion(true);
    const charted = result({ chart_intent: "any" });
    serve(charted);
    const { unmount } = render(<SeanceConsole />);
    await ask("chart counties per state");
    expect(views().getAllByRole("radio").map((x) => x.textContent)).toEqual(["Table", "Chart", "Report", "SQL"]);
    expect(views().getByRole("radio", { name: "Chart" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByTestId("chart")).toBeInTheDocument();
    // The Report includes the chart when one applies
    fireEvent.click(views().getByRole("radio", { name: "Report" }));
    expect(within(screen.getByTestId("seance-report")).getByTestId("chart")).toBeInTheDocument();
    unmount();

    // Next result in the session opens on the remembered view
    serve(result());
    render(<SeanceConsole />);
    await ask("counties per state again");
    await waitFor(() => expect(views().getByRole("radio", { name: "Report" })).toHaveAttribute("aria-checked", "true"));
    expect(screen.getByTestId("seance-report")).toBeInTheDocument();
  });

  it("describes certificates honestly", () => {
    expect(certificateText({ ...PROV, certificate: null })).toBe("no certificate for this table");
    expect(certificateText({ ...PROV, certificate: { ...PROV.certificate!, verified: false, round_trip_verified: false } }))
      .toBe("not verified · certificate #727 (round trip not verified)");
    expect(certificateText({ ...PROV, certificate: { ...PROV.certificate!, verified: false, same_source: false } }))
      .toBe("not verified · certificate #727 (issued for a different source file)");
  });

  it("summarises bars from their marks and says when rows were cut at 200", () => {
    const r = result({ chart_intent: "any", truncated: true, row_count: 200 });
    expect(summarise(r, planChart(r))).toBe(
      "The first 200 rows from tl_2019_us_county.dbf (Ring 2 limit). Highest counties: 254 (state 48); lowest shown: 133 (state 51).",
    );
  });
});
