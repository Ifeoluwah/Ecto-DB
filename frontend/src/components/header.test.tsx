import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import App from "../App";
import { setCurrent } from "../lib/current";
import { relativeTime } from "../lib/time";
import { HEALTH_OK, mockFetch } from "../test/fetchMock";

const now = new Date();
const minutesAgo = (m: number) => new Date(now.getTime() - m * 60_000).toISOString();
const row = (id: string, file: string, sha: string, created: string, extra: Record<string, unknown> = {}) => ({
  id, source_filename: file, source_sha256: sha, target_table: id, encoding: "cp1252", encoding_source: "Header-Extracted",
  created_at: created, byte_map: "[]", field_list: "[]", is_test_run: false, ...extra,
});
// parish.dbf uploaded 7 times (same SHA-256), ledger.dbf once, plus one test-suite run
const ROWS = [
  ...Array.from({ length: 7 }, (_, i) => row(`p${i}`, "parish.dbf", "a".repeat(64), minutesAgo(5 + i))),
  row("l0", "ledger.dbf", "b".repeat(64), minutesAgo(90), { encoding: "utf-8" }),
  row("t0", "pbt_x.dbf", "c".repeat(64), minutesAgo(3), { is_test_run: true }),
];

function serve(health: unknown = HEALTH_OK, status = 200) {
  return mockFetch({
    "GET /api/health": { status, body: health },
    "GET /api/resurrections": { status: 200, body: ROWS },
  });
}

const historyButton = () => screen.getByRole("button", { name: "History" });
const drawer = () => screen.queryByRole("dialog", { name: "Past resurrections" });
const openDrawer = async () => {
  fireEvent.click(historyButton());
  await screen.findByRole("dialog", { name: "Past resurrections" });
};

describe("unified header", () => {
  it("is one 56px bar: wordmark, the four tabs, status dots and History with a count", async () => {
    serve();
    window.location.hash = "#/graveyard";
    render(<App />);
    const header = screen.getByRole("banner");
    expect(header.className).toContain("border-white/[0.08]");
    expect(header.firstElementChild!.className).toContain("h-14");
    expect(within(header).getByRole("link", { name: "LAZARUS DB" })).toBeInTheDocument();
    expect(within(within(header).getByRole("navigation", { name: "Main" })).getAllByRole("link")).toHaveLength(4);
    expect(within(header).getByRole("list", { name: "System status" })).toBeInTheDocument();
    // Count: sources, not uploads, and not test runs (parish + ledger)
    await waitFor(() => expect(within(historyButton()).getByTestId("history-count")).toHaveTextContent("2"));
    // No left gutter any more: the page content is centred
    expect(screen.queryByRole("button", { name: "Hide history" })).not.toBeInTheDocument();
    expect(screen.getByRole("main").className).toContain("mx-auto");
  });

  it("shows the live checks as one pill, n/3 checks live, with the three checks on hover or focus", async () => {
    serve({ ...HEALTH_OK, chain_intact: false }, 503);
    render(<App />);
    const pill = screen.getByTestId("status-pill");
    await waitFor(() => expect(pill).toHaveTextContent("2/3 checks live"));
    expect(pill).toHaveAttribute("data-state", "partial"); // amber: some checks fail
    expect(pill.className).toContain("text-amber-300");
    expect(pill).toHaveAttribute("aria-label", "System status: 2/3 checks live. Show the checks");
    // Keyboard: a real button, and the panel opens on focus (CSS) or Enter/click, closes on Esc
    expect(pill.tagName).toBe("BUTTON");
    const panel = screen.getByTestId("status-panel");
    expect(panel.className).toContain("group-focus-within:block");
    expect(panel.className).toContain("group-hover:block");
    fireEvent.click(pill);
    expect(pill).toHaveAttribute("aria-expanded", "true");
    expect(panel.className).toMatch(/(^| )block( |$)/);
    fireEvent.keyDown(pill, { key: "Escape" });
    expect(pill).toHaveAttribute("aria-expanded", "false");
    // Each check named with its state in text
    const items = within(panel).getAllByRole("listitem");
    expect(items.map((i) => i.getAttribute("data-testid"))).toEqual(["status-vault", "status-watch", "status-audit"]);
    expect(screen.getByTestId("status-vault")).toHaveAttribute("aria-label", "Read-Only Vault: live. lazarus_readonly cannot write (checked live)");
    expect(screen.getByTestId("status-watch")).toHaveTextContent("PostGraphile Watch");
    expect(screen.getByTestId("status-audit")).toHaveAttribute("aria-label", expect.stringMatching(/^Hash-Chained Audit: down\./));
    expect(screen.getByTestId("status-audit")).toHaveTextContent("down");
  });
});

describe("history drawer", () => {
  it("is closed by default and opens as a modal slide-over", async () => {
    serve();
    render(<App />);
    expect(drawer()).not.toBeInTheDocument();
    expect(historyButton()).toHaveAttribute("aria-expanded", "false");
    await openDrawer();
    expect(drawer()).toHaveAttribute("aria-modal", "true");
    expect(drawer()!.className).toContain("w-80");
    expect(drawer()!.className).toContain("backdrop-blur");
    expect(historyButton()).toHaveAttribute("aria-expanded", "true");
  });

  it("closes on ×, Esc and an outside click, returning focus to the History button", async () => {
    serve();
    render(<App />);
    await openDrawer();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Close history" }));
    fireEvent.click(screen.getByRole("button", { name: "Close history" }));
    expect(drawer()).not.toBeInTheDocument();
    expect(document.activeElement).toBe(historyButton());

    await openDrawer();
    fireEvent.keyDown(drawer()!, { key: "Escape" });
    expect(drawer()).not.toBeInTheDocument();
    expect(document.activeElement).toBe(historyButton());

    await openDrawer();
    fireEvent.click(screen.getByTestId("history-backdrop"));
    expect(drawer()).not.toBeInTheDocument();
  });

  it("traps focus inside while open", async () => {
    serve();
    render(<App />);
    await openDrawer();
    await screen.findAllByTestId("history-row");
    const user = userEvent.setup();
    const close = screen.getByRole("button", { name: "Close history" });
    expect(document.activeElement).toBe(close);
    await user.tab({ shift: true }); // from the first focusable to the last
    const focusable = within(drawer()!).getAllByRole("link").concat(within(drawer()!).getAllByRole("button"));
    expect(drawer()!.contains(document.activeElement)).toBe(true);
    expect(focusable).toContain(document.activeElement);
    await user.tab(); // and back round to the first
    expect(document.activeElement).toBe(close);
    for (let i = 0; i < 8; i++) {
      await user.tab();
      expect(drawer()!.contains(document.activeElement)).toBe(true);
    }
  });

  it("rows show the filename, an encoding pill, the upload count and a relative time; picking one closes it", async () => {
    serve();
    setCurrent("p0");
    render(<App />);
    await openDrawer();
    const rows = await screen.findAllByTestId("history-row");
    expect(rows).toHaveLength(2); // grouped by SHA-256; the test run hidden
    const parish = rows[0];
    expect(parish).toHaveTextContent("parish.dbf");
    expect(within(parish).getByTestId("history-encoding")).toHaveTextContent("cp1252");
    expect(within(parish).getByTestId("history-uploads")).toHaveTextContent("7×");
    expect(within(parish).getByTestId("history-time")).toHaveTextContent(relativeTime(ROWS[0].created_at));
    expect(within(parish).getByTestId("history-time").textContent).toMatch(/^Today, \d\d:\d\d$/);
    expect(within(rows[1]).queryByTestId("history-uploads")).not.toBeInTheDocument();
    expect(within(rows[1]).getByTestId("history-encoding")).toHaveTextContent("utf-8");
    // The current resurrection: emerald left bar + tint
    expect(parish).toHaveAttribute("aria-current", "true");
    expect(parish.className).toContain("bg-emerald-500/[0.06]");
    expect(rows[1].className).toContain("hover:bg-white/[0.03]");
    // Picking an item closes the drawer
    fireEvent.click(rows[1]);
    expect(drawer()).not.toBeInTheDocument();
  });

  it("keeps the Show test runs toggle", async () => {
    serve();
    render(<App />);
    // The previous test clicked a History link; jsdom delivers that hashchange late. Let it land first.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    await openDrawer();
    const toggle = await screen.findByTestId("show-test-runs");
    expect(toggle).toHaveTextContent("Show test runs (1)");
    fireEvent.click(toggle);
    expect(within(drawer()!).getByText("pbt_x.dbf")).toBeInTheDocument();
  });
});

describe("relative time", () => {
  it("says Today / Yesterday / the date, with the time", () => {
    const base = new Date(2026, 11, 3, 12, 0);
    expect(relativeTime(new Date(2026, 11, 3, 7, 25).toISOString(), base)).toBe("Today, 07:25");
    expect(relativeTime(new Date(2026, 11, 2, 18, 2).toISOString(), base)).toBe("Yesterday, 18:02");
    expect(relativeTime(new Date(2026, 10, 28, 9, 5).toISOString(), base)).toBe("28 Nov, 09:05");
    expect(relativeTime(new Date(2025, 0, 4, 9, 5).toISOString(), base)).toBe("4 Jan 2025, 09:05");
  });
});
