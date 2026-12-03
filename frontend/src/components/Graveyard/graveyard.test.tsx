import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { Graveyard, GraveyardArchive } from "../../api";
import { mockFetch } from "../../test/fetchMock";
import { GraveyardPage } from "./GraveyardPage";

type ToolRun = NonNullable<GraveyardArchive["real_tools"]>[number];
const run = (tool: string, name: string, total: number | null, error: string | null = null): ToolRun => ({
  tool, name, short: name, version: `${name} 1.0`, status: error ? "error" : "ok", error, total_altered: total,
});

const TWO: Graveyard = {
  label: "Real tools, default settings",
  directory: "sample-data/graveyard",
  parsed_count: 2,
  tool_totals: [
    { tool: "gdal", name: "GDAL (pyogrio)", short: "GDAL", status: "ok", total_altered: 3, archives_read: 2, archives_failed: 0 },
    { tool: "csv_round_trip", name: "pandas CSV round trip", short: "a pandas CSV round trip", status: "ok", total_altered: 5, archives_read: 2, archives_failed: 0 },
  ],
  worst_tool: "csv_round_trip",
  real_altered_total: 5,
  verified_count: 1,
  headline: "Across 2 real archives, a pandas CSV round trip (default settings) silently altered 5 values. Lazarus: 0 in the 1 resurrected and verified so far.",
  archives: [
    { filename: "ledger.DBF", demo_name: "graveyard:ledger.DBF", bytes: 100, error: null, era: "1997-03-14",
      encoding: "cp850", encoding_source: "Header-Extracted", record_count: 2,
      real_tools: [run("gdal", "GDAL (pyogrio)", 2), run("csv_round_trip", "pandas CSV round trip", 2)],
      worst_tool: "gdal", real_altered_total: 2, resurrection_id: "led-1", certificate_verified: true },
    { filename: "parish.dbf", demo_name: "graveyard:parish.dbf", bytes: 100, error: null, era: null,
      encoding: "utf-8", encoding_source: "Detected", record_count: 1234,
      real_tools: [run("gdal", "GDAL (pyogrio)", 1), run("dbfread_pandas", "pandas + dbfread", null, "UnicodeDecodeError: x"),
                   run("csv_round_trip", "pandas CSV round trip", 3)],
      worst_tool: "csv_round_trip", real_altered_total: 3, resurrection_id: null, certificate_verified: false },
    { filename: "broken.dbf", demo_name: "graveyard:broken.dbf", bytes: 5, error: "ParseError: file too short" },
  ],
};

describe("Graveyard page", () => {
  it("lists archives with era, encoding, records, certificate and real-tool totals, plus the headline", async () => {
    mockFetch({ "GET /api/graveyard": { status: 200, body: TWO } });
    render(<GraveyardPage />);
    expect(await screen.findByTestId("graveyard-headline")).toHaveTextContent(TWO.headline);
    expect(screen.getByText("Real tools, default settings")).toBeInTheDocument();
    expect(document.body.textContent?.toLowerCase()).not.toContain("naive");
    const tombs = screen.getAllByTestId("tomb");
    expect(tombs.map((t) => t.dataset.state)).toEqual(["verified", "unresurrected", "error"]);
    expect(within(tombs[0]).getByTestId("tomb-era")).toHaveTextContent("14 Mar 1997");
    expect(within(tombs[0]).getByText("certificate ✓")).toBeInTheDocument();
    expect(within(tombs[0]).getByText("Header-Extracted")).toBeInTheDocument();
    expect(within(tombs[1]).getByTestId("tomb-era")).toHaveTextContent("not a valid date");
    expect(within(tombs[1]).getByText("1,234")).toBeInTheDocument();
    // Each tool's count is labelled with the tool name; errors are shown, not hidden
    expect(within(tombs[1]).getByText("pandas CSV round trip altered")).toBeInTheDocument();
    expect(within(tombs[1]).getByTestId("tomb-tool-csv_round_trip")).toHaveTextContent("3");
    expect(within(tombs[1]).getByTestId("tomb-tool-csv_round_trip")).toHaveAttribute("data-worst", "true");
    expect(within(tombs[1]).getByTestId("tomb-tool-gdal")).toHaveTextContent("1");
    expect(within(tombs[1]).getByTestId("tomb-tool-dbfread_pandas")).toHaveTextContent("tool error");
    expect(tombs[2]).toHaveTextContent("Could not be read: ParseError: file too short");
  });

  it("resurrects with one click and opens the X-Ray", async () => {
    const { calls } = mockFetch({
      "GET /api/graveyard": { status: 200, body: TWO },
      "POST /api/demo/resurrect?name=graveyard%3Aparish.dbf": { status: 200, body: { resurrection_id: "par-1", reused: false } },
    });
    render(<GraveyardPage />);
    await userEvent.click(await screen.findByRole("button", { name: "Resurrect and open X-Ray" }));
    await waitFor(() => expect(window.location.hash).toBe("#/xray/par-1"));
    expect(calls.map((c) => c.key)).toContain("POST /api/demo/resurrect?name=graveyard%3Aparish.dbf");
  });

  it("says when the graveyard is empty", async () => {
    mockFetch({
      "GET /api/graveyard": {
        status: 200,
        body: { ...TWO, archives: [], parsed_count: 0, tool_totals: [], worst_tool: null, real_altered_total: 0, verified_count: 0,
                headline: "The graveyard is empty. Add real legacy .dbf files to sample-data/graveyard/ to see what standard tools do to them." },
      },
    });
    render(<GraveyardPage />);
    expect(await screen.findByTestId("graveyard-headline")).toHaveTextContent("The graveyard is empty.");
    expect(screen.queryAllByTestId("tomb")).toHaveLength(0);
  });
});
