import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Proof, RealTools } from "../../api";
import type { ProofState } from "../../lib/useProof";
import { PROOF, REAL_TOOLS, REAL_TOOLS_CLEAN } from "./ghostFixtures";
import { lazarusStatus, RealToolsHero, splitError, toolDetails, valueParts, visible } from "./RealTools";

const READY: ProofState = { kind: "ready", proof: PROOF };
const failedProof = (): Proof => ({
  ...PROOF,
  all_match: false,
  check_results: PROOF.check_results.map((c) => (c.id === "checksum" ? { ...c, passed: false } : c)),
});

describe("Real tools hero", () => {
  it("shows the two-tone headline from the tool totals, and the eyebrow", () => {
    render(<RealToolsHero data={REAL_TOOLS} verification={READY} />);
    // N is the most any one tool altered, from the data
    const worst = Math.max(...REAL_TOOLS.tools.filter((t) => t.status === "ok").map((t) => t.total_altered ?? 0));
    expect(screen.getByTestId("real-headline")).toHaveTextContent(`Standard tools altered ${worst.toLocaleString("en-US")} values. Lazarus: 0.`);
    expect(screen.getByTestId("real-headline-lazarus")).toHaveTextContent("Lazarus: 0.");
    expect(screen.getByTestId("real-headline-lazarus").className).toContain("text-ghost");
    // The .cpg line is the card's eyebrow, from the settings the tools ran with; no separate subline
    expect(screen.getByTestId("real-eyebrow")).toHaveTextContent("Benchmark · default settings · no .cpg");
    expect(screen.queryByTestId("real-subline")).not.toBeInTheDocument();
  });

  it("builds one aligned row per tool from the run: name, ⓘ details, pills, bar, count", () => {
    render(<RealToolsHero data={REAL_TOOLS} verification={READY} />);
    const ok = REAL_TOOLS.tools.filter((t) => t.status === "ok");
    const max = Math.max(...ok.map((t) => t.total_altered!));
    for (const t of REAL_TOOLS.tools) {
      const row = screen.getByTestId(`real-tool-${t.tool}`);
      expect(row).toHaveTextContent(t.name);
      const info = within(row).getByTestId("tool-info");
      expect(info).toHaveAttribute("title", toolDetails(t));
      expect(info.getAttribute("title")).toContain(t.version!);
      expect(info.getAttribute("title")).toContain(t.settings.call);
      if (t.status !== "ok") continue;
      // One pill per class with a count, from the results
      const pills = within(row).queryAllByTestId(/^pill-/).map((p) => p.dataset.testid);
      expect(pills).toEqual(t.classes.filter((c) => c.count > 0).map((c) => `pill-${c.id}`));
      // Bar proportional to the worst tool
      expect(within(row).getByTestId("tool-bar")).toHaveAttribute("data-share", ((t.total_altered! / max) * 100).toFixed(2));
      expect(within(row).getByTestId("tool-total")).toHaveTextContent(`${t.total_altered!.toLocaleString("en-US")} altered`);
    }
    const csv = screen.getByTestId("real-tool-csv_round_trip");
    expect(within(csv).getByTestId("pill-encoding")).toHaveTextContent("1 encoding");
    expect(within(csv).getByTestId("pill-deleted")).toHaveTextContent("1 deleted row dropped");
    expect(csv).toHaveAttribute("data-worst", "true");
  });

  it("splits each bar by damage class: widths from the counts, palette colours, exact counts on hover", () => {
    render(<RealToolsHero data={REAL_TOOLS} verification={READY} />);
    const tone: Record<string, string> = {
      encoding: "bg-rose-400", leading_zeros: "bg-amber", number_format: "bg-amber-300",
      float: "bg-amber-300", deleted: "bg-zinc-500", other: "bg-zinc-500",
    };
    for (const t of REAL_TOOLS.tools.filter((x) => x.status === "ok" && (x.total_altered ?? 0) > 0)) {
      const bar = within(screen.getByTestId(`real-tool-${t.tool}`)).getByTestId("tool-bar");
      const present = t.classes.filter((c) => c.count > 0);
      const segments = within(bar).getAllByTestId(/^segment-/);
      expect(segments.map((s) => s.dataset.testid)).toEqual(present.map((c) => `segment-${c.id}`));
      let total = 0;
      for (const c of present) {
        const seg = within(bar).getByTestId(`segment-${c.id}`);
        // A dropped deleted record costs one value per field, as in the tool's total
        const values = c.id === "deleted" ? c.count * REAL_TOOLS.fields : c.count;
        total += values;
        expect(seg).toHaveAttribute("data-values", String(values));
        expect(seg.style.width).toBe(`${(values / t.total_altered!) * 100}%`);
        expect(seg.className).toContain(tone[c.id]);
        expect(seg.getAttribute("title")).toMatch(new RegExp(`^${c.count.toLocaleString("en-US")} `));
      }
      expect(total).toBe(t.total_altered); // the segments fill the bar exactly
    }
    const deleted = within(screen.getByTestId("real-tool-csv_round_trip")).getByTestId("segment-deleted");
    expect(deleted).toHaveAttribute("title", `1 deleted row dropped (${REAL_TOOLS.fields} values)`);
  });

  it("puts a tiny legend in the VALUES header", () => {
    render(<RealToolsHero data={REAL_TOOLS} verification={READY} />);
    const legend = screen.getByTestId("bar-legend");
    expect(legend.closest("th")).toHaveTextContent(/^Values/);
    expect([...legend.children].map((c) => c.textContent)).toEqual(["encoding", "leading zeros", "number format", "other"]);
    expect(legend.querySelectorAll(".bg-rose-400, .bg-amber, .bg-amber-300, .bg-zinc-500")).toHaveLength(4);
  });

  it("shows the cells compared as a small badge at the top right, not a bottom line", () => {
    render(<RealToolsHero data={REAL_TOOLS} verification={READY} />);
    const badge = screen.getByTestId("cells-compared");
    expect(badge.parentElement).toBe(screen.getByTestId("real-eyebrow").parentElement);
    expect(badge.className).toContain("text-zinc-400");
    expect(screen.getByTestId("real-tools").lastElementChild).not.toBe(badge);
  });

  it("shows a failed tool's actual error type and message, a dashed failed bar and 'Failed'", () => {
    render(<RealToolsHero data={REAL_TOOLS} verification={READY} />);
    const t = REAL_TOOLS.tools.find((x) => x.status === "error")!;
    const row = screen.getByTestId(`real-tool-${t.tool}`);
    const pill = within(row).getByTestId("tool-error");
    expect(pill.textContent).toBe(t.error_type); // the error type only
    expect(pill).toHaveAttribute("title", t.error); // the full message on hover
    expect(within(row).getByTestId("tool-bar")).toHaveAttribute("data-share", "failed");
    expect(within(row).getByTestId("tool-bar").className).toContain("border-dashed");
    expect(within(row).getByTestId("tool-total")).toHaveTextContent("Failed");
    expect(splitError({ error: "Timeout: x", error_type: null })).toEqual({ type: "Timeout", message: "x" });
  });

  it("pins Lazarus last and reflects the real verification state", () => {
    const { rerender } = render(<RealToolsHero data={REAL_TOOLS} verification={READY} />);
    const rows = screen.getAllByRole("row");
    expect(rows[rows.length - 1]).toBe(screen.getByTestId("lazarus-row"));
    expect(screen.getByTestId("lazarus-row")).toHaveAttribute("data-state", "pass");
    expect(screen.getByTestId("lazarus-count")).toHaveTextContent("0 altered");
    expect(screen.getByTestId("lazarus-detail")).toHaveTextContent("verified ✓");
    expect(screen.getByTestId("lazarus-detail")).toHaveAttribute("title", "checksum + round trip");

    rerender(<RealToolsHero data={REAL_TOOLS} verification={{ kind: "ready", proof: failedProof() }} />);
    expect(screen.getByTestId("lazarus-row")).toHaveAttribute("data-state", "fail");
    expect(screen.getByTestId("lazarus-detail")).toHaveTextContent("verification failed: checksum");
    expect(screen.getByTestId("lazarus-count")).toHaveTextContent("Failed");
    expect(screen.getByTestId("lazarus-detail")).not.toHaveTextContent("verified ✓");

    rerender(<RealToolsHero data={REAL_TOOLS} verification={{ kind: "loading" }} />);
    expect(screen.getByTestId("lazarus-detail")).toHaveTextContent("verifying…");
    rerender(<RealToolsHero data={REAL_TOOLS} verification={{ kind: "error", message: "verification did not complete (timed out after 30 s)" }} />);
    expect(screen.getByTestId("lazarus-detail")).toHaveTextContent("timed out after 30 s");
    rerender(<RealToolsHero data={{ ...REAL_TOOLS, lazarus_altered: null }} verification={READY} />);
    expect(screen.getByTestId("lazarus-detail")).toHaveTextContent("no verified certificate yet");
    expect(lazarusStatus(null, 0).tone).toBe("pending");
  });

  it("shows the sample diff from the worst tool's first real affected value and the encoding it used", () => {
    render(<RealToolsHero data={REAL_TOOLS} verification={READY} />);
    const ex = REAL_TOOLS.proof!.example;
    const tool = REAL_TOOLS.tools.find((t) => t.tool === REAL_TOOLS.proof!.tool)!;
    expect(screen.getByTestId("tool-side")).toHaveTextContent(`${tool.name} · ${tool.encoding_used}`);
    expect(screen.getByTestId("tool-side")).not.toHaveTextContent("default");
    expect(screen.getByTestId("tool-value")).toHaveTextContent(String(ex.tool));
    expect(screen.getByTestId("lazarus-side")).toHaveTextContent(`Lazarus · UTF-8 · row ${ex.row} · NAME`);
    expect(screen.getByTestId("lazarus-value")).toHaveTextContent(String(ex.lazarus));
  });

  it("says so when no tool altered anything (0), with no sample diff", () => {
    render(<RealToolsHero data={REAL_TOOLS_CLEAN} verification={READY} />);
    expect(screen.getByTestId("real-headline")).toHaveTextContent("Standard tools read this file correctly. Lazarus: 0.");
    expect(screen.getByTestId("real-eyebrow")).toHaveTextContent("Benchmark · default settings · with .cpg"); // these tools had the .cpg
    expect(screen.queryByTestId("proof-bar")).not.toBeInTheDocument();
    for (const t of REAL_TOOLS_CLEAN.tools) {
      const row = screen.getByTestId(`real-tool-${t.tool}`);
      expect(within(row).getByTestId("tool-total")).toHaveTextContent("0 altered");
      expect(within(row).queryAllByTestId(/^pill-/)).toHaveLength(0);
      expect(within(row).getByTestId("tool-bar")).toHaveAttribute("data-share", "0.00");
    }
  });

  it("uses no fixed numbers, versions, errors or samples: change the data and the hero follows", () => {
    const changed: RealTools = {
      ...REAL_TOOLS,
      headline_parts: ["Standard tools silently altered up to 12,345 values.", "Lazarus altered 0."],
      worst_tool: "gdal",
      lazarus_encoding: "cp850",
      records: 777,
      fields: 9,
      proof: { tool: "gdal", name: "GDAL (pyogrio)", example: { class: "leading_zeros", row: 41, column: "fips", lazarus: "00042", tool: "42" } },
      tools: REAL_TOOLS.tools.map((t) =>
        t.tool === "gdal"
          ? { ...t, version: "GDAL 9.9.9 · pyogrio 9.9", encoding_used: "CP437", total_altered: 12345,
              classes: t.classes.map((c) => ({ ...c, count: c.id === "number_format" ? 12345 : 0 })) }
          : t.status === "error" ? { ...t, error_type: "ValueError", error: "ValueError: bad header" } : t,
      ),
    };
    render(<RealToolsHero data={changed} verification={READY} />);
    expect(screen.getByTestId("real-headline")).toHaveTextContent("Standard tools altered 12,345 values. Lazarus: 0.");
    const gdal = screen.getByTestId("real-tool-gdal");
    expect(within(gdal).getByTestId("tool-info").getAttribute("title")).toContain("GDAL 9.9.9 · pyogrio 9.9");
    expect(within(gdal).getByTestId("pill-number_format")).toHaveTextContent("12,345 numbers reformatted");
    expect(within(gdal).getByTestId("tool-total")).toHaveTextContent("12,345 altered");
    expect(within(gdal).getByTestId("tool-bar")).toHaveAttribute("data-share", "100.00");
    expect(screen.getByTestId("tool-side")).toHaveTextContent("GDAL (pyogrio) · CP437");
    expect(screen.getByTestId("lazarus-side")).toHaveTextContent("Lazarus · cp850 · row 41 · FIPS");
    const err = within(screen.getByTestId("real-tool-dbfread_pandas")).getByTestId("tool-error");
    expect(err).toHaveTextContent("ValueError");
    expect(err).toHaveAttribute("title", "ValueError: bad header");
    // Footer: 777 × 9 = 6,993 cells, compact, with the exact count on hover
    expect(screen.getByTestId("cells-compared")).toHaveTextContent("7K cells compared");
    expect(screen.getByTestId("cells-compared")).toHaveAttribute("title", "6,993 cells: 777 records × 9 fields, compared with Lazarus cell by cell");
  });

  it("carries no naive-import or forbidden wording, tooltips included", () => {
    const { container } = render(<RealToolsHero data={REAL_TOOLS} verification={READY} />);
    const html = container.innerHTML.toLowerCase();
    for (const word of [/naive/, /cryptograph/, /attestation/, /\bsigned\b/, /fuzz/]) expect(html).not.toMatch(word);
  });

  it("makes control characters visible as hex: chips on the page, [92] in tooltips, never \\x escapes", () => {
    expect(visible("O\u0092Brien \u00805")).toBe("O[92]Brien [80]5");
    expect(visible(null)).toBe("NULL");
    expect(visible("Mayagüez")).toBe("Mayagüez");
    expect(valueParts("O\u0092Brien")).toEqual([{ text: "O" }, { hex: "92" }, { text: "Brien" }]);
    const garbled = { ...REAL_TOOLS, proof: { ...REAL_TOOLS.proof!, example: { ...REAL_TOOLS.proof!.example, tool: "Bishop Bonner\u0086s" } } };
    render(<RealToolsHero data={garbled} verification={READY} />);
    const value = screen.getByTestId("tool-value");
    const chip = within(value).getByTestId("hex-chip");
    expect(chip).toHaveTextContent("86");
    expect(chip.className).toContain("border");
    expect(value.textContent).toBe("Bishop Bonner86s");
    expect(value.innerHTML).not.toContain("\\x");
    expect(value).toHaveAttribute("title", "Bishop Bonner[86]s");
  });
});
