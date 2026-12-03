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
    expect(calls.map((c) => c.key)).toEqual(["POST /api/demo/resurrect?name=census"]);
    expect(recalledVerification("census-1")).toEqual(VERIFIED);
  });

  it("reports the rate limit", async () => {
    mockFetch({ "POST /api/demo/resurrect?name=census": { status: 429, body: { detail: "Too many demo requests; try again shortly." } } });
    render(<Altar onResurrected={() => {}} />);
    await userEvent.click(screen.getByRole("button", { name: "Census counties" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Too many demo requests");
  });

  it("offers three sample chips, each running the demo endpoint for its allowlisted file", async () => {
    const onResurrected = vi.fn();
    const { calls } = mockFetch({
      "POST /api/demo/resurrect?name=census": { status: 200, body: { resurrection_id: "c1", reused: false } },
      "POST /api/demo/resurrect?name=countries": { status: 200, body: { resurrection_id: "n1", reused: false } },
      "POST /api/demo/resurrect?name=injection": { status: 200, body: { resurrection_id: "i1", reused: false } },
    });
    render(<Altar onResurrected={onResurrected} />);
    const chips = screen.getByTestId("sample-chips");
    expect(chips).toHaveTextContent("Try a sample:");
    expect(within(chips).getAllByRole("button").map((b) => b.textContent)).toEqual(["Census counties", "Natural Earth countries", "Haunted file"]);
    // The chips sit under the drop zone with its "Choose a file" button
    expect(screen.getByTestId("drop-zone").compareDocumentPosition(chips) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    for (const [label, name, id] of [["Natural Earth countries", "countries", "n1"], ["Haunted file", "injection", "i1"]] as const) {
      await userEvent.click(within(chips).getByRole("button", { name: label }));
      await waitFor(() => expect(onResurrected).toHaveBeenCalledWith(id));
      expect(calls.map((c) => c.key)).toContain(`POST /api/demo/resurrect?name=${name}`);
    }
  });
});
