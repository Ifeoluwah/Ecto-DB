import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { GhostPage, Proof } from "../../api";
import { GhostDiffPage } from "./GhostDiffPage";
import { GHOST, ID, NAIVE, PROOF, serveGhost } from "./ghostFixtures";
import { paddingSegments } from "./RecordDiff";
describe("Ghost Diff page", () => {
  it("shows the short hero, four data-built metric cards and the sample bar", async () => {
    serveGhost();
    render(<GhostDiffPage />);
    expect(await screen.findByTestId("naive-headline")).toHaveTextContent("Naive import: 3 values silently altered. Lazarus: 0.");
    expect(screen.getByText("Naive import simulation (model)")).toBeInTheDocument();
    const card = (id: string) => screen.getByTestId(`rule-${id}`);
    expect(within(card("encoding")).getByTestId("rule-count")).toHaveTextContent("1");
    expect(within(card("encoding")).getByText("Encoding garbled")).toBeInTheDocument();
    expect(within(card("encoding")).getByTestId("rule-tag")).toHaveTextContent("undeclared → cp1252");
    expect(within(card("leading_zeros")).getByTestId("rule-count")).toHaveTextContent("2");
    expect(within(card("leading_zeros")).getByTestId("rule-tag")).toHaveTextContent("text → int");
    expect(within(card("float")).getByText("Precision drift")).toBeInTheDocument();
    expect(within(card("deleted")).getByTestId("rule-tag")).toHaveTextContent("Lazarus: kept + flagged");
    // No paragraphs on the cards: the explanation is a tooltip
    expect(card("deleted")).toHaveAttribute("title", "Records flagged deleted in the source are silently discarded.");
    expect(card("deleted").querySelectorAll("p")).toHaveLength(3);
    // Sample bar from the first real affected value
    expect(screen.getByTestId("naive-side")).toHaveTextContent("Naive (cp1252)");
    expect(screen.getByTestId("naive-value")).toHaveTextContent("MayagÃ¼ez");
    expect(screen.getByTestId("lazarus-side")).toHaveTextContent("Lazarus (UTF-8 · row 1 · NAME)");
    expect(screen.getByTestId("lazarus-value")).toHaveTextContent("Mayagüez");
  });

  it("says so when a naive import would alter nothing", async () => {
    const none = {
      ...NAIVE,
      headline: "Naive import: no values would be altered. Lazarus: 0.",
      rules: NAIVE.rules.map((r) => ({ ...r, count: 0, examples: [] })),
      naive_altered_total: 0,
      affected_rows: [],
      affected_row_count: 0,
    };
    serveGhost(PROOF, { [`GET /api/resurrections/${ID}/naive`]: { status: 200, body: none } });
    render(<GhostDiffPage />);
    expect(await screen.findByTestId("naive-headline")).toHaveTextContent("Naive import: no values would be altered.");
    expect(screen.queryByTestId("naive-vs-lazarus")).not.toBeInTheDocument();
  });

  it("collapses the record diff to one bar and expands to one unified 3-column table", async () => {
    serveGhost();
    render(<GhostDiffPage />);
    const bar = await screen.findByRole("button", { name: /Inspect record-by-record diff/ });
    expect(bar).toHaveTextContent("Inspect record-by-record diff · Row 1 of 2");
    expect(bar).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId("diff-table")).not.toBeInTheDocument();
    await userEvent.click(bar);
    const table = screen.getByTestId("diff-table");
    expect(within(table).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Field", "Raw DBF", "→ Postgres"]);
    // Default filter: what a naive import would break in this row (NAME only)
    expect(screen.getByRole("button", { name: "Naive import would break (1)" })).toHaveAttribute("aria-pressed", "true");
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(1);
    // One row holds field, raw and typed together: they cannot misalign
    expect(rows[0].children).toHaveLength(3);
    expect(rows[0]).toHaveTextContent("NAME");
    expect(within(rows[0]).getByTestId("naive-cell")).toHaveTextContent("naive → MayagÃ¼ez");
    expect(within(rows[0]).getByTestId("raw-value")).toHaveTextContent("Mayagüez3× space");
    expect(within(rows[0]).getByTestId("typed-value")).toHaveTextContent(/^Mayagüez$/);
    await userEvent.click(screen.getByRole("button", { name: "All fields (2)" }));
    expect(within(screen.getByTestId("diff-table")).getAllByRole("row").slice(1).map((r) => r.children[0].textContent)).toEqual([
      expect.stringContaining("NAME"),
      expect.stringContaining("AMOUNT"),
    ]);
  });

  it("marks affected rows, jumps to the next affected record and to a row number", async () => {
    const page2: GhostPage = { ...GHOST, start_row: 2, records: [GHOST.records[1]] };
    const { calls } = serveGhost(PROOF, { [`GET /api/resurrections/${ID}/ghost?row=2&limit=20`]: { status: 200, body: page2 } });
    render(<GhostDiffPage />);
    await userEvent.click(await screen.findByRole("button", { name: /Inspect record-by-record diff/ }));
    const nav = screen.getByRole("list", { name: "Records" });
    expect(within(nav).getAllByRole("button").map((b) => b.dataset.affected)).toEqual(["true", "true"]);
    expect(within(nav).getAllByTestId("affected-dot")).toHaveLength(2);
    await userEvent.click(screen.getByRole("button", { name: "Next affected record →" }));
    expect(screen.getByRole("button", { name: "2*" })).toHaveAttribute("aria-pressed", "true");
    // Row 2 is flagged deleted: a naive import drops it, so every field breaks
    expect(screen.getByTestId("dropped-note")).toHaveTextContent("Row 2 is flagged deleted");
    expect(screen.getByRole("button", { name: "Naive import would break (2)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Next affected record →" })).toBeDisabled();
    await userEvent.type(screen.getByLabelText("Row"), "2");
    await userEvent.click(screen.getByRole("button", { name: "Go" }));
    expect(calls.map((c) => c.key)).not.toContain(`GET /api/resurrections/${ID}/ghost?row=2&limit=20`); // already loaded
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

  it("turns repeated NUL and space padding into badges", () => {
    expect(paddingSegments("Cuming" + " ".repeat(12))).toEqual([{ kind: "text", text: "Cuming" }, { kind: "pad", char: " ", count: 12 }]);
    expect(paddingSegments("AB" + "\x00".repeat(21))).toEqual([{ kind: "text", text: "AB" }, { kind: "pad", char: "\x00", count: 21 }]);
    expect(paddingSegments("   12.50")).toEqual([{ kind: "pad", char: " ", count: 3 }, { kind: "text", text: "12.50" }]);
    expect(paddingSegments("a b")).toEqual([{ kind: "text", text: "a b" }]); // inner spaces are content
    expect(paddingSegments("    ")).toEqual([{ kind: "pad", char: " ", count: 4 }]);
    expect(paddingSegments("x  \x00\x00")).toEqual([
      { kind: "text", text: "x" }, { kind: "pad", char: " ", count: 2 }, { kind: "pad", char: "\x00", count: 2 },
    ]);
  });
});
