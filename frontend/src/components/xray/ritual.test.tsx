import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Certificate, ResurrectionDetail } from "../../api";
import { RITUAL } from "../../lib/ritual";
import { makeDetail } from "../../test/dbfFixture";
import { mockFetch, type Reply } from "../../test/fetchMock";
import { setReducedMotion } from "../../test/setup";
import { XRay } from "./XRay";

const CERT: Certificate = {
  certificate_id: "cert-1",
  header_record_count: 1,
  loaded_record_count: 1,
  normalised_table_checksum: "cd".repeat(32),
  round_trip_verified: true,
  property_test_example_count: 1600,
};

function withCert(certificate: Certificate | null): ResurrectionDetail {
  return { ...makeDetail(), certificate };
}

async function open(detail: ResurrectionDetail, labels: Reply = { status: 503, body: { detail: "none" } }) {
  mockFetch({
    [`GET /api/resurrections/${detail.id}`]: { status: 200, body: detail },
    // Source not stored: the re-check cannot run, so the stored certificate decides the stamp
    [`GET /api/resurrections/${detail.id}/proof`]: { status: 409, body: { detail: "source not stored" } },
    [`POST /api/resurrections/${detail.id}/labels`]: labels,
  });
  render(<XRay id={detail.id} />);
  await screen.findByRole("heading", { name: "Hex-to-Soul X-Ray" });
}

const stamp = () => screen.queryByTestId("ritual-stamp");

describe("resurrection ritual", () => {
  it("runs about 8 s and ends on a pass stamp that matches the certificate", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await open(withCert(CERT));
    expect(screen.getByTestId("xray")).toHaveAttribute("data-ritual", "running");
    expect(stamp()).toBeNull();
    // Rows and cards are animated; the real text is in the DOM throughout
    expect(screen.getByTestId("hex-row-0").className).toContain("ritual-stream");
    expect(screen.getByTestId("field-row-NAME").className).toContain("ritual-rise");
    expect(screen.getByTestId("sha256")).toHaveTextContent("ab".repeat(32));
    expect(screen.getByTestId("sha256")).toHaveAttribute("data-resolved", "false");

    await act(async () => {
      await vi.advanceTimersByTimeAsync((RITUAL.shaStart + RITUAL.shaEnd) / 2);
    });
    const shown = screen.getByTestId("sha256-scramble").textContent ?? "";
    expect(shown).toHaveLength(64);
    expect(shown.slice(0, 16)).toBe("ab".repeat(8)); // resolving left to right
    expect(stamp()).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(RITUAL.total);
    });
    expect(screen.getByTestId("xray")).toHaveAttribute("data-ritual", "done");
    expect(stamp()).toHaveTextContent("0 RECORDS LOST · 0 VALUES ALTERED");
    expect(stamp()).toHaveAttribute("data-outcome", "pass");
    expect(screen.getByTestId("records-loaded")).toHaveTextContent("1 of 1 in header");
    expect(screen.getByTestId("sha256")).toHaveAttribute("data-resolved", "true");
    expect(screen.queryByTestId("sha256-scramble")).toBeNull();
    expect(screen.getByTestId("field-row-NAME").className).not.toContain("ritual-rise");
  });

  it("shows a red stamp naming the failed check when verification failed", async () => {
    setReducedMotion(true);
    await open(withCert({ ...CERT, round_trip_verified: false, loaded_record_count: 0 }));
    await screen.findByTestId("ritual-stamp"); // lands once verification has completed
    expect(stamp()).toHaveTextContent("VERIFICATION FAILED · record count check");
    expect(stamp()).toHaveAttribute("data-outcome", "fail");
    expect(stamp()!.className).toContain("text-blood");
  });

  it("names the exact checks from the response that created the resurrection", async () => {
    setReducedMotion(true);
    sessionStorage.setItem(
      "lazarus:verification:res-1",
      JSON.stringify({ record_count_ok: true, checksum_ok: true, round_trip_ok: false, round_trip_verified: false })
    );
    await open(withCert(CERT));
    await screen.findByTestId("ritual-stamp"); // lands once verification has completed
    expect(stamp()).toHaveTextContent("VERIFICATION FAILED · round-trip export check");
  });

  it("shows the final state at once with prefers-reduced-motion", async () => {
    setReducedMotion(true);
    await open(withCert(CERT));
    expect(screen.getByTestId("xray")).toHaveAttribute("data-ritual", "done");
    await screen.findByTestId("ritual-stamp"); // lands once verification has completed
    expect(stamp()).toHaveTextContent("0 RECORDS LOST · 0 VALUES ALTERED");
    expect(stamp()!.className).not.toContain("ritual-stamp");
    expect(document.querySelector(".ritual-stream, .ritual-rise, .ritual-type, .ritual-ignite")).toBeNull();
  });

  it("skips to the final state and can replay", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await open(withCert(CERT));
    fireEvent.click(screen.getByRole("button", { name: "Skip reveal" }));
    await screen.findByTestId("ritual-stamp"); // lands once verification has completed
    expect(stamp()).toHaveTextContent("0 RECORDS LOST · 0 VALUES ALTERED");
    fireEvent.click(screen.getByRole("button", { name: "Replay reveal" }));
    expect(stamp()).toBeNull();
    expect(screen.getByTestId("xray")).toHaveAttribute("data-ritual", "running");
  });

  it("says so when no certificate was recorded", async () => {
    setReducedMotion(true);
    await open(withCert(null));
    expect(stamp()).toHaveTextContent("NO CERTIFICATE RECORDED");
    expect(within(screen.getByTestId("certificate-panel")).getByText("not recorded")).toBeInTheDocument();
  });
});
