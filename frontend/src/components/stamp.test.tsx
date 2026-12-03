import { render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import type { CheckResult, Proof } from "../api";
import { PASS_TEXT, stampFromChecks } from "../lib/ritual";
import { makeDetail } from "../test/dbfFixture";
import { mockFetch } from "../test/fetchMock";
import { setReducedMotion } from "../test/setup";
import { GhostDiffPage } from "./GhostDiff/GhostDiffPage";
import { ID, PROOF, serveGhost } from "./GhostDiff/ghostFixtures";
import { XRay } from "./xray/XRay";

const PASS: CheckResult[] = PROOF.check_results;
const FAIL: CheckResult[] = PASS.map((c) => (c.id === "checksum" ? { ...c, passed: false, evidence: "SHA-256 source aa ≠ table bb" } : c));
const failedProof: Proof = { ...PROOF, all_match: false, checks: { ...PROOF.checks, checksum_ok: false }, check_results: FAIL };

/** Ghost Diff: the stamp sits beside the stat strip in one body row, scaled to ~60%. */
function expectBesideStats(cert: HTMLElement) {
  const stamp = within(cert).getByTestId("ritual-stamp");
  const slot = within(cert).getByTestId("stamp-slot");
  const strip = within(cert).getByTestId("stat-strip");
  expect(slot).toContainElement(stamp);
  expect(slot.parentElement).toBe(strip.parentElement); // one row
  expect(strip.compareDocumentPosition(slot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy(); // stamp on the right
  expect(within(cert).getByTestId("stamp-scale").className).toContain("scale-[0.6]");
  return stamp;
}
/** X-Ray: the stamp sits in the certificate, centred above the stat strip. */
function expectAboveStats(cert: HTMLElement) {
  const stamp = within(cert).getByTestId("ritual-stamp");
  const slot = within(cert).getByTestId("stamp-slot");
  const strip = within(cert).getByTestId("stat-strip");
  expect(slot).toContainElement(stamp);
  expect(slot.className).toContain("justify-center");
  expect(slot.compareDocumentPosition(strip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  return stamp;
}

function serveXRay(checks: CheckResult[]) {
  // A stored certificate that passed: the stamp must still follow the re-checked results.
  const detail = {
    ...makeDetail(),
    certificate: {
      certificate_id: "cert-1", header_record_count: 1, loaded_record_count: 1,
      normalised_table_checksum: "cd".repeat(32), round_trip_verified: true, property_test_example_count: 1600,
    },
  };
  mockFetch({
    [`GET /api/resurrections/${detail.id}`]: { status: 200, body: detail },
    [`POST /api/resurrections/${detail.id}/labels`]: { status: 503, body: { detail: "none" } },
    [`GET /api/resurrections/${detail.id}/proof`]: { status: 200, body: { check_results: checks } },
  });
  return detail;
}

describe("stamp outcome from the real checks", () => {
  it("passes only when every check passed, and names the failed ones", () => {
    expect(stampFromChecks(PASS)).toEqual({ kind: "pass", text: PASS_TEXT });
    expect(stampFromChecks(FAIL)).toEqual({ kind: "fail", failed: ["checksum"], text: "VERIFICATION FAILED · checksum check" });
    expect(stampFromChecks(PASS, ["re-verify"]).text).toBe("VERIFICATION FAILED · re-verify check");
  });
});

describe("certificate stamp on the Ghost Diff", () => {
  beforeEach(() => setReducedMotion(false));

  it("stamps 0 RECORDS LOST · 0 VALUES ALTERED in emerald, thumping in, above the stats", async () => {
    serveGhost(PROOF);
    render(<GhostDiffPage id={ID} />);
    const cert = await screen.findByTestId("ghost-certificate");
    const stamp = expectBesideStats(cert);
    expect(stamp).toHaveAttribute("data-outcome", "pass");
    expect(stamp).toHaveTextContent("0 RECORDS LOST · 0 VALUES ALTERED");
    expect(stamp.className).toContain("text-ghost");
    expect(stamp).toHaveAttribute("data-motion", "thump");
    expect(stamp.className).toContain("cert-thump");
    expect(stamp.style.transform).toBe("rotate(-4deg)");
    // The header row carries the same result in text
    expect(within(cert).getByTestId("cert-status")).toHaveTextContent("✓ Verified");
    expect(within(cert).getByTestId("cert-checks")).toHaveTextContent("3/3 checks");
    expect(within(cert).getByRole("button", { name: /Verification checks: 3 of 3 passed/ })).toBeInTheDocument();
  });

  it("stamps VERIFICATION FAILED · <check> in red from the re-checked result", async () => {
    serveGhost(failedProof);
    render(<GhostDiffPage id={ID} />);
    const cert = await screen.findByTestId("ghost-certificate");
    const stamp = expectBesideStats(cert);
    expect(stamp).toHaveAttribute("data-outcome", "fail");
    expect(stamp).toHaveTextContent("VERIFICATION FAILED · checksum, column proof check");
    expect(stamp.className).toContain("text-blood");
    expect(within(cert).getByTestId("cert-status")).toHaveTextContent("✕ Failed");
    expect(within(cert).getByTestId("cert-checks")).toHaveTextContent("2/3 checks");
    expect(stamp).toHaveAttribute("data-motion", "thump"); // the failed stamp still lands with the thump
  });

  it("lands instantly with prefers-reduced-motion", async () => {
    setReducedMotion(true);
    serveGhost(PROOF);
    render(<GhostDiffPage id={ID} />);
    const stamp = within(await screen.findByTestId("ghost-certificate")).getByTestId("ritual-stamp");
    expect(stamp).toHaveAttribute("data-motion", "none");
    expect(stamp.className).not.toContain("cert-thump");
  });
});

describe("certificate stamp on the X-Ray", () => {
  beforeEach(() => setReducedMotion(true)); // no ritual: the final state at once

  it("stamps the pass in emerald above the stats, from the re-checked results", async () => {
    const detail = serveXRay(PASS);
    render(<XRay id={detail.id} />);
    const cert = await screen.findByTestId("certificate-panel");
    await waitFor(() => expect(within(cert).getByTestId("ritual-stamp")).toHaveAttribute("data-outcome", "pass"));
    const stamp = expectAboveStats(cert);
    expect(stamp).toHaveTextContent("0 RECORDS LOST · 0 VALUES ALTERED");
    expect(within(cert).getByTestId("cert-status")).toHaveTextContent("✓ Verified · 3/3 checks");
  });

  it("stamps the failed check in red when the re-check fails, even though the stored certificate passed", async () => {
    const detail = serveXRay(FAIL);
    expect(detail.certificate?.round_trip_verified).toBe(true);
    render(<XRay id={detail.id} />);
    const cert = await screen.findByTestId("certificate-panel");
    await waitFor(() => expect(within(cert).getByTestId("ritual-stamp")).toHaveAttribute("data-outcome", "fail"));
    const stamp = expectAboveStats(cert);
    expect(stamp).toHaveTextContent("VERIFICATION FAILED · checksum check");
    expect(stamp.className).toContain("text-blood");
    expect(within(cert).getByTestId("cert-status")).toHaveTextContent("Failed · 2/3 checks");
  });

  it("uses the same shared Stamp as the Ghost Diff", async () => {
    const detail = serveXRay(PASS);
    const { unmount } = render(<XRay id={detail.id} />);
    const xray = await waitFor(() => within(screen.getByTestId("certificate-panel")).getByTestId("ritual-stamp"));
    const xrayClass = xray.className;
    unmount();
    serveGhost(PROOF);
    render(<GhostDiffPage id={ID} />);
    const ghost = within(await screen.findByTestId("ghost-certificate")).getByTestId("ritual-stamp");
    // Same component, same outcome: same markup apart from the landing motion
    expect(ghost.className).toBe(xrayClass);
    expect(ghost.textContent).toBe(xray.textContent);
  });
});
