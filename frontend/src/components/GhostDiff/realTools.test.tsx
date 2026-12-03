import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { RealTools } from "../../api";
import { REAL_TOOLS, REAL_TOOLS_CLEAN } from "./ghostFixtures";
import { RealToolsHero, visible } from "./RealTools";

describe("Real tools hero", () => {
  it("shows the backend's headline naming the worst tool, and its subline", () => {
    render(<RealToolsHero data={REAL_TOOLS} />);
    expect(screen.getByTestId("real-headline")).toHaveTextContent(
      "A pandas CSV round trip (default settings) silently altered 3 values in this file. Lazarus: 0.",
    );
    expect(screen.getByTestId("real-subline")).toHaveTextContent(
      "Given the .dbf alone, as files often travel without their .cpg sidecar.",
    );
    expect(screen.getByTestId(`real-tool-${REAL_TOOLS.worst_tool}`)).toHaveAttribute("data-worst", "true");
    expect(screen.getByTestId("real-tool-gdal")).toHaveAttribute("data-worst", "false");
  });

  it("carries no naive-import wording, including in tooltips", () => {
    const { container } = render(<RealToolsHero data={REAL_TOOLS} />);
    expect(container.innerHTML.toLowerCase()).not.toContain("naive");
  });

  it("builds one compact row per tool from the run: name, version, altered count, classes", () => {
    render(<RealToolsHero data={REAL_TOOLS} />);
    expect(screen.getAllByRole("listitem")).toHaveLength(REAL_TOOLS.tools.length);
    for (const t of REAL_TOOLS.tools) {
      const row = screen.getByTestId(`real-tool-${t.tool}`);
      expect(row).toHaveTextContent(t.name);
      expect(within(row).getByTestId("tool-version")).toHaveTextContent(t.version!);
      if (t.status === "ok") {
        expect(within(row).getByTestId("tool-total")).toHaveTextContent(`${t.total_altered!.toLocaleString("en-US")} altered`);
      }
    }
    const csv = screen.getByTestId("real-tool-csv_round_trip");
    expect(within(csv).getByTestId("tool-classes")).toHaveTextContent("(encoding garbled 1 · deleted rows dropped 1 records)");
  });

  it("reports a tool error in its row, not hidden", () => {
    render(<RealToolsHero data={REAL_TOOLS} />);
    const row = screen.getByTestId("real-tool-dbfread_pandas");
    expect(within(row).getByTestId("tool-error")).toHaveTextContent("tool error: UnicodeDecodeError: 'ascii' codec can't decode byte 0xc3");
    expect(within(row).queryByTestId("tool-total")).not.toBeInTheDocument();
  });

  it("shows the proof bar from the worst tool's first real affected value", () => {
    render(<RealToolsHero data={REAL_TOOLS} />);
    const ex = REAL_TOOLS.proof!.example;
    expect(screen.getByTestId("tool-side")).toHaveTextContent("pandas CSV round trip default");
    expect(screen.getByTestId("tool-value")).toHaveTextContent(String(ex.tool));
    expect(screen.getByTestId("lazarus-side")).toHaveTextContent(`Lazarus (UTF-8 · row ${ex.row} · NAME)`);
    expect(screen.getByTestId("lazarus-value")).toHaveTextContent(String(ex.lazarus));
  });

  it("says so when no tool altered anything (0), with no proof bar", () => {
    render(<RealToolsHero data={REAL_TOOLS_CLEAN} />);
    expect(screen.getByTestId("real-headline")).toHaveTextContent("Standard tools read this file correctly. Lazarus agrees: 0 altered.");
    expect(screen.getByTestId("real-subline")).toHaveTextContent("Given the .dbf with its .cpg sidecar.");
    expect(screen.queryByTestId("proof-bar")).not.toBeInTheDocument();
    for (const row of screen.getAllByTestId("tool-total")) expect(row).toHaveTextContent("0 altered");
    expect(screen.queryByTestId("tool-classes")).not.toBeInTheDocument();
  });

  it("uses no fixed numbers, versions or samples: change the data and the hero follows", () => {
    const changed: RealTools = {
      ...REAL_TOOLS,
      headline: "GDAL (default settings) silently altered 12,345 values in this file. Lazarus: 0.",
      worst_tool: "gdal",
      lazarus_encoding: "cp850",
      records: 777,
      fields: 9,
      proof: { tool: "gdal", name: "GDAL (pyogrio)", example: { class: "leading_zeros", row: 41, column: "fips", lazarus: "00042", tool: "42" } },
      tools: REAL_TOOLS.tools.map((t) =>
        t.tool === "gdal" ? { ...t, version: "GDAL 9.9.9 · pyogrio 9.9", total_altered: 12345 } : t,
      ),
    };
    render(<RealToolsHero data={changed} />);
    expect(screen.getByTestId("real-headline")).toHaveTextContent("12,345 values");
    const gdal = screen.getByTestId("real-tool-gdal");
    expect(within(gdal).getByTestId("tool-version")).toHaveTextContent("GDAL 9.9.9 · pyogrio 9.9");
    expect(within(gdal).getByTestId("tool-total")).toHaveTextContent("12,345 altered");
    expect(gdal).toHaveAttribute("data-worst", "true");
    expect(screen.getByTestId("tool-side")).toHaveTextContent("GDAL (pyogrio) default");
    expect(screen.getByTestId("lazarus-side")).toHaveTextContent("Lazarus (cp850 · row 41 · FIPS)");
    expect(screen.getByTestId("tool-value")).toHaveTextContent("42");
    expect(screen.getByText(/777 records × 9 fields/)).toBeInTheDocument();
  });

  it("makes control characters visible", () => {
    expect(visible("O\u0092Brien \u00805")).toBe("O\\x92Brien \\x805");
    expect(visible(null)).toBe("NULL");
    expect(visible("Mayagüez")).toBe("Mayagüez");
  });
});
