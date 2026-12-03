import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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

  it("tries the Census archive through the demo endpoint and keeps its verification", async () => {
    const onResurrected = vi.fn();
    const { calls } = mockFetch({
      "POST /api/demo/resurrect?name=census": {
        status: 200,
        body: { resurrection_id: "census-1", table_name: "tl_2019_us_county", row_count: 3233, reused: true, verification: VERIFIED },
      },
    });
    render(<Altar onResurrected={onResurrected} />);
    await userEvent.click(screen.getByRole("button", { name: "Try the Census archive" }));
    await waitFor(() => expect(onResurrected).toHaveBeenCalledWith("census-1"));
    expect(calls.map((c) => c.key)).toEqual(["POST /api/demo/resurrect?name=census"]);
    expect(recalledVerification("census-1")).toEqual(VERIFIED);
  });

  it("reports the rate limit", async () => {
    mockFetch({ "POST /api/demo/resurrect?name=census": { status: 429, body: { detail: "Too many demo requests; try again shortly." } } });
    render(<Altar onResurrected={() => {}} />);
    await userEvent.click(screen.getByRole("button", { name: "Try the Census archive" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Too many demo requests");
  });
});
