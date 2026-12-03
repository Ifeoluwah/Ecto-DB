import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { GhostPage, Proof } from "../../api";
import { GhostDiffPage } from "./GhostDiffPage";
import { GHOST, ID, PROOF, serveGhost } from "./ghostFixtures";
import { showPadding } from "./RecordSlider";
describe("Ghost Diff page", () => {
  it("shows the naive-import headline and the naive vs Lazarus side by side", async () => {
    serveGhost();
    render(<GhostDiffPage />);
    expect(await screen.findByTestId("naive-headline")).toHaveTextContent(
      "A naive import would have silently altered 3 values in this archive. Lazarus altered 0."
    );
    expect(screen.getByText("Naive import simulation")).toBeInTheDocument();
    expect(screen.getByTestId("naive-value")).toHaveTextContent("MayagÃ¼ez");
    expect(screen.getByTestId("lazarus-value")).toHaveTextContent("Mayagüez");
    expect(within(screen.getByTestId("rule-leading_zeros")).getByText("2")).toBeInTheDocument();
  });

  it("slides between raw bytes and typed values, with change chips", async () => {
    serveGhost();
    render(<GhostDiffPage />);
    const record = await screen.findByTestId("record-1");
    const raw = within(record).getAllByTestId("raw-value");
    expect(raw[0]).toHaveTextContent("Mayagüez···"); // padding made visible
    expect(within(record).getAllByTestId("typed-value")[0]).toHaveTextContent(/^Mayagüez$/);
    const layer = within(record).getByTestId("raw-layer");
    expect(layer.style.width).toBe("50%");
    fireEvent.change(within(record).getByRole("slider", { name: "Before/after slider for row 1" }), { target: { value: "80" } });
    expect(layer.style.width).toBe("80%");
    expect(within(record).getByTestId("typed-layer")).toBeVisible();
    expect(layer.className).toContain("crt");
    expect(within(record).getByTestId("chips-NAME")).toHaveTextContent("padding removed");
    expect(within(record).getByTestId("chips-NAME")).toHaveTextContent("detected UTF-8");

    // Pick the deleted record 2
    await userEvent.click(screen.getByRole("button", { name: "2*" }));
    const second = screen.getByTestId("record-2");
    expect(within(second).getAllByTestId("typed-value")[1]).toHaveTextContent("NULL");
    expect(within(second).getByTestId("chips-AMOUNT")).toHaveTextContent("blank → NULL");
  });

  it("searches by row number", async () => {
    const page2: GhostPage = { ...GHOST, start_row: 2, records: [GHOST.records[1]] };
    const { calls } = serveGhost(PROOF, { [`GET /api/resurrections/${ID}/ghost?row=2&limit=20`]: { status: 200, body: page2 } });
    render(<GhostDiffPage />);
    await screen.findByTestId("record-1");
    await userEvent.type(screen.getByLabelText("Row number"), "2");
    await userEvent.click(screen.getByRole("button", { name: "Show" }));
    expect(await screen.findByTestId("record-2")).toBeInTheDocument();
    expect(calls.map((c) => c.key)).toContain(`GET /api/resurrections/${ID}/ghost?row=2&limit=20`);
  });

  it("shows the certificate with checks, proof grid, chain and manifest download", async () => {
    serveGhost();
    render(<GhostDiffPage />);
    const cert = await screen.findByTestId("ghost-certificate");
    expect(cert).toHaveAttribute("data-state", "verified");
    // The three verification checks, as status dots (all pass)
    expect(["record_count", "checksum", "round_trip"].map((id) => within(cert).getByTestId(`dot-${id}`).dataset.state)).toEqual(["pass", "pass", "pass"]);
    expect(within(cert).getByTestId("ghost-dormant")).toHaveTextContent(/^Last touched 2 Aug 2019 · dormant \d+ years?$/);
    expect(within(cert).getByTestId("ghost-chain")).toHaveTextContent("Audit chain intact ✓ · certificate #42");
    expect(within(cert).getByText("1,600")).toBeInTheDocument();
    const grid = within(cert).getByTestId("proof-grid");
    expect(within(grid).getByTestId("proof-name")).toHaveAttribute("data-match", "true");
    expect(within(grid).getAllByLabelText("matches")).toHaveLength(9); // 4 + 5 metrics
    expect(within(grid).getAllByLabelText("not applicable")).toHaveLength(1); // no sum for text
    expect(within(cert).getByRole("link", { name: "Download verification manifest" })).toHaveAttribute(
      "href", `/api/resurrections/${ID}/manifest`
    );
  });

  it("marks mismatched metrics in the proof grid", async () => {
    const broken: Proof = {
      ...PROOF,
      all_match: false,
      checks: { ...PROOF.checks, checksum_ok: false },
      check_results: PROOF.check_results.map((c) => (c.id === "checksum" ? { ...c, passed: false, evidence: "SHA-256 source aa ≠ table bb", failure: { row: 1, column: "amount", expected: "12.50", actual: "99" } } : c)),
      columns: [PROOF.columns[0], { ...PROOF.columns[1], all_match: false, match: { ...PROOF.columns[1].match, sum: false, sha256: false } }],
    };
    serveGhost(broken);
    render(<GhostDiffPage />);
    const cert = await screen.findByTestId("ghost-certificate");
    expect(cert).toHaveAttribute("data-state", "mismatch");
    expect(within(cert).getByTestId("proof-amount")).toHaveAttribute("data-match", "false");
    expect(within(cert).getAllByLabelText("does not match")).toHaveLength(2);
    expect(within(cert).getByTestId("dot-checksum")).toHaveAttribute("data-state", "fail");
  });

  it("explains a missing source file", async () => {
    serveGhost(PROOF, {
      [`GET /api/resurrections/${ID}/proof`]: { status: 409, body: { detail: "The source file of resurrection res-1 is not stored" } },
    });
    render(<GhostDiffPage />);
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("is not stored"));
  });

  it("makes padding visible", () => {
    expect(showPadding("ab  \x00")).toBe("ab··␀");
  });
});
