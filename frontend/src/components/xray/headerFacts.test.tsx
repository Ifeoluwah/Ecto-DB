import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { ResurrectionDetail } from "../../api";
import { asArray, type Span } from "../../api";
import { buildModel } from "../../lib/byteMap";
import { makeDetail } from "../../test/dbfFixture";
import { mockFetch } from "../../test/fetchMock";
import { setReducedMotion } from "../../test/setup";
import { offsetTag } from "./HeaderFacts";
import { XRay } from "./XRay";

async function open(d: ResurrectionDetail = makeDetail()) {
  setReducedMotion(true);
  mockFetch({
    [`GET /api/resurrections/${d.id}`]: { status: 200, body: d },
    [`GET /api/resurrections/${d.id}/proof`]: { status: 409, body: { detail: "not stored" } },
  });
  render(<XRay id={d.id} />);
  await screen.findByRole("heading", { name: "Hex-to-Soul X-Ray" });
}

const cell = (label: string) => document.querySelector<HTMLElement>(`[data-fact="${label}"]`)!;
const tagOf = (label: string) => within(cell(label)).queryByTestId("offset-tag")?.textContent ?? null;
const twelve = () =>
  makeDetail({ fields: Array.from({ length: 12 }, (_, i) => ({ name: `F${i}`, type: "C", length: 3, decimals: 0 })) });

describe("Header facts bento card", () => {
  it("renders every fact with the offset tag of where it lives in the header", async () => {
    await open();
    expect(Array.from(document.querySelectorAll<HTMLElement>("[data-fact]")).map((c) => c.dataset.fact)).toEqual([
      "Version", "Last update", "Record count", "Header length",
      "Record length", "Header terminator", "Language byte", "Encoding",
    ]);
    expect(tagOf("Version")).toBe("0x00");
    expect(tagOf("Last update")).toBe("0x01–03");
    expect(tagOf("Record count")).toBe("0x04–07");
    expect(tagOf("Header length")).toBe("0x08–09");
    expect(tagOf("Record length")).toBe("0x0A–0B");
    expect(tagOf("Language byte")).toBe("0x1D");
    expect(tagOf("Encoding")).toBe("from 0x1D");
    // 2 fields: 32 + 2 × 32 bytes of descriptors, so the terminator is at 96
    expect(tagOf("Header terminator")).toBe("0x60");
    expect(cell("Header terminator")).toHaveTextContent("0x0D at offset 96");
    expect(cell("Record count")).toHaveTextContent("1");
    expect(within(cell("Encoding")).getByText("Header-Extracted")).toBeInTheDocument();
  });

  it("computes the terminator offset per file", async () => {
    await open(twelve()); // 32 + 12 × 32 = 416 = 0x1A0
    expect(tagOf("Header terminator")).toBe("0x1A0");
    expect(cell("Header terminator")).toHaveTextContent("0x0D at offset 416");
    expect(tagOf("Header length")).toBe("0x08–09");
  });

  it("derives tags from the byte map, not fixed offsets", () => {
    const spans = buildModel(asArray<Span>(makeDetail().byte_map)).spans;
    expect(offsetTag(spans, "header:record_count")).toBe("0x04–07");
    expect(offsetTag(spans, "header:nonexistent")).toBeNull();
    const shifted = spans.map((s) => (s.groupKey === "header:version" ? { ...s, offset: 300 } : s));
    expect(offsetTag(shifted, "header:version")).toBe("0x12C");
  });

  it("hover is a faint tint; selected adds the emerald bar; no thick outlines", async () => {
    await open();
    const version = cell("Version");
    expect(version.className).not.toMatch(/outline-2|shadow-glow|rounded-md/);
    fireEvent.mouseEnter(version);
    expect(version).toHaveAttribute("data-active", "true");
    expect(version.className).toContain("bg-white/[0.03]");
    expect(version.className).not.toContain("bg-emerald-400/[0.08]");
    fireEvent.mouseLeave(version);
    await userEvent.click(version);
    expect(version).toHaveAttribute("data-selected", "true");
    expect(version.className).toContain("bg-emerald-400/[0.08]");
    expect(version.className).toContain("border-l-emerald-400");
    expect(cell("Record count").className).toContain("border-l-transparent");
  });

  it("clicking a cell auto-expands the hex view and highlights its bytes", async () => {
    await open();
    expect(screen.getByTestId("hex-panel")).toHaveAttribute("data-expanded", "false");
    await userEvent.click(cell("Header terminator"));
    expect(screen.getByTestId("hex-panel")).toHaveAttribute("data-expanded", "true");
    fireEvent.mouseLeave(cell("Header terminator"));
    const bytes = Array.from(document.querySelectorAll<HTMLElement>('[data-group="header:terminator"][data-span]'));
    expect(bytes.length).toBe(2); // hex and ASCII columns
    expect(bytes.every((b) => b.dataset.active === "true")).toBe(true);
  });

  it("uses soft badges and an 11px uppercase section title", async () => {
    await open();
    const badge = within(screen.getByRole("region", { name: "Header facts" })).getAllByText("Header-Extracted")[0];
    expect(badge.className).toContain("bg-emerald-500/10");
    expect(badge.className).toContain("text-emerald-300");
    expect(badge.className).toContain("border-emerald-500/20");
    expect(badge.className).toContain("text-[11px]");
    expect(badge.className).toContain("uppercase");
    const title = screen.getByRole("heading", { name: "Header facts" });
    expect(title.className).toContain("text-[11px]");
    expect(title.className).toContain("tracking-wider");
    // The separate encoding box is gone: the footer is inside the card
    expect(screen.getByTestId("encoding-footer").closest("section")).toBe(screen.getByRole("region", { name: "Header facts" }));
  });
});
