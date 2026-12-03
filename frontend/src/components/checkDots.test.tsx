import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { CheckResult } from "../api";
import { makeDetail } from "../test/dbfFixture";
import { mockFetch } from "../test/fetchMock";
import { setReducedMotion } from "../test/setup";
import { CheckDots } from "./CheckDots";
import { XRay } from "./xray/XRay";

const PASS: CheckResult[] = [
  { id: "record_count", name: "record count", passed: true, evidence: "header 3,233 = table 3,233", failure: null },
  { id: "checksum", name: "checksum", passed: true, evidence: "SHA-256 4fce3098…f2b5 on both sides", failure: null },
  { id: "round_trip", name: "round trip", passed: true, evidence: "export → re-parse: 54,961 values equal", failure: null },
];

const FAIL: CheckResult[] = [
  PASS[0],
  {
    id: "checksum", name: "checksum", passed: false, evidence: "SHA-256 source 4fce3098…f2b5 ≠ table 9a1b2c3d…0e0f",
    failure: { row: 1, column: "name", expected: "Cuming", actual: "Cuming (tampered)" },
  },
  PASS[2],
];

const states = () => ["record_count", "checksum", "round_trip"].map((id) => screen.getByTestId(`dot-${id}`).dataset.state);

describe("certificate status dots", () => {
  it("is collapsed by default: three dots and no other text", () => {
    render(<CheckDots checks={PASS} />);
    expect(states()).toEqual(["pass", "pass", "pass"]);
    const button = screen.getByRole("button", { name: /Verification checks: 3 of 3 passed/ });
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(button.textContent).toBe("");
    expect(screen.getByTestId("check-panel")).toHaveAttribute("data-open", "false");
    expect(screen.getByTestId("check-panel")).toHaveAttribute("aria-hidden", "true");
  });

  it("expands to one monospace line per check, and collapses again", async () => {
    render(<CheckDots checks={PASS} />);
    const button = screen.getByRole("button", { name: /Verification checks/ });
    await userEvent.click(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    const panel = screen.getByTestId("check-panel");
    expect(panel).toHaveAttribute("data-open", "true");
    expect(button).toHaveAttribute("aria-controls", panel.id);
    expect(within(panel).getByRole("list").className).toContain("font-mono");
    expect(screen.getByTestId("check-line-record_count")).toHaveTextContent("✓record countheader 3,233 = table 3,233");
    expect(screen.getByTestId("check-line-round_trip")).toHaveTextContent("export → re-parse: 54,961 values equal");
    await userEvent.click(button);
    expect(panel).toHaveAttribute("data-open", "false");
  });

  it("is keyboard accessible", async () => {
    render(<CheckDots checks={PASS} />);
    await userEvent.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /Verification checks/ }));
    await userEvent.keyboard("{Enter}");
    expect(screen.getByTestId("check-panel")).toHaveAttribute("data-open", "true");
  });

  it("shows a tooltip with the check name and result on hover", () => {
    render(<CheckDots checks={FAIL} />);
    fireEvent.mouseEnter(screen.getByTestId("dot-checksum"));
    expect(screen.getByRole("tooltip")).toHaveTextContent("checksum: failed: SHA-256 source 4fce3098…f2b5 ≠ table 9a1b2c3d…0e0f");
    fireEvent.mouseLeave(screen.getByTestId("dot-checksum"));
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    fireEvent.mouseEnter(screen.getByTestId("dot-record_count"));
    expect(screen.getByRole("tooltip")).toHaveTextContent("record count: passed: header 3,233 = table 3,233");
  });

  it("shows a failure as row · column · expected ≠ actual, in red", async () => {
    render(<CheckDots checks={FAIL} />);
    expect(states()).toEqual(["pass", "fail", "pass"]);
    await userEvent.click(screen.getByRole("button", { name: /2 of 3 passed/ }));
    const line = screen.getByTestId("check-line-checksum");
    expect(line).toHaveTextContent("✕checksumrow 1 · name · Cuming ≠ Cuming (tampered)");
    expect(within(line).getByText("row 1 · name · Cuming ≠ Cuming (tampered)").className).toContain("text-blood");
  });

  it("shows grey dots when the checks could not be re-run", () => {
    render(<CheckDots checks={null} />);
    expect(states()).toEqual(["unknown", "unknown", "unknown"]);
  });
});

describe("on the X-Ray certificate", () => {
  it("uses the re-checked results and the stamp also toggles the panel", async () => {
    setReducedMotion(true);
    const detail = makeDetail();
    mockFetch({
      [`GET /api/resurrections/${detail.id}`]: { status: 200, body: detail },
      [`POST /api/resurrections/${detail.id}/labels`]: { status: 503, body: { detail: "none" } },
      [`GET /api/resurrections/${detail.id}/proof`]: { status: 200, body: { check_results: FAIL } },
    });
    render(<XRay id={detail.id} />);
    await waitFor(() => expect(screen.getByTestId("dot-checksum")).toHaveAttribute("data-state", "fail"));
    const cert = screen.getByTestId("certificate-panel");
    expect(within(cert).getByTestId("check-panel")).toHaveAttribute("data-open", "false");
    // The stamp lands just after the dots resolve: wait for it rather than assume it is there.
    fireEvent.click(await within(cert).findByTestId("ritual-stamp"));
    expect(within(cert).getByTestId("check-panel")).toHaveAttribute("data-open", "true");
    expect(within(cert).getByRole("button", { name: /Verification checks/ })).toHaveAttribute("aria-expanded", "true");
    expect(within(cert).getByTestId("check-line-checksum")).toHaveTextContent("row 1 · name · Cuming ≠ Cuming (tampered)");
  });
});
