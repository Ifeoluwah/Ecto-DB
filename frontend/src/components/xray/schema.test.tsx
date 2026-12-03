import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { ResurrectionDetail } from "../../api";
import { makeDetail } from "../../test/dbfFixture";
import { mockFetch } from "../../test/fetchMock";
import { setReducedMotion } from "../../test/setup";
import { XRay } from "./XRay";

// 12 fields: 5 text, 4 numeric, 2 date, 1 logical
const FIELDS = [
  { name: "STATEFP", type: "C", length: 2, decimals: 0 },
  { name: "COUNTYFP", type: "C", length: 3, decimals: 0 },
  { name: "NAME", type: "C", length: 20, decimals: 0 },
  { name: "LSAD", type: "C", length: 2, decimals: 0 },
  { name: "MTFCC", type: "C", length: 5, decimals: 0 },
  { name: "ALAND", type: "N", length: 14, decimals: 0 },
  { name: "AWATER", type: "N", length: 14, decimals: 0 },
  { name: "LAT", type: "N", length: 11, decimals: 7 },
  { name: "PRICE", type: "N", length: 8, decimals: 2, fallback: true },
  { name: "BORN", type: "D", length: 8, decimals: 0 },
  { name: "DIED", type: "D", length: 8, decimals: 0 },
  { name: "ALIVE", type: "L", length: 1, decimals: 0 },
];

function detail(): ResurrectionDetail {
  const d = makeDetail({ fields: FIELDS });
  return {
    ...d,
    // The live table's types: PRICE fell back to text, as the loader recorded.
    columns: FIELDS.map((f) => ({
      name: f.name.toLowerCase(),
      data_type: f.fallback ? "TEXT" : ({ C: "TEXT", N: "NUMERIC", D: "DATE", L: "BOOLEAN" } as Record<string, string>)[f.type],
    })),
  };
}

async function open(d: ResurrectionDetail = detail()) {
  setReducedMotion(true);
  mockFetch({
    [`GET /api/resurrections/${d.id}`]: { status: 200, body: d },
    [`GET /api/resurrections/${d.id}/proof`]: { status: 409, body: { detail: "not stored" } },
  });
  render(<XRay id={d.id} />);
  await screen.findByRole("heading", { name: "Hex-to-Soul X-Ray" });
}

const rowNames = () =>
  Array.from(document.querySelectorAll<HTMLElement>('[data-testid^="field-row-"]')).map((r) =>
    r.dataset.testid!.slice("field-row-".length)
  );
const row = (name: string) => screen.getByTestId(`field-row-${name}`);
const hexCells = (group: string) => Array.from(document.querySelectorAll<HTMLElement>(`[data-group="${group}"][data-span]`));

describe("schema inspector", () => {
  it("shows 8 of N rows by default, with a fade and a Show all footer", async () => {
    await open();
    expect(rowNames()).toEqual(["STATEFP", "COUNTYFP", "NAME", "LSAD", "MTFCC", "ALAND", "AWATER", "LAT"]);
    expect(screen.getByTestId("schema-footer")).toHaveTextContent("8 of 12 fields · Show all");
    await userEvent.click(screen.getByRole("button", { name: "Show all" }));
    expect(rowNames()).toHaveLength(12);
    expect(screen.getByTestId("schema-footer")).toHaveTextContent("12 fields · Show fewer");
  });

  it("shows exact DBF types, byte ranges within the record and actual Postgres types", async () => {
    await open();
    await userEvent.click(screen.getByRole("button", { name: "Show all" }));
    expect(within(row("STATEFP")).getByTestId("byte-range")).toHaveTextContent("bytes 1–2");
    expect(within(row("COUNTYFP")).getByTestId("byte-range")).toHaveTextContent("bytes 3–5");
    expect(within(row("LAT")).getByTestId("dbf-type")).toHaveTextContent("N(11,7)");
    expect(within(row("ALAND")).getByTestId("dbf-type")).toHaveTextContent("N(14)");
    expect(within(row("BORN")).getByTestId("dbf-type")).toHaveTextContent(/^D$/);
    expect(within(row("PRICE")).getByTestId("pg-type")).toHaveTextContent("TEXT");
    expect(within(row("BORN")).getByTestId("pg-type")).toHaveTextContent("DATE");
    expect(within(row("ALIVE")).getByTestId("pg-type")).toHaveTextContent("BOOLEAN");
    // Only what the parser did: no inference wording or type-change claims
    expect(screen.queryByText(/Inferred/)).not.toBeInTheDocument();
    expect(screen.queryByText(/fallback/i)).not.toBeInTheDocument();
  });

  it("searches by legacy name, Postgres name and type", async () => {
    await open();
    const box = screen.getByLabelText("Search fields");
    await userEvent.type(box, "water");
    expect(rowNames()).toEqual(["AWATER"]);
    await userEvent.clear(box);
    await userEvent.type(box, "date");
    expect(rowNames()).toEqual(["BORN", "DIED"]);
    await userEvent.clear(box);
    await userEvent.type(box, "N(11");
    expect(rowNames()).toEqual(["LAT"]);
    await userEvent.clear(box);
    await userEvent.type(box, "boolean");
    expect(rowNames()).toEqual(["ALIVE"]);
    await userEvent.clear(box);
    await userEvent.type(box, "zzz");
    expect(rowNames()).toEqual([]);
    expect(screen.getByText("No fields match.")).toBeInTheDocument();
  });

  it("filters by type chips with real counts, hiding empty chips", async () => {
    await open(); // 5 text, 4 numeric, 2 date, 1 logical
    const label = (id: string) => screen.getByTestId(`chip-${id}`).textContent;
    expect(label("all")).toBe("All 12");
    expect(label("text")).toBe("Text 5");
    expect(label("numeric")).toBe("Numeric 4");
    expect(label("date")).toBe("Date 2");
    expect(label("logical")).toBe("Logical 1");
    await userEvent.click(screen.getByTestId("chip-numeric"));
    expect(screen.getByTestId("chip-numeric")).toHaveAttribute("aria-pressed", "true");
    expect(rowNames()).toEqual(["ALAND", "AWATER", "LAT", "PRICE"]);
    expect(screen.getByTestId("schema-footer")).toHaveTextContent("4 of 12 fields");
  });

  it("hides chips with no fields", async () => {
    await open({ ...makeDetail(), columns: null }); // NAME (C) and TEL_NO (N) only
    expect(screen.queryByTestId("chip-date")).not.toBeInTheDocument();
    expect(screen.queryByTestId("chip-logical")).not.toBeInTheDocument();
    expect(screen.getByTestId("chip-text")).toHaveTextContent("Text 1");
  });

  it("clicking a row accents it, auto-expands the hex view and highlights its bytes", async () => {
    await open();
    expect(screen.getByTestId("hex-panel")).toHaveAttribute("data-expanded", "false");
    await userEvent.click(row("MTFCC"));
    expect(row("MTFCC")).toHaveAttribute("aria-selected", "true");
    expect(row("MTFCC").className).toContain("border-l-ghost");
    expect(screen.getByTestId("hex-panel")).toHaveAttribute("data-expanded", "true");
    fireEvent.mouseLeave(row("MTFCC"));
    const cells = hexCells("field:MTFCC");
    expect(cells.length).toBeGreaterThan(0);
    expect(cells.every((c) => c.dataset.active === "true")).toBe(true);
  });

  it("pins the selected row at the top while collapsed", async () => {
    await open();
    await userEvent.click(screen.getByRole("button", { name: "Show all" }));
    await userEvent.click(row("DIED")); // row 11, outside the first 8
    await userEvent.click(screen.getByRole("button", { name: "Show fewer" }));
    const names = rowNames();
    expect(names).toHaveLength(8);
    expect(names[0]).toBe("DIED");
    expect(names.slice(1)).toEqual(["STATEFP", "COUNTYFP", "NAME", "LSAD", "MTFCC", "ALAND", "AWATER"]);
  });

  it("steps through fields with Up/Down and moves the hex highlight live", async () => {
    await open();
    const grid = screen.getByTestId("schema-grid");
    grid.focus();
    await userEvent.keyboard("{ArrowDown}");
    expect(row("STATEFP")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("hex-panel")).toHaveAttribute("data-expanded", "true");
    await userEvent.keyboard("{ArrowDown}{ArrowDown}");
    expect(row("NAME")).toHaveAttribute("aria-selected", "true");
    expect(hexCells("field:NAME").every((c) => c.dataset.active === "true")).toBe(true);
    expect(hexCells("field:STATEFP").every((c) => c.dataset.active === "false")).toBe(true);
    await userEvent.keyboard("{ArrowUp}");
    expect(row("COUNTYFP")).toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("{ArrowUp}{ArrowUp}{ArrowUp}");
    expect(row("STATEFP")).toHaveAttribute("aria-selected", "true"); // stops at the first field
  });
});
