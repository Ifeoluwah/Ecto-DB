import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ResurrectionDetail } from "../../api";
import { scrollWithin } from "../../lib/scrollWithin";
import { makeDetail } from "../../test/dbfFixture";
import { mockFetch } from "../../test/fetchMock";
import { setReducedMotion } from "../../test/setup";
import { XRay } from "./XRay";

// 12 fields, so the last descriptor (offset 384, row 24) sits below a 600 px view.
const FIELDS = Array.from({ length: 12 }, (_, i) => ({ name: `F${String(i + 1).padStart(2, "0")}`, type: "C", length: 4, decimals: 0 }));

const windowScroll = vi.fn();
let scrolledIntoView: Element[] = [];

beforeEach(() => {
  scrolledIntoView = [];
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolledIntoView.push(this);
  };
  windowScroll.mockReset();
  vi.stubGlobal("scrollTo", windowScroll);
  window.scrollBy = windowScroll as unknown as typeof window.scrollBy;
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function open(d: ResurrectionDetail = makeDetail({ fields: FIELDS })) {
  setReducedMotion(true);
  mockFetch({
    [`GET /api/resurrections/${d.id}`]: { status: 200, body: d },
    [`GET /api/resurrections/${d.id}/proof`]: { status: 409, body: { detail: "not stored" } },
  });
  render(<XRay id={d.id} />);
  await screen.findByRole("heading", { name: "Hex-to-Soul X-Ray" });
}

const row = (name: string) => screen.getByTestId(`field-row-${name}`);
const spanCells = () => Array.from(document.querySelectorAll<HTMLElement>("[data-span]"));

/** Records every assignment to an element's scrollTop. */
function recordScrollTop(el: HTMLElement): number[] {
  const writes: number[] = [];
  let value = 0;
  Object.defineProperty(el, "scrollTop", {
    configurable: true,
    get: () => value,
    set: (v: number) => {
      value = v;
      writes.push(v);
    },
  });
  return writes;
}

describe("X-Ray scrolling", () => {
  it("hovering spans and schema rows never scrolls the window or calls scrollIntoView", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Show full X-Ray" }));
    const writes = recordScrollTop(document.getElementById("hex-scroller")!);
    for (const cell of spanCells().slice(0, 40)) fireEvent.mouseOver(cell);
    for (const name of ["F01", "F05", "F08"]) {
      fireEvent.mouseEnter(row(name));
      fireEvent.mouseLeave(row(name));
    }
    expect(scrolledIntoView).toEqual([]);
    expect(windowScroll).not.toHaveBeenCalled();
    expect(writes).toEqual([]); // hover does not move the hex container either
    expect(row("F05")).toHaveAttribute("data-active", "false");
  });

  it("a simulated page scroll with hover events does not change window.scrollY", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Show full X-Ray" }));
    Object.defineProperty(window, "scrollY", { configurable: true, writable: true, value: 0 });
    for (let y = 0; y <= 800; y += 100) {
      window.scrollY = y;
      fireEvent.scroll(window);
      // The cursor passes over spans and rows as the page moves under it
      const cells = spanCells();
      fireEvent.mouseOver(cells[(y / 100) * 3 % cells.length]);
      fireEvent.mouseEnter(row(`F0${(y / 100) % 8 + 1}`));
      expect(window.scrollY).toBe(y);
    }
    expect(scrolledIntoView).toEqual([]);
    expect(windowScroll).not.toHaveBeenCalled();
  });

  it("clicking a row scrolls only the hex container, not the page", async () => {
    await open();
    // The hex section is on screen, so the click has no reason to move the page.
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      { top: 100, bottom: 500, left: 0, right: 800, width: 800, height: 400, x: 0, y: 100, toJSON: () => ({}) } as DOMRect
    );
    fireEvent.click(screen.getByRole("button", { name: "Show full X-Ray" }));
    const writes = recordScrollTop(document.getElementById("hex-scroller")!);
    await userEvent.click(screen.getByRole("button", { name: "Show all" }));
    await userEvent.click(row("F12"));
    expect(writes.length).toBe(1);
    expect(writes[0]).toBeGreaterThan(0); // row 24 is below the 600 px view
    expect(scrolledIntoView).toEqual([]);
    expect(windowScroll).not.toHaveBeenCalled();
  });

  it("a click on a row brings the hex section into view once when it is off-screen", async () => {
    await open();
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      { top: 2000, bottom: 2400, left: 0, right: 800, width: 800, height: 400, x: 0, y: 2000, toJSON: () => ({}) } as DOMRect
    );
    await userEvent.click(row("F02"));
    expect(scrolledIntoView).toEqual([screen.getByTestId("hex-panel")]);
  });

  it("arrow-key navigation moves the hex highlight but never scrolls the page", async () => {
    await open();
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      { top: 2000, bottom: 2400, left: 0, right: 800, width: 800, height: 400, x: 0, y: 2000, toJSON: () => ({}) } as DOMRect
    );
    act(() => screen.getByTestId("schema-grid").focus());
    await userEvent.keyboard("{ArrowDown}{ArrowDown}");
    expect(row("F02")).toHaveAttribute("aria-selected", "true");
    expect(scrolledIntoView).toEqual([]);
    expect(windowScroll).not.toHaveBeenCalled();
  });
});

describe("scrollWithin", () => {
  function box(top: number, height: number): DOMRect {
    return { top, bottom: top + height, left: 0, right: 100, width: 100, height, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
  }

  function scroller(): HTMLElement {
    const el = document.createElement("div");
    el.style.overflowY = "auto";
    Object.defineProperty(el, "clientHeight", { value: 100 });
    Object.defineProperty(el, "scrollHeight", { value: 1000 });
    el.getBoundingClientRect = () => box(50, 100);
    document.body.appendChild(el);
    return el;
  }

  it("scrolls the container only when the target is outside its view", () => {
    const c = scroller();
    const t = document.createElement("span");
    t.getBoundingClientRect = () => box(350, 20); // 300 px down inside the container
    expect(scrollWithin(c, t, false)).toBe(228); // bottom 320 - 100 + 8 margin
    expect(c.scrollTop).toBe(228);
    t.getBoundingClientRect = () => box(60, 20); // now visible
    c.scrollTop = 0;
    expect(scrollWithin(c, t, false)).toBeNull();
    expect(c.scrollTop).toBe(0);
    expect(windowScroll).not.toHaveBeenCalled();
  });

  it("does nothing when the container does not scroll (stacked layout)", () => {
    const el = document.createElement("div");
    const t = document.createElement("span");
    t.getBoundingClientRect = () => box(5000, 20);
    expect(scrollWithin(el, t, false)).toBeNull();
    expect(scrolledIntoView).toEqual([]);
  });
});
