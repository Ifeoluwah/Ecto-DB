import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { GhostPage, Proof } from "../../api";
import { GhostDiffPage } from "./GhostDiffPage";
import { GHOST, ID, PROOF, REAL_TOOLS, serveGhost } from "./ghostFixtures";
import { brokenFields, paddingSegments } from "./RecordDiff";

describe("Ghost Diff page", () => {
  it("leads with the real-tool hero and no simulation card", async () => {
    serveGhost();
    render(<GhostDiffPage id={ID} />);
    expect(await screen.findByTestId("real-headline")).toHaveTextContent(REAL_TOOLS.headline);
    expect(screen.getByTestId("real-subline")).toHaveTextContent(REAL_TOOLS.subline);
    expect(screen.getByText("Real tools, default settings")).toBeInTheDocument();
    expect(screen.queryByText(/naive/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/simulation/i)).not.toBeInTheDocument();
    expect(document.body.textContent?.toLowerCase()).not.toContain("naive");
  });

  it("places the Resurrection Certificate directly under the hero", async () => {
    serveGhost();
    render(<GhostDiffPage id={ID} />);
    const hero = await screen.findByTestId("real-tools");
    const cert = await screen.findByTestId("ghost-certificate");
    expect(hero.nextElementSibling).toBe(cert);
    expect(within(cert).getByRole("heading", { name: "Resurrection Certificate" })).toBeInTheDocument();
    expect(cert.textContent?.toLowerCase()).not.toContain("cryptographic");
    // The record diff comes after the certificate
    expect(cert.nextElementSibling).toBe(screen.getByTestId("record-diff"));
  });

  it("collapses the record diff to one bar and expands to one unified 3-column table", async () => {
    serveGhost();
    render(<GhostDiffPage id={ID} />);
    const bar = await screen.findByRole("button", { name: /Inspect record-by-record diff/ });
    expect(bar).toHaveTextContent("Inspect record-by-record diff · Row 1 of 2");
    expect(bar).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId("diff-table")).not.toBeInTheDocument();
    await userEvent.click(bar);
    const table = screen.getByTestId("diff-table");
    expect(within(table).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Field", "Raw DBF", "→ Postgres"]);
    // Default filter: fields a real tool altered in this row (NAME only)
    expect(screen.getByRole("radio", { name: "Fields a real tool altered (1)" })).toHaveAttribute("aria-checked", "true");
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(1);
    // One row holds field, raw and typed together: they cannot misalign
    expect(rows[0].children).toHaveLength(3);
    expect(rows[0]).toHaveTextContent("NAME");
    const cell = GHOST.records[0].fields[0].real[0];
    expect(within(rows[0]).getByTestId("real-cell")).toHaveTextContent(`${cell.name} → ${String(cell.value)}`);
    expect(within(rows[0]).getByTestId("raw-value")).toHaveTextContent("Mayagüez3× space");
    expect(within(rows[0]).getByTestId("typed-value")).toHaveTextContent(/^Mayagüez$/);
    await userEvent.click(screen.getByRole("radio", { name: "All fields (2)" }));
    expect(within(screen.getByTestId("diff-table")).getAllByRole("row").slice(1).map((r) => r.children[0].textContent)).toEqual([
      expect.stringContaining("NAME"),
      expect.stringContaining("AMOUNT"),
    ]);
  });

  it("filter counts match the real-tool results", () => {
    // Per record: the fields a tool altered, or every field when a tool left the record out
    expect(GHOST.records.map((r) => brokenFields(r).length)).toEqual([1, 2]);
    // Per tool: its cells in the rows plus the fields of the records it left out = its total
    for (const t of REAL_TOOLS.tools.filter((x) => x.status === "ok")) {
      const cells = GHOST.records.flatMap((r) => r.fields).filter((f) => f.real.some((x) => x.tool === t.tool)).length;
      const dropped = GHOST.records.filter((r) => r.real_missing.includes(t.name)).reduce((n, r) => n + r.fields.length, 0);
      expect(cells + dropped).toBe(t.total_altered);
    }
  });

  it("marks affected rows from the real tools, jumps to the next affected record and to a row number", async () => {
    const page2: GhostPage = { ...GHOST, start_row: 2, records: [GHOST.records[1]] };
    const { calls } = serveGhost(PROOF, {
      [`GET /api/resurrections/${ID}/ghost?row=2&limit=20`]: { status: 200, body: page2 },
      [`GET /api/resurrections/${ID}/real-tools`]: { status: 200, body: { ...REAL_TOOLS, affected_rows: [2] } },
    });
    render(<GhostDiffPage id={ID} />);
    await userEvent.click(await screen.findByRole("button", { name: /Inspect record-by-record diff/ }));
    const nav = screen.getByRole("list", { name: "Records" });
    // Dots follow the real-tool affected rows, not anything computed in the page
    expect(within(nav).getAllByRole("button").map((b) => b.dataset.affected)).toEqual(["false", "true"]);
    expect(within(nav).getAllByTestId("affected-dot")).toHaveLength(1);
    await userEvent.click(screen.getByRole("button", { name: "Next affected record →" }));
    expect(screen.getByRole("button", { name: "2*" })).toHaveAttribute("aria-pressed", "true");
    // Row 2 is flagged deleted and the tools that ran left it out, so every field counts
    expect(screen.getByTestId("dropped-note")).toHaveTextContent(
      "Row 2 is flagged deleted in the source: GDAL (pyogrio) and pandas CSV round trip left it out. Lazarus keeps it, flagged.",
    );
    expect(screen.getByRole("radio", { name: "Fields a real tool altered (2)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Next affected record →" })).toBeDisabled();
    await userEvent.type(screen.getByLabelText("Row"), "2");
    await userEvent.click(screen.getByRole("button", { name: "Go" }));
    expect(calls.map((c) => c.key)).not.toContain(`GET /api/resurrections/${ID}/ghost?row=2&limit=20`); // already loaded
  });

  it("shows the certificate with checks, proof grid, chain and manifest download", async () => {
    serveGhost();
    render(<GhostDiffPage id={ID} />);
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
    expect(within(cert).getByRole("link", { name: "Download manifest" })).toHaveAttribute(
      "href", `/api/resurrections/${ID}/manifest`
    );
    // Next to it, for a verified resurrection: the verified SQL export
    const sql = within(cert).getByRole("link", { name: "Download verified SQL" });
    expect(sql).toHaveAttribute("href", `/api/resurrections/${ID}/export.sql`);
    expect(sql).toHaveAttribute("download");
    expect(within(cert).getByRole("link", { name: "Download manifest" }).nextElementSibling).toBe(sql);
  });

  it("shows ✓ VERIFIED with the emerald accent only when verification passed", async () => {
    serveGhost();
    render(<GhostDiffPage id={ID} />);
    const cert = await screen.findByTestId("ghost-certificate");
    const pill = within(cert).getByTestId("cert-status");
    expect(pill).toHaveAttribute("data-state", "verified");
    expect(pill).toHaveTextContent("✓ Verified");
    expect(within(cert).getByText("Hash-based verification")).toBeInTheDocument();
    expect(cert.className).toContain("border-t-emerald-400");
    expect(within(cert).getByTestId("certificate-glow")).toBeInTheDocument();
    expect(within(cert).getByRole("button", { name: "Copy proof" })).toBeInTheDocument();
    expect(within(cert).getByRole("button", { name: "Copy checksum" })).toBeInTheDocument();
    expect(within(cert).getByTestId("ghost-table-checksum")).toHaveTextContent(PROOF.table_checksum);
    // The Lazarus row in the hero follows the same verification
    expect(screen.getByTestId("lazarus-row")).toHaveAttribute("data-state", "pass");
  });

  it("shows a red FAILED pill and no glow when a check failed", async () => {
    const failed: Proof = {
      ...PROOF,
      all_match: false,
      checks: { ...PROOF.checks, round_trip_ok: false },
      check_results: PROOF.check_results.map((c) => (c.id === "round_trip" ? { ...c, passed: false } : c)),
    };
    serveGhost(failed);
    render(<GhostDiffPage id={ID} />);
    const cert = await screen.findByTestId("ghost-certificate");
    // Not verified: no verified SQL to download (the API would refuse it with 409)
    expect(within(cert).queryByRole("link", { name: "Download verified SQL" })).not.toBeInTheDocument();
    expect(within(cert).getByTestId("cert-status")).toHaveAttribute("data-state", "failed");
    expect(within(cert).getByTestId("cert-status")).toHaveTextContent("Failed");
    expect(within(cert).queryByTestId("certificate-glow")).not.toBeInTheDocument();
    expect(cert.className).toContain("border-t-blood");
    expect(screen.getByTestId("lazarus-row")).toHaveAttribute("data-state", "fail");
    expect(screen.getByTestId("lazarus-detail")).toHaveTextContent("verification failed: round trip");
  });

  it("never says cryptographic, attestation or signed on the page", async () => {
    serveGhost();
    const { container } = render(<GhostDiffPage id={ID} />);
    await screen.findByTestId("ghost-certificate");
    const html = container.innerHTML.toLowerCase();
    expect(html).not.toMatch(/cryptograph/);
    expect(html).not.toMatch(/attestation/);
    expect(html).not.toMatch(/\bsigned\b/); // "unsigned" (the honest manifest label) is allowed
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
    render(<GhostDiffPage id={ID} />);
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
    render(<GhostDiffPage id={ID} />);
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
