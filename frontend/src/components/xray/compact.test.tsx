import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { ResurrectionDetail } from "../../api";
import { makeDetail } from "../../test/dbfFixture";
import { mockFetch } from "../../test/fetchMock";
import { setReducedMotion } from "../../test/setup";
import { compactRows } from "./HexDump";
import { XRay } from "./XRay";

async function open(detail: ResurrectionDetail = makeDetail()) {
  setReducedMotion(true);
  mockFetch({
    [`GET /api/resurrections/${detail.id}`]: { status: 200, body: detail },
    [`POST /api/resurrections/${detail.id}/labels`]: { status: 503, body: { detail: "none" } },
  });
  render(<XRay id={detail.id} />);
  await screen.findByRole("heading", { name: "Hex-to-Soul X-Ray" });
}

const panel = () => screen.getByTestId("hex-panel");
const renderedRows = () => Array.from(document.querySelectorAll<HTMLElement>('[data-testid^="hex-row-"]'))
  .map((r) => r.dataset.testid!)
  .filter((id) => /^hex-row-\d+$/.test(id))
  .map((id) => Number(id.slice("hex-row-".length)));
const cells = (group: string) => Array.from(document.querySelectorAll<HTMLElement>(`[data-group="${group}"][data-span]`));

/** The fixture's 128 bytes padded to 4,096 (the most the X-Ray keeps): 256 rows. */
function bigDetail(): ResurrectionDetail {
  const d = makeDetail();
  const raw = Uint8Array.from(atob(d.raw_header_bytes), (c) => c.charCodeAt(0));
  const big = new Uint8Array(4096);
  big.set(raw);
  let s = "";
  big.forEach((b) => (s += String.fromCharCode(b)));
  return { ...d, raw_header_bytes: btoa(s) };
}

describe("compact rows", () => {
  it("shows the header start and the first record, 6 rows in all", () => {
    expect(compactRows(256, 577)).toEqual([0, 1, 2, 36, 37, 38]); // Census: records start at row 36
    expect(compactRows(8, 97)).toEqual([0, 1, 2, 3, 6, 7]); // short file: filled from the top
    expect(compactRows(4, 33)).toEqual([0, 1, 2, 3]);
    expect(compactRows(10, null)).toEqual([0, 1, 2, 3, 4, 5]);
  });
});

describe("X-Ray layout", () => {
  it("puts the Resurrection Certificate at the top", async () => {
    await open();
    const cert = screen.getByTestId("certificate-panel");
    expect(cert.compareDocumentPosition(panel()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(cert.closest('[data-testid="xray"]')).not.toBeNull();
  });

  it("is collapsed by default to a compact card with a one-line summary", async () => {
    await open();
    expect(panel()).toHaveAttribute("data-expanded", "false");
    expect(screen.getByRole("group", { name: /Hex dump/ })).toHaveAttribute("data-mode", "compact");
    expect(renderedRows()).toEqual([0, 1, 2, 3, 6, 7]);
    expect(screen.getByTestId("hex-gap")).toHaveTextContent("⋯ 2 rows hidden (offsets 64–95)");
    expect(screen.getByTestId("records-boundary")).toBeInTheDocument();
    expect(screen.getByTestId("hex-summary")).toHaveTextContent("2 fields · 1 record · 31-byte records · dBASE III, no memo (0x03)");
    expect(screen.queryByLabelText("Jump to field or record")).not.toBeInTheDocument();
  });

  it("expands in place and collapses again", async () => {
    await open();
    await userEvent.click(screen.getByRole("button", { name: "Show full X-Ray" }));
    expect(panel()).toHaveAttribute("data-expanded", "true");
    expect(screen.getByRole("button", { name: "Collapse" })).toHaveAttribute("aria-expanded", "true");
    expect(renderedRows()).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(screen.queryByTestId("hex-gap")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Jump to field or record")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Collapse" }));
    expect(panel()).toHaveAttribute("data-expanded", "false");
    expect(renderedRows()).toEqual([0, 1, 2, 3, 6, 7]);
  });

  it("clicking a field card auto-expands and highlights that field's bytes", async () => {
    await open();
    expect(cells("field:TEL_NO")).toHaveLength(0); // row 4 is hidden in the compact card
    await userEvent.click(screen.getByRole("article", { name: "TEL_NO" }));
    expect(panel()).toHaveAttribute("data-expanded", "true");
    const tel = cells("field:TEL_NO");
    expect(tel).toHaveLength(28);
    // Pinned: still highlighted after the pointer leaves the card
    fireEvent.mouseLeave(screen.getByRole("article", { name: "TEL_NO" }));
    expect(cells("field:TEL_NO").every((c) => c.dataset.active === "true")).toBe(true);
    expect(panel().scrollIntoView).toHaveBeenCalled();
  });

  it("the Enter key on a field card does the same", async () => {
    await open();
    act(() => screen.getByRole("article", { name: "NAME" }).focus());
    fireEvent.keyDown(screen.getByRole("article", { name: "NAME" }), { key: "Enter" });
    expect(panel()).toHaveAttribute("data-expanded", "true");
  });

  it("searches by field name and by record number", async () => {
    await open();
    await userEvent.click(screen.getByRole("button", { name: "Show full X-Ray" }));
    const box = screen.getByLabelText("Jump to field or record");

    await userEvent.type(box, "tel");
    await userEvent.click(screen.getByRole("button", { name: "Go" }));
    expect(screen.getByTestId("hex-search-note")).toHaveTextContent("Field TEL_NO: descriptor at offset 64 (32 bytes).");
    expect(cells("field:TEL_NO").every((c) => c.dataset.active === "true")).toBe(true);

    await userEvent.clear(box);
    await userEvent.type(box, "1");
    await userEvent.click(screen.getByRole("button", { name: "Go" }));
    expect(screen.getByTestId("hex-search-note")).toHaveTextContent("Record 1: offset 97 to 127 (31 bytes, deletion flag first).");
    const marked = document.querySelectorAll('[data-testid="hex-row-6-bytes"] [data-marked="true"]');
    expect(marked).toHaveLength(15); // offsets 97..111 in row 6
    expect(document.querySelectorAll('[data-testid="hex-row-7-bytes"] [data-marked="true"]')).toHaveLength(16);
    expect(document.querySelectorAll('[data-testid="hex-row-5-bytes"] [data-marked="true"]')).toHaveLength(0);

    await userEvent.clear(box);
    await userEvent.type(box, "2");
    await userEvent.click(screen.getByRole("button", { name: "Go" }));
    expect(screen.getByTestId("hex-search-note")).toHaveTextContent("No record 2: this file has 1 record.");

    await userEvent.clear(box);
    await userEvent.type(box, "nosuch");
    await userEvent.click(screen.getByRole("button", { name: "Go" }));
    expect(screen.getByTestId("hex-search-note")).toHaveTextContent('No field or record matches "nosuch".');
  });

  it("renders the expanded hex virtually: only rows near the view", async () => {
    await open(bigDetail());
    await userEvent.click(screen.getByRole("button", { name: "Show full X-Ray" }));
    const group = screen.getByRole("group", { name: /Hex dump of the first 4096 bytes/ });
    const first = renderedRows();
    expect(first[0]).toBe(0);
    expect(first.length).toBeLessThan(60);
    expect(Number(group.dataset.renderedRows)).toBe(first.length);

    const scroller = document.getElementById("hex-scroller")!;
    Object.defineProperty(scroller, "scrollTop", { value: 3000, writable: true, configurable: true });
    fireEvent.scroll(scroller);
    const later = renderedRows();
    expect(later).not.toContain(0);
    expect(later).toContain(115); // 3000 px / 26 px per line, minus the boundary line
    expect(later.length).toBeLessThan(60);
    expect(within(panel()).queryByTestId("records-boundary")).not.toBeInTheDocument();
  });
});
