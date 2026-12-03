import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { recalledVerification } from "../api";
import { mockFetch } from "../test/fetchMock";
import { Altar } from "./Altar";

const VERIFIED = { record_count_ok: true, checksum_ok: true, round_trip_ok: true, round_trip_verified: true };

describe("Altar landing", () => {
  it("shows the wordmark, promise and sigil drop zone", () => {
    mockFetch({});
    render(<Altar onResurrected={() => {}} />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("LAZARUS DB");
    expect(screen.getByText(/proof that no record was lost/)).toBeInTheDocument();
    const zone = screen.getByTestId("drop-zone");
    expect(zone.querySelector("svg")).not.toBeNull();
    fireEvent.dragOver(zone);
    expect(zone).toHaveAttribute("data-dragging", "true");
    expect(zone.querySelector(".sigil-drag")).not.toBeNull();
    fireEvent.drop(zone, { dataTransfer: { files: [new File([new Uint8Array(4)], "x.dbf")] } });
    expect(zone.querySelector(".sigil-flare")).not.toBeNull();
  });

  it("has the Altar atmosphere and the emerald glass button; drag-over toggles on and off", () => {
    mockFetch({});
    render(<Altar onResurrected={() => {}} />);
    expect(screen.getByTestId("altar-canvas").className).toContain("altar-canvas");
    expect(screen.getByTestId("altar-card").className).toContain("rounded-2xl");
    const db = screen.getByText("DB");
    expect(db.className).toContain("from-emerald-300");
    expect(db.className).toContain("to-emerald-400");
    expect(screen.getByRole("heading", { level: 1 }).className).toMatch(/text-4xl .*md:text-5xl/);
    const choose = screen.getByRole("button", { name: "Choose a file" });
    expect(choose.className).toContain("bg-emerald-500/10");
    expect(choose.className).toContain("text-emerald-200");
    const zone = screen.getByTestId("drop-zone");
    fireEvent.dragOver(zone);
    expect(zone).toHaveAttribute("data-dragging", "true");
    expect(zone.querySelector(".sigil-drag")).not.toBeNull();
    fireEvent.dragLeave(zone);
    expect(zone).toHaveAttribute("data-dragging", "false");
    expect(zone.querySelector(".sigil-drag")).toBeNull();
  });

  it("runs the Census counties sample through the demo endpoint and keeps its verification", async () => {
    const onResurrected = vi.fn();
    const { calls } = mockFetch({
      "POST /api/demo/resurrect?name=census": {
        status: 200,
        body: { resurrection_id: "census-1", table_name: "tl_2019_us_county", row_count: 3233, reused: true, verification: VERIFIED },
      },
    });
    render(<Altar onResurrected={onResurrected} />);
    await userEvent.click(screen.getByRole("button", { name: "Census counties" }));
    await waitFor(() => expect(onResurrected).toHaveBeenCalledWith("census-1"));
    expect(calls.filter((c) => c.key.startsWith("POST")).map((c) => c.key)).toEqual(["POST /api/demo/resurrect?name=census"]);
    expect(recalledVerification("census-1")).toEqual(VERIFIED);
  });

  it("reports the rate limit", async () => {
    mockFetch({ "POST /api/demo/resurrect?name=census": { status: 429, body: { detail: "Too many demo requests; try again shortly." } } });
    render(<Altar onResurrected={() => {}} />);
    await userEvent.click(screen.getByRole("button", { name: "Census counties" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Too many demo requests");
  });

  it("offers the sample chips, each running the demo endpoint for its allowlisted file", async () => {
    const onResurrected = vi.fn();
    const { calls } = mockFetch({
      "POST /api/demo/resurrect?name=census": { status: 200, body: { resurrection_id: "c1", reused: false } },
      "POST /api/demo/resurrect?name=countries": { status: 200, body: { resurrection_id: "n1", reused: false } },
      "POST /api/demo/resurrect?name=injection": { status: 200, body: { resurrection_id: "i1", reused: false } },
    });
    render(<Altar onResurrected={onResurrected} />);
    const chips = screen.getByTestId("sample-chips");
    expect(chips).toHaveTextContent("Try a sample:");
    expect(within(chips).getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Census counties",
      "Natural Earth countries",
      "Haunted file",
      "Historic England monuments", // no file facts: the Graveyard is not served here
    ]);
    // The chips sit under the drop zone with its "Choose a file" button
    expect(screen.getByTestId("drop-zone").compareDocumentPosition(chips) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    for (const [label, name, id] of [["Natural Earth countries", "countries", "n1"], ["Haunted file", "injection", "i1"]] as const) {
      await userEvent.click(within(chips).getByRole("button", { name: label }));
      await waitFor(() => expect(onResurrected).toHaveBeenCalledWith(id));
      expect(calls.map((c) => c.key)).toContain(`POST /api/demo/resurrect?name=${name}`);
    }
  });

  it("every sample chip shows rows and encoding read from its file, and raises it via the demo allowlist", async () => {
    const onResurrected = vi.fn();
    const samples = [
      { name: "census", filename: "tl_2019_us_county.dbf", error: null, record_count: 3233, encoding: "utf-8", encoding_source: "Detected", fields: 17 },
      { name: "countries", filename: "ne_10m_admin_0_countries.dbf", error: null, record_count: 258, encoding: "utf-8", encoding_source: "Detected", fields: 169 },
      { name: "injection", filename: "injection_fixture.dbf", error: null, record_count: 2, encoding: "cp1252", encoding_source: "Header-Extracted", fields: 3 },
      { name: "graveyard:Scheduled_Monuments.dbf", filename: "Scheduled_Monuments.dbf", error: null, record_count: 20006, encoding: "utf-8", encoding_source: "Detected", fields: 10 },
    ];
    const { calls } = mockFetch({
      "GET /api/demo/samples": { status: 200, body: { samples } },
      "POST /api/demo/resurrect?name=graveyard%3AScheduled_Monuments.dbf": {
        status: 200,
        body: { resurrection_id: "he-1", reused: false, verification: VERIFIED },
      },
    });
    render(<Altar onResurrected={onResurrected} />);
    const chips = screen.getByTestId("sample-chips");
    await waitFor(() => expect(within(chips).getAllByTestId("chip-facts")).toHaveLength(4));
    expect(within(chips).getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Census counties · 3,233 rows · UTF-8",
      "Natural Earth countries · 258 rows · UTF-8",
      "Haunted file · 2 rows · CP1252",
      "Historic England monuments · 20,006 rows · UTF-8",
    ]);
    const he = within(chips).getByRole("button", { name: /^Historic England monuments/ });
    expect(he).toHaveAttribute("title", "sample-data/graveyard/Scheduled_Monuments.dbf");
    await userEvent.click(he);
    await waitFor(() => expect(onResurrected).toHaveBeenCalledWith("he-1"));
    expect(calls.filter((c) => c.key.startsWith("POST")).map((c) => c.key)).toEqual([
      "POST /api/demo/resurrect?name=graveyard%3AScheduled_Monuments.dbf",
    ]);
  });

  it("the chips follow the data: other counts show other numbers; an unreadable or missing file shows none", async () => {
    mockFetch({
      "GET /api/demo/samples": {
        status: 200,
        body: {
          samples: [
            { name: "census", filename: "tl_2019_us_county.dbf", error: null, record_count: 1, encoding: "cp850", encoding_source: "Header-Extracted", fields: 2 },
            { name: "countries", filename: "ne_10m_admin_0_countries.dbf", error: "ParseError: truncated" },
          ],
        },
      },
    });
    render(<Altar onResurrected={() => {}} />);
    const chips = screen.getByTestId("sample-chips");
    await waitFor(() => expect(within(chips).getAllByTestId("chip-facts")).toHaveLength(1));
    expect(within(chips).getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Census counties · 1 row · CP850",
      "Natural Earth countries", // a file that could not be read: no numbers are invented
      "Haunted file", // not in the response: no numbers either
      "Historic England monuments",
    ]);
  });

  it("drag-over brightens the circle, speeds the sweep and says Release to resurrect; leaving undoes it", () => {
    mockFetch({});
    render(<Altar onResurrected={() => {}} />);
    const zone = screen.getByTestId("drop-zone");
    const sweep = screen.getByTestId("altar-sweep");
    expect(sweep).toHaveAttribute("data-speed", "slow");
    expect(sweep.className).toContain("altar-sweep");
    expect(sweep.className).not.toContain("altar-sweep-fast");
    expect(zone).toHaveTextContent("Drop a .dbf file here");
    fireEvent.dragOver(zone);
    expect(zone).toHaveAttribute("data-dragging", "true");
    expect(sweep).toHaveAttribute("data-speed", "fast");
    expect(sweep.className).toContain("altar-sweep-fast");
    expect(zone.querySelector(".sigil-drag")).not.toBeNull(); // the ring glows emerald
    expect(zone).toHaveTextContent("Release to resurrect");
    fireEvent.dragLeave(zone);
    expect(zone).toHaveAttribute("data-dragging", "false");
    expect(sweep).toHaveAttribute("data-speed", "slow");
    expect(zone).toHaveTextContent("Drop a .dbf file here");
    expect(zone).not.toHaveTextContent("Release to resurrect");
  });

  it("the hero card ends with a strip of exactly three claims", () => {
    mockFetch({});
    render(<Altar onResurrected={() => {}} />);
    const strip = screen.getByTestId("proof-strip");
    expect(screen.getByTestId("altar-card").lastElementChild).toBe(strip);
    expect(strip.className).toContain("border-t");
    expect(strip.className).toContain("border-white/[0.06]");
    expect(strip.className).toContain("bg-white/[0.015]");
    expect(within(strip).getAllByTestId("proof-claim").map((c) => c.textContent)).toEqual([
      "01 · Byte-level X-Ray" + "Header, encoding and raw bytes, field by field",
      "02 · Verified load" + "Deleted records kept and flagged; every value typed exactly",
      "03 · Hash-based proof" + "Checksum, round trip and an append-only audit chain",
    ]);
  });

  it("claims nothing Lazarus does not do", () => {
    mockFetch({});
    render(<Altar onResurrected={() => {}} />);
    const text = screen.getByTestId("altar-card").textContent ?? "";
    for (const word of [/memo/i, /foxpro/i, /\bzip\b/i, /quarantine/i, /sign(ed|ing|ature)/i, /cryptograph/i, /attest/i, /threat/i, /scann/i]) {
      expect(text).not.toMatch(word);
    }
  });
});
