import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { Graveyard } from "../../api";
import { mockFetch } from "../../test/fetchMock";
import { GraveyardPage } from "./GraveyardPage";

const TWO: Graveyard = {
  label: "Naive import simulation",
  directory: "sample-data/graveyard",
  parsed_count: 2,
  naive_altered_total: 5,
  verified_count: 1,
  headline: "Across 2 real archives, naive imports would have altered 5 values. Lazarus: 0 in the 1 resurrected and verified so far.",
  archives: [
    { filename: "ledger.DBF", demo_name: "graveyard:ledger.DBF", bytes: 100, error: null, era: "1997-03-14",
      encoding: "cp850", encoding_source: "Header-Extracted", record_count: 2, naive_altered_total: 2,
      resurrection_id: "led-1", certificate_verified: true },
    { filename: "parish.dbf", demo_name: "graveyard:parish.dbf", bytes: 100, error: null, era: null,
      encoding: "utf-8", encoding_source: "Detected", record_count: 1234, naive_altered_total: 3,
      resurrection_id: null, certificate_verified: false },
    { filename: "broken.dbf", demo_name: "graveyard:broken.dbf", bytes: 5, error: "ParseError: file too short" },
  ],
};

describe("Graveyard page", () => {
  it("lists archives with era, encoding, records, certificate and naive totals, plus the headline", async () => {
    mockFetch({ "GET /api/graveyard": { status: 200, body: TWO } });
    render(<GraveyardPage />);
    expect(await screen.findByTestId("graveyard-headline")).toHaveTextContent(
      "Across 2 real archives, naive imports would have altered 5 values."
    );
    expect(screen.getByText("Naive import simulation")).toBeInTheDocument();
    const tombs = screen.getAllByTestId("tomb");
    expect(tombs.map((t) => t.dataset.state)).toEqual(["verified", "unresurrected", "error"]);
    expect(within(tombs[0]).getByTestId("tomb-era")).toHaveTextContent("14 Mar 1997");
    expect(within(tombs[0]).getByText("certificate ✓")).toBeInTheDocument();
    expect(within(tombs[0]).getByText("Header-Extracted")).toBeInTheDocument();
    expect(within(tombs[1]).getByTestId("tomb-era")).toHaveTextContent("not a valid date");
    expect(within(tombs[1]).getByText("1,234")).toBeInTheDocument();
    expect(within(tombs[1]).getByTestId("tomb-naive")).toHaveTextContent("3");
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
        body: { ...TWO, archives: [], parsed_count: 0, naive_altered_total: 0, verified_count: 0,
                headline: "The graveyard is empty. Add real legacy .dbf files to sample-data/graveyard/ to see what naive imports would do to them." },
      },
    });
    render(<GraveyardPage />);
    expect(await screen.findByTestId("graveyard-headline")).toHaveTextContent("The graveyard is empty.");
    expect(screen.queryAllByTestId("tomb")).toHaveLength(0);
  });
});
