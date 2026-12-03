import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { describe, expect, it, vi } from "vitest";
import { buildModel, KIND_COLOUR } from "../../lib/byteMap";

/** rgba() of a span kind's colour at an alpha, from the palette itself (not a pinned literal). */
const rgba = (kind: keyof typeof KIND_COLOUR, a: number) => {
  const h = KIND_COLOUR[kind].slice(1);
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  return `rgba(${r}, ${g}, ${b}, ${a})`;
};
import { asArray, type Span } from "../../api";
import { dormancy, formatHeaderDate, monthsBetween } from "../../lib/time";
import { makeDetail } from "../../test/dbfFixture";
import { mockFetch, type Reply } from "../../test/fetchMock";
import { setReducedMotion } from "../../test/setup";
import { XRay } from "./XRay";

const LABELS_503: Reply = { status: 503, body: { detail: "No answer engine available" } };

function serve(detail = makeDetail(), labels: Reply | (() => Reply | Promise<Reply>) = LABELS_503) {
  return mockFetch({
    [`GET /api/resurrections/${detail.id}`]: { status: 200, body: detail },
    [`POST /api/resurrections/${detail.id}/labels`]: labels,
  });
}

async function open(detail = makeDetail(), labels?: Reply | (() => Reply | Promise<Reply>)) {
  const mock = serve(detail, labels);
  render(<XRay id={detail.id} />);
  await screen.findByRole("heading", { name: "Hex-to-Soul X-Ray" });
  return mock;
}

const spanCells = () => Array.from(document.querySelectorAll<HTMLElement>("[data-span]"));
const cells = (group: string) => spanCells().filter((c) => c.dataset.group === group);
const card = (name: string) => screen.getByTestId(`field-row-${name}`);

describe("1. colour by span kind", () => {
  it("classifies spans", () => {
    const model = buildModel(asArray<Span>(makeDetail().byte_map));
    const kindOf = (name: string) => model.spans.find((s) => s.name === name)?.kind;
    expect(kindOf("version")).toBe("header");
    expect(kindOf("record_count")).toBe("header");
    expect(kindOf("field_TEL_NO_name")).toBe("name");
    expect(kindOf("field_TEL_NO_type")).toBe("type");
    expect(kindOf("field_TEL_NO_length")).toBe("size");
    expect(kindOf("field_TEL_NO_decimal_count")).toBe("size");
    expect(kindOf("header_terminator")).toBe("terminator");
  });

  it("fills each span at 15% with a 1px outline in its kind colour, and shows a legend", async () => {
    setReducedMotion(true);
    await open();
    const version = cells("header:version")[0];
    expect(version.dataset.kind).toBe("header");
    expect(version.style.backgroundColor).toBe(rgba("header", 0.15));
    expect(version.style.borderTopColor).toBe("rgb(124, 242, 176)"); // 1px outline, same colour
    expect(version.style.boxShadow).toBe(""); // no extra ring when idle
    const nameByte = cells("field:NAME").find((c) => c.dataset.kind === "name")!;
    expect(nameByte.style.backgroundColor).toBe(rgba("name", 0.15));
    const typeByte = cells("field:NAME").find((c) => c.dataset.kind === "type")!;
    expect(typeByte.style.backgroundColor).toBe(rgba("type", 0.15));
    const sizeByte = cells("field:NAME").find((c) => c.dataset.kind === "size")!;
    expect(sizeByte.style.backgroundColor).toBe(rgba("size", 0.15));
    const term = cells("header:terminator")[0];
    expect(term.style.backgroundColor).toBe(rgba("terminator", 0.15));

    const legend = screen.getByRole("list", { name: "Byte colour legend" });
    for (const label of ["Header scalars", "Field name", "Field type", "Length / decimals", "Terminator"]) {
      expect(within(legend).getByText(label)).toBeInTheDocument();
    }
  });
});

describe("2. strong linked hover and focus", () => {
  it("brightens the hovered group, dims every other span, and restores on leave", async () => {
    setReducedMotion(true);
    await open();
    // The hex view is compact by default; these checks need every row.
    fireEvent.click(screen.getByRole("button", { name: "Show full X-Ray" }));
    fireEvent.mouseEnter(card("TEL_NO"));
    const tel = cells("field:TEL_NO");
    expect(tel.every((c) => c.dataset.state === "active")).toBe(true);
    const others = spanCells().filter((c) => c.dataset.group !== "field:TEL_NO");
    expect(others.length).toBeGreaterThan(0);
    expect(others.every((c) => c.dataset.state === "dim")).toBe(true);
    // Dimmed: fill and outline at 35%; text switches to the muted colour (>= 4.5:1)
    const dimVersion = cells("header:version")[0];
    expect(dimVersion.style.backgroundColor).toBe(rgba("header", 0.05));
    expect(dimVersion.style.borderTopColor).toBe(rgba("header", 0.35));
    expect(dimVersion.className).toContain("text-dust");
    // Active: stronger fill, extra inset ring (2px) and a glow
    const telName = tel.find((c) => c.dataset.kind === "name")!;
    expect(telName.style.backgroundColor).toBe(rgba("name", 0.3));
    expect(telName.style.boxShadow).toContain(`0 0 8px ${rgba("name", 0.55)}`);
    expect(telName.style.boxShadow).toContain("inset 0 1px 0");
    // The card gets a 2px outline and glow
    expect(card("TEL_NO")).toHaveAttribute("data-active", "true");
    expect(card("TEL_NO").className).toContain("bg-ghost/5");

    fireEvent.mouseLeave(card("TEL_NO"));
    expect(spanCells().every((c) => c.dataset.state === "idle")).toBe(true);
  });

  it("hovering only highlights: it never scrolls either pane or the page", async () => {
    setReducedMotion(true);
    const scrolled: Element[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    await open();
    // The hex view is compact by default; these checks need every row.
    fireEvent.click(screen.getByRole("button", { name: "Show full X-Ray" }));
    fireEvent.mouseOver(cells("field:NAME")[2]);
    expect(card("NAME")).toHaveAttribute("data-active", "true");
    fireEvent.mouseLeave(screen.getByRole("group", { name: /Hex dump/ }));
    fireEvent.mouseEnter(card("TEL_NO"));
    expect(cells("field:TEL_NO").every((c) => c.dataset.active === "true")).toBe(true);
    expect(scrolled).toEqual([]);
  });});

describe("3. encoding footer (docked in the Header facts card)", () => {
  const footer = () => screen.getByRole("note", { name: "Encoding evidence" });

  it("explains a Detected encoding from the data, with count and sample", async () => {
    await open(
      makeDetail({
        langDriver: 0x00,
        encoding: "utf-8",
        encodingSource: "Detected",
        evidence: { non_ascii_bytes: 68, example: "Mayagüez" },
      })
    );
    expect(footer().textContent).toBe(
      "language byte 0x00: none declared · detected UTF-8: record bytes decode as strict UTF-8 · 68 non-ASCII bytes · sample “Mayagüez”"
    );
    expect(footer().closest("section")).toHaveAttribute("aria-labelledby", "facts-heading");
  });

  it("explains an Assumed encoding, including the all-ASCII case, and omits a missing sample", async () => {
    await open(
      makeDetail({
        langDriver: 0x00,
        encoding: "cp1252",
        encodingSource: "Assumed",
        evidence: { non_ascii_bytes: 0, example: null },
      })
    );
    expect(footer().textContent).toBe("language byte 0x00: none declared · assumed cp1252: all record text is ASCII · 0 non-ASCII bytes");
    expect(footer()).not.toHaveTextContent("sample");
  });

  it("for a declared code page shows what the header said and how it was decided", async () => {
    await open();
    expect(footer().textContent).toBe("language byte 0x57 → cp1252 · read from the header");
  });
});
describe("4. time of death", () => {
  it("formats the header date and dormancy", () => {
    expect(formatHeaderDate("2019-08-02")).toBe("2 Aug 2019");
    expect(dormancy("2019-08-02", new Date(2026, 11, 2))).toBe("dormant 7 years");
    expect(dormancy("2019-08-02", new Date(2020, 7, 2))).toBe("dormant 1 year");
    expect(dormancy("2019-08-02", new Date(2020, 7, 1))).toBe("dormant 11 months");
    expect(dormancy("2026-11-20", new Date(2026, 11, 2))).toBe("dormant less than a month");
    expect(dormancy("2030-01-01", new Date(2026, 11, 2))).toBe("dated after today");
    expect(monthsBetween("2019-08-02", new Date(2026, 11, 2))).toBe(88);
  });
});

describe("7. reveal animation runs", () => {
  it("lights spans in file order under StrictMode, then offers a replay", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const detail = makeDetail();
    serve(detail);
    render(
      <StrictMode>
        <XRay id={detail.id} />
      </StrictMode>
    );
    await screen.findByRole("heading", { name: "Hex-to-Soul X-Ray" });
    const lit = () => spanCells().filter((c) => c.dataset.revealed === "true").length;
    const total = spanCells().length;
    const start = lit();
    expect(start).toBeLessThan(total);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    const mid = lit();
    expect(mid).toBeGreaterThan(start);
    expect(mid).toBeLessThan(total);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1200);
    });
    expect(lit()).toBe(total);

    fireEvent.click(screen.getByRole("button", { name: "Replay reveal" }));
    expect(lit()).toBe(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100);
    });
    expect(lit()).toBe(total);
  });

  it("offers no replay with prefers-reduced-motion", async () => {
    setReducedMotion(true);
    await open();
    expect(screen.queryByRole("button", { name: "Replay reveal" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Skip reveal" })).not.toBeInTheDocument();
  });
});

describe("8. SHA-256 line", () => {
  it("shows the full hash in monospace and copies it", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await open();
    const sha = screen.getByTestId("sha256");
    expect(sha).toHaveTextContent("ab".repeat(32));
    expect(sha.className).toContain("font-mono");
    expect(sha.className).toContain("text-bone");
    fireEvent.click(screen.getByRole("button", { name: "Copy SHA-256" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Copy SHA-256" })).toHaveTextContent("Copied"));
    expect(writeText).toHaveBeenCalledWith("ab".repeat(32));
  });

  it("reports a failed copy", async () => {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: vi.fn().mockRejectedValue(new Error("denied")) },
      configurable: true,
    });
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Copy SHA-256" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Copy SHA-256" })).toHaveTextContent("Copy failed"));
  });
});
