import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { mockFetch } from "../../test/fetchMock";
import { GhostDiffPage } from "./GhostDiffPage";
import { ID, REAL_TOOLS, serveGhost } from "./ghostFixtures";
import { RealTools, visible } from "./RealTools";

const URL = `/api/resurrections/${ID}/real-tools`;

describe("Real tools, default settings", () => {
  it("sits under the simulation card on the Ghost Diff page, one row per tool", async () => {
    serveGhost();
    render(<GhostDiffPage />);
    const section = await screen.findByTestId("real-tools");
    expect(within(section).getByRole("heading", { name: "Real tools, default settings" })).toBeInTheDocument();
    const hero = screen.getByTestId("naive-hero");
    expect(hero.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(await within(section).findAllByRole("listitem")).toHaveLength(3);
  });

  it("builds each row from the data: version, total, per-class counts, first example, settings", async () => {
    mockFetch({ [`GET ${URL}`]: { status: 200, body: REAL_TOOLS } });
    render(<RealTools id={ID} />);
    const gdal = await screen.findByTestId("real-tool-gdal");
    expect(gdal).toHaveTextContent("GDAL (pyogrio)");
    expect(within(gdal).getByTestId("tool-version")).toHaveTextContent("GDAL 3.12.4 · pyogrio 0.13.0");
    expect(within(gdal).getByTestId("tool-total")).toHaveTextContent("3 values altered");
    expect(within(gdal).getByTestId("tool-classes")).toHaveTextContent("encoding garbled 1 · deleted rows dropped 1 records");
    // The C1 control character GDAL produced is shown, not swallowed
    expect(within(gdal).getByTestId("tool-example")).toHaveTextContent("row 1 · NAME: O’Brien → O\\x92Brien");
    expect(within(gdal).getByTestId("tool-settings")).toHaveTextContent("settings: defaults, .dbf only");
    expect(gdal).toHaveAttribute("title", expect.stringContaining("pyogrio.read_dataframe(path)"));
  });

  it("reports a tool error honestly instead of hiding the row", async () => {
    mockFetch({ [`GET ${URL}`]: { status: 200, body: REAL_TOOLS } });
    render(<RealTools id={ID} />);
    const row = await screen.findByTestId("real-tool-dbfread_pandas");
    expect(within(row).getByTestId("tool-error")).toHaveTextContent(
      "tool error: UnicodeDecodeError: 'ascii' codec can't decode byte 0xc3",
    );
    expect(within(row).queryByTestId("tool-total")).not.toBeInTheDocument();
    expect(within(row).getByTestId("tool-settings")).toHaveTextContent("settings: defaults, .dbf only");
  });

  it("reports a timeout as a tool error", async () => {
    const timedOut = {
      ...REAL_TOOLS,
      tools: [{ ...REAL_TOOLS.tools[0], status: "error" as const, timed_out: true, error: "timed out after 30 s", total_altered: null, classes: [], first_example: null }],
    };
    mockFetch({ [`GET ${URL}`]: { status: 200, body: timedOut } });
    render(<RealTools id={ID} />);
    expect(await screen.findByTestId("tool-error")).toHaveTextContent("tool error: timed out after 30 s");
  });

  it("says 0 values altered when a tool altered nothing", async () => {
    mockFetch({ [`GET ${URL}`]: { status: 200, body: REAL_TOOLS } });
    render(<RealTools id={ID} />);
    const csv = await screen.findByTestId("real-tool-csv_round_trip");
    expect(within(csv).getByTestId("tool-total")).toHaveTextContent("0 values altered");
    expect(within(csv).queryByTestId("tool-classes")).not.toBeInTheDocument();
    expect(within(csv).queryByTestId("tool-example")).not.toBeInTheDocument();
  });

  it("shows a running line, then an error if the endpoint fails", async () => {
    mockFetch({ [`GET ${URL}`]: { status: 409, body: { detail: "source not stored" } } });
    render(<RealTools id={ID} />);
    expect(screen.getByRole("status")).toHaveTextContent("Running GDAL and pandas on the stored .dbf…");
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not run the real-tool comparison.");
  });

  it("makes control characters visible", () => {
    expect(visible("O\u0092Brien \u00805")).toBe("O\\x92Brien \\x805");
    expect(visible(null)).toBe("NULL");
    expect(visible("Mayagüez")).toBe("Mayagüez");
  });
});

