import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { CheckResult } from "../api";
import { makeDetail } from "../test/dbfFixture";
import { mockFetch, type Reply } from "../test/fetchMock";
import { setReducedMotion } from "../test/setup";
import { GhostDiffPage } from "./GhostDiff/GhostDiffPage";
import { GHOST, ID, PROOF, REAL_TOOLS } from "./GhostDiff/ghostFixtures";
import { XRay } from "./xray/XRay";

const PASS: CheckResult[] = [
  { id: "record_count", name: "record count", passed: true, evidence: "header 1 = table 1", failure: null },
  { id: "checksum", name: "checksum", passed: true, evidence: "SHA-256 abcdabcd…abcd on both sides", failure: null },
  { id: "round_trip", name: "round trip", passed: true, evidence: "export → re-parse: 2 values equal", failure: null },
];

const CERT = {
  certificate_id: "c1", header_record_count: 1, loaded_record_count: 1, normalised_table_checksum: "ab",
  round_trip_verified: true, property_test_example_count: 1600,
};

/** A proof reply we release by hand, to observe the loading state. */
function deferred() {
  let release: (r: Reply) => void = () => {};
  const promise = new Promise<Reply>((r) => (release = r));
  return { promise, release: (r: Reply) => act(async () => release(r)) };
}

function openXRay(proof: Reply | ((init?: RequestInit) => Reply | Promise<Reply>), opts: { revealed?: boolean } = {}) {
  const detail = { ...makeDetail(), certificate: CERT };
  if (opts.revealed) sessionStorage.setItem(`lazarus:revealed:${detail.id}`, "1"); // no ritual
  mockFetch({
    [`GET /api/resurrections/${detail.id}`]: { status: 200, body: detail },
    [`GET /api/resurrections/${detail.id}/proof`]: proof,
  });
  render(<XRay id={detail.id} />);
}

const slot = () => screen.getByTestId("stamp-slot");

describe("certificate loading state (X-Ray)", () => {
  it("shows pending dots and an honest status line, never an empty certificate", async () => {
    setReducedMotion(true);
    const d = deferred();
    openXRay(() => d.promise);
    await screen.findByRole("heading", { name: "Hex-to-Soul X-Ray" });
    expect(slot()).toHaveAttribute("data-verify", "loading");
    const dots = within(slot()).getAllByTestId(/^dot-/);
    expect(dots.map((x) => x.dataset.state)).toEqual(["pending", "pending", "pending"]);
    expect(dots.map((x) => x.style.animationDelay)).toEqual(["0ms", "180ms", "360ms"]); // staggered
    expect(dots[0].className).toContain("dot-pulse");
    // One honest line: the real workload, no invented stages
    expect(screen.getByTestId("verify-status")).toHaveTextContent("verifying 1 record × 2 fields…");
    expect(screen.queryByText(/counting records|fingerprinting|round-trip export…/)).not.toBeInTheDocument();
    expect(screen.getByTestId("verify-elapsed")).toHaveTextContent(/^\d+\.\d s$/);
    // The rest of the certificate is already there
    expect(screen.getByTestId("records-loaded")).toHaveTextContent("1 of 1 in header");
    expect(screen.queryByTestId("ritual-stamp")).not.toBeInTheDocument();
    await d.release({ status: 200, body: { check_results: PASS } });
  });

  it("on completion the dots resolve and the stamp lands with a thump", async () => {
    setReducedMotion(false);
    const d = deferred();
    openXRay(() => d.promise, { revealed: true });
    await screen.findByRole("heading", { name: "Hex-to-Soul X-Ray" });
    await d.release({ status: 200, body: { check_results: PASS } });
    expect(slot()).toHaveAttribute("data-verify", "ready");
    expect(["record_count", "checksum", "round_trip"].map((id) => screen.getByTestId(`dot-${id}`).dataset.state)).toEqual([
      "pass", "pass", "pass",
    ]);
    // The stamp follows the dots
    const stamp = await screen.findByTestId("ritual-stamp");
    expect(stamp).toHaveTextContent("0 RECORDS LOST · 0 VALUES ALTERED");
    expect(stamp.className).toContain("cert-thump");
    expect(screen.queryByTestId("verify-status")).not.toBeInTheDocument();
  });

  it("with reduced motion, swaps instantly with no animation", async () => {
    setReducedMotion(true);
    const d = deferred();
    openXRay(() => d.promise);
    await screen.findByRole("heading", { name: "Hex-to-Soul X-Ray" });
    await d.release({ status: 200, body: { check_results: PASS } });
    const stamp = screen.getByTestId("ritual-stamp"); // no landing delay
    expect(stamp.className).not.toContain("cert-thump");
    expect(stamp.className).not.toContain("ritual-stamp");
  });

  it("on error shows a quiet red line with Retry, and Retry re-runs the check", async () => {
    setReducedMotion(true);
    let calls = 0;
    openXRay(() => (++calls === 1 ? { status: 500, body: { detail: "boom" } } : { status: 200, body: { check_results: PASS } }));
    const err = await screen.findByTestId("verify-error");
    expect(err).toHaveTextContent("verification did not complete");
    expect(err.querySelector(".text-blood")).not.toBeNull();
    expect(screen.queryByTestId("ritual-stamp")).not.toBeInTheDocument();
    await userEvent.click(within(err).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.getByTestId("dot-checksum")).toHaveAttribute("data-state", "pass"));
    expect(calls).toBe(2);
  });

  it("times out after 30 s", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    setReducedMotion(true);
    openXRay(() => new Promise<Reply>(() => {}));
    await screen.findByRole("heading", { name: "Hex-to-Soul X-Ray" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(screen.getByTestId("verify-elapsed").textContent).toMatch(/^1\.[5-9] s$/);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(29_000);
    });
    expect(screen.getByTestId("verify-error")).toHaveTextContent("verification did not complete (timed out after 30 s)");
  });
});

describe("certificate loading state (Ghost Diff)", () => {
  it("reserves the card with skeleton rows until the proof arrives", async () => {
    setReducedMotion(true);
    const detail = makeDetail();
    const d = deferred();
    mockFetch({
      "GET /api/resurrections": { status: 200, body: [{ ...detail, id: ID }] },
      [`GET /api/resurrections/${ID}`]: { status: 200, body: detail },
      [`GET /api/resurrections/${ID}/proof`]: () => d.promise,
      [`GET /api/resurrections/${ID}/real-tools`]: { status: 200, body: REAL_TOOLS },
      [`GET /api/resurrections/${ID}/ghost?row=1&limit=20`]: { status: 200, body: GHOST },
    });
    render(<GhostDiffPage id={ID} />);
    // The rest of the page does not wait for the certificate
    expect(await screen.findByTestId("real-headline")).toBeInTheDocument();
    const card = screen.getByTestId("ghost-certificate");
    expect(card).toHaveAttribute("data-state", "pending-loading");
    expect(card).toHaveAttribute("aria-busy", "true");
    expect(within(card).getByText("Header rows")).toBeInTheDocument();
    expect(within(card).getByText("Table rows")).toBeInTheDocument();
    expect(within(card).getByText("Property-test cases")).toBeInTheDocument();
    expect(within(card).getAllByTestId("skeleton").length).toBeGreaterThanOrEqual(4);
    expect(within(card).getByTestId("proof-grid-skeleton")).toBeInTheDocument();
    expect(within(card).getByTestId("verify-status")).toHaveTextContent("verifying 1 record × 2 fields…");
    await d.release({ status: 200, body: PROOF });
    expect(screen.getByTestId("ghost-certificate")).toHaveAttribute("data-state", "verified");
    expect(screen.queryAllByTestId("skeleton")).toHaveLength(0);
  });
});
