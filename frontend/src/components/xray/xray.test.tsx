import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { makeDetail } from "../../test/dbfFixture";
import { mockFetch } from "../../test/fetchMock";
import { setReducedMotion } from "../../test/setup";
import { XRay } from "./XRay";

function serve(detail = makeDetail(), extra: Record<string, { status: number; body?: unknown }> = {}) {
  return mockFetch({
    [`GET /api/resurrections/${detail.id}`]: { status: 200, body: detail },
    // Source not stored: the re-check cannot run, so the stored certificate decides the stamp
    [`GET /api/resurrections/${detail.id}/proof`]: { status: 409, body: { detail: "source not stored" } },
    [`POST /api/resurrections/${detail.id}/labels`]: { status: 503, body: { detail: "LLM not configured" } },
    ...extra,
  });
}

async function open(detail = makeDetail()) {
  serve(detail);
  render(<XRay id={detail.id} />);
  await screen.findByRole("heading", { name: "Hex-to-Soul X-Ray" });
}

const cells = (group: string) => Array.from(document.querySelectorAll<HTMLElement>(`[data-group="${group}"][data-span]`));
// One schema row per field (spec 05 follow-up: the schema inspector replaced the field cards)
const card = (name: string) => screen.getByTestId(`field-row-${name}`);
const fact = (label: string) => screen.getByText(label).closest<HTMLElement>("[data-group]")!;

describe("X-Ray layout", () => {
  it("renders the hex dump: offset | 16 hex bytes | ASCII", async () => {
    await open();
    const row0 = screen.getByTestId("hex-row-0");
    expect(row0).toHaveTextContent(/^00000000/);
    const hex = within(screen.getByTestId("hex-row-0-bytes")).getAllByText(/^[0-9A-F]{2}$/);
    expect(hex).toHaveLength(16);
    expect(hex.slice(0, 4).map((h) => h.textContent)).toEqual(["03", "77", "08", "02"]);
    // Row 2 starts at offset 32: the NAME descriptor, readable in the ASCII column
    expect(screen.getByTestId("hex-row-2")).toHaveTextContent(/^00000020/);
    expect(screen.getByTestId("hex-row-2-ascii").textContent?.startsWith("NAME")).toBe(true);
    // 97 header bytes + 31 record bytes = 128 bytes = 8 rows
    expect(screen.getByTestId("hex-row-7")).toBeInTheDocument();
    expect(screen.queryByTestId("hex-row-8")).not.toBeInTheDocument();
    expect(screen.getByTestId("records-boundary")).toHaveTextContent("Records begin at offset 97 (0x61)");
  });

  it("outlines every span, with each span's own edges", async () => {
    setReducedMotion(true);
    await open();
    // record_count spans offsets 4..7: left edge on 4, right edge on 7, none between
    const rc = cells("header:record_count").filter((c) => c.closest('[data-testid="hex-row-0-bytes"]'));
    expect(rc).toHaveLength(4);
    expect(rc[0].style.borderLeftColor).not.toBe("transparent");
    expect(rc[1].style.borderLeftColor).toBe("transparent");
    expect(rc[2].style.borderRightColor).toBe("transparent");
    expect(rc[3].style.borderRightColor).not.toBe("transparent");
    // Reserved bytes are not part of any span
    const reserved = screen.getByTestId("hex-row-0-bytes").children[12] as HTMLElement;
    expect(reserved.dataset.group).toBeUndefined();
  });

  it("shows header facts with the encoding source", async () => {
    await open();
    const facts = screen.getByRole("region", { name: "Header facts" });
    expect(within(facts).getByText("0x03")).toBeInTheDocument();
    expect(within(facts).getByText("dBASE III, no memo")).toBeInTheDocument();
    expect(within(facts).getByTestId("time-of-death")).toHaveTextContent(
      /^2 Aug 2019 · dormant \d+ years?$/
    );
    expect(within(facts).getByTestId("time-of-death")).toHaveAttribute("title", "Header date 2019-08-02");
    expect(within(facts).getByText("97 bytes")).toBeInTheDocument();
    expect(within(facts).getByText("31 bytes")).toBeInTheDocument();
    expect(within(facts).getByText("cp1252")).toBeInTheDocument();
    expect(within(facts).getAllByText("Header-Extracted").length).toBeGreaterThanOrEqual(2);
  });

  it("shows one schema row per field: legacy name, byte range, DBF type, actual Postgres type, header provenance", async () => {
    await open();
    const name = card("NAME");
    expect(within(name).getByText("NAME")).toBeInTheDocument();
    expect(within(name).getByTestId("byte-range")).toHaveTextContent("bytes 1–20");
    expect(within(name).getByTestId("dbf-type")).toHaveTextContent("C(20)");
    expect(within(name).getByTestId("pg-type")).toHaveTextContent("TEXT");
    expect(within(name).getByText("header")).toBeInTheDocument();
    expect(within(name).queryByTestId("pg-rename")).not.toBeInTheDocument(); // only lowercased
    const tel = card("TEL_NO");
    expect(within(tel).getByTestId("byte-range")).toHaveTextContent("bytes 21–30");
    expect(within(tel).getByTestId("dbf-type")).toHaveTextContent("N(10,2)");
    expect(within(tel).getByTestId("pg-type")).toHaveTextContent("NUMERIC");
  });

  it("shows the column a fallback field was actually stored in: TEXT", async () => {
    await open(
      makeDetail({
        fields: [{ name: "AMOUNT", type: "N", length: 8, decimals: 2, fallback: true }],
      })
    );
    const amount = card("AMOUNT");
    expect(within(amount).getByTestId("dbf-type")).toHaveTextContent("N(8,2)");
    expect(within(amount).getByTestId("pg-type")).toHaveTextContent("TEXT");
  });
  it("accepts byte_map and field_list as arrays too", async () => {
    await open(makeDetail({ asStrings: false }));
    expect(card("TEL_NO")).toBeInTheDocument();
  });
});

describe("linked highlighting", () => {
  it("hovering a card highlights only its spans", async () => {
    await open();
    // The hex view is compact by default; these checks need every row.
    fireEvent.click(screen.getByRole("button", { name: "Show full X-Ray" }));
    fireEvent.mouseEnter(card("TEL_NO"));
    const tel = cells("field:TEL_NO");
    expect(tel).toHaveLength(28); // (11 + 1 + 1 + 1) bytes, in hex and ASCII
    expect(tel.every((c) => c.dataset.active === "true")).toBe(true);
    expect(cells("field:NAME").every((c) => c.dataset.active === "false")).toBe(true);
    expect(card("TEL_NO")).toHaveAttribute("aria-current", "true");

    fireEvent.mouseLeave(card("TEL_NO"));
    expect(cells("field:TEL_NO").every((c) => c.dataset.active === "false")).toBe(true);
    expect(card("TEL_NO")).not.toHaveAttribute("aria-current");
  });

  it("hovering a hex span highlights its card or header fact", async () => {
    await open();
    fireEvent.mouseOver(cells("field:NAME")[3]);
    expect(card("NAME")).toHaveAttribute("aria-current", "true");
    expect(card("TEL_NO")).not.toHaveAttribute("aria-current");

    fireEvent.mouseOver(cells("header:last_update")[1]);
    expect(fact("Last update")).toHaveAttribute("data-active", "true");
    expect(card("NAME")).not.toHaveAttribute("aria-current");

    fireEvent.mouseLeave(screen.getByRole("group", { name: /Hex dump/ }));
    expect(fact("Last update")).toHaveAttribute("data-active", "false");
  });

  it("hovering a header fact highlights its bytes; encoding highlights the language-driver byte", async () => {
    await open();
    fireEvent.mouseEnter(fact("Record count"));
    expect(cells("header:record_count").every((c) => c.dataset.active === "true")).toBe(true);
    fireEvent.mouseLeave(fact("Record count"));
    fireEvent.mouseEnter(fact("Encoding"));
    expect(cells("header:language_driver_byte").every((c) => c.dataset.active === "true")).toBe(true);
  });

  it("keyboard focus works both ways, one tab stop per span", async () => {
    setReducedMotion(true); // no "Skip reveal" button ahead of the hex dump
    const scrolled: Element[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    await open();
    // The hex view is compact by default; these checks need every row.
    fireEvent.click(screen.getByRole("button", { name: "Show full X-Ray" }));
    const user = userEvent.setup();
    // Each span has exactly one focusable start cell

    const starts = document.querySelectorAll<HTMLElement>("[data-span-start]");
    expect(starts).toHaveLength(8 + 4 * 2 + 1);
    expect(starts[0]).toHaveAttribute("aria-label", "version byte, offset 0, 1 byte, value 0x03");

    // Tab: the SHA copy button, "+ New resurrection", the certificate's dots, the hex view's Collapse button and search,
    // then the version byte
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Copy SHA-256" }));
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("link", { name: "+ New resurrection" }));
    await user.tab();
    // The certificate's status dots (one button)
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /Verification checks/ }));
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Collapse" }));
    await user.tab();
    expect(document.activeElement).toBe(screen.getByLabelText("Jump to field or record"));
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Go" }));
    await user.tab();
    expect(document.activeElement).toBe(starts[0]);
    expect(fact("Version")).toHaveAttribute("data-active", "true");
    // Focus follows only by scrolling a pane's own container, never with
    // scrollIntoView (which would move the window); see scroll.test.tsx.
    expect(scrolled).toEqual([]);

    act(() => card("TEL_NO").focus());
    expect(card("TEL_NO")).toHaveAttribute("aria-current", "true");
    expect(cells("field:TEL_NO").every((c) => c.dataset.active === "true")).toBe(true);
    const telStart = Array.from(starts).find((s) => s.dataset.group === "field:TEL_NO")!;
    expect(scrolled).toEqual([]);
    expect(telStart.getAttribute("aria-label")).toBe("TEL_NO field name, offset 64, 11 bytes, value TEL_NO");
  });
});

describe("reveal animation", () => {
  it("lights spans up in file order and can be skipped", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await open();
    const total = document.querySelectorAll("[data-span]").length;
    const revealedCount = () => document.querySelectorAll('[data-span][data-revealed="true"]').length;
    const atStart = revealedCount();
    expect(atStart).toBeLessThan(total);
    expect(screen.getByRole("button", { name: "Skip reveal" })).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    const midway = revealedCount();
    expect(midway).toBeGreaterThan(atStart);
    expect(midway).toBeLessThan(total);
    // File order: the version byte (first span) is lit before the terminator (last)
    expect(cells("header:version")[0].dataset.revealed).toBe("true");
    expect(cells("header:terminator")[0].dataset.revealed).toBe("false");

    fireEvent.click(screen.getByRole("button", { name: "Skip reveal" }));
    expect(document.querySelectorAll('[data-span][data-revealed="false"]')).toHaveLength(0);
    expect(screen.queryByRole("button", { name: "Skip reveal" })).not.toBeInTheDocument();
  });

  it("finishes in about two seconds", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await open();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100);
    });
    expect(document.querySelectorAll('[data-span][data-revealed="false"]')).toHaveLength(0);
  });

  it("shows everything at once with prefers-reduced-motion", async () => {
    setReducedMotion(true);
    await open();
    expect(document.querySelectorAll('[data-span][data-revealed="false"]')).toHaveLength(0);
    expect(screen.queryByRole("button", { name: "Skip reveal" })).not.toBeInTheDocument();
  });

  it("does not replay for a resurrection already revealed this session", async () => {
    serve();
    const first = render(<XRay id="res-1" />);
    await screen.findByRole("heading", { name: "Hex-to-Soul X-Ray" });
    fireEvent.click(screen.getByRole("button", { name: "Skip reveal" }));
    expect(sessionStorage.getItem("lazarus:revealed:res-1")).toBe("1");
    first.unmount();
    // Reopen the same resurrection
    render(<XRay id="res-1" />);
    await screen.findByRole("heading", { name: "Hex-to-Soul X-Ray" });
    expect(document.querySelectorAll('[data-span][data-revealed="false"]')).toHaveLength(0);
  });
});

describe("loading states", () => {
  it("shows not-found for a 404", async () => {
    mockFetch({ "GET /api/resurrections/gone": { status: 404, body: { detail: "Resurrection not found" } } });
    render(<XRay id="gone" />);
    expect(await screen.findByRole("alert")).toHaveTextContent("No resurrection with id gone was found.");
  });

  it("shows an error for other failures", async () => {
    mockFetch({ "GET /api/resurrections/bad": { status: 500, body: { detail: "boom" } } });
    render(<XRay id="bad" />);
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("HTTP 500: boom"));
  });
});
