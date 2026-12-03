import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { asArray } from "../api";
import App from "../App";
import { parseHash } from "../router";
import { HEALTH_OK, mockFetch } from "../test/fetchMock";
import { HEALTH_POLL_MS, StatusBadges } from "./StatusBadges";

const state = (key: string) => screen.getByTestId(`status-${key}`).getAttribute("data-state");

describe("StatusBadges", () => {
  it("says checking until the first answer", () => {
    mockFetch({ "GET /api/health": () => new Promise(() => {}) });
    render(<StatusBadges />);
    expect(screen.getByTestId("status-pill")).toHaveTextContent("checking…");
    expect(screen.getByTestId("status-pill")).toHaveAttribute("data-state", "checking");
  });
  it("shows all three checks live when health is ok", async () => {
    mockFetch({ "GET /api/health": { status: 200, body: HEALTH_OK } });
    render(<StatusBadges />);
    await waitFor(() => expect(state("vault")).toBe("live"));
    expect(state("watch")).toBe("live");
    expect(state("audit")).toBe("live");
    // State is in text, not only colour
    expect(screen.getByTestId("status-vault")).toHaveTextContent("Read-Only Vault");
    expect(screen.getByTestId("status-vault")).toHaveTextContent("live");
    // One pill in the navbar, emerald when all three pass
    const pill = screen.getByTestId("status-pill");
    expect(pill).toHaveTextContent("3/3 checks live");
    expect(pill).toHaveAttribute("data-state", "live");
    expect(pill.className).toContain("text-emerald-300");
  });

  it("reads the 503 body: only the failing checks go red", async () => {
    mockFetch({
      "GET /api/health": {
        status: 503,
        body: { ...HEALTH_OK, status: "degraded", chain_intact: false, postgraphile_reachable: false },
      },
    });
    render(<StatusBadges />);
    await waitFor(() => expect(state("audit")).toBe("down"));
    expect(state("watch")).toBe("down");
    expect(state("vault")).toBe("live");
    expect(screen.getByTestId("status-audit")).toHaveTextContent("down");
  });

  it("audit badge needs both triggers and an intact chain", async () => {
    mockFetch({ "GET /api/health": { status: 503, body: { ...HEALTH_OK, audit_triggers_present: false } } });
    render(<StatusBadges />);
    await waitFor(() => expect(state("audit")).toBe("down"));
  });

  it("all red when the API is unreachable", async () => {
    mockFetch({
      "GET /api/health": () => {
        throw new TypeError("Failed to fetch");
      },
    });
    render(<StatusBadges />);
    await waitFor(() => expect(state("vault")).toBe("down"));
    expect(state("watch")).toBe("down");
    expect(state("audit")).toBe("down");
    expect(screen.getByTestId("status-vault")).toHaveAttribute("title", "Read-Only Vault: API unreachable");
    const pill = screen.getByTestId("status-pill");
    expect(pill).toHaveTextContent("0/3 checks live");
    expect(pill).toHaveAttribute("data-state", "down"); // rose
    expect(pill.className).toContain("text-rose-300");
  });

  it("refreshes every 10 seconds", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let healthy = true;
    const { fn } = mockFetch({
      "GET /api/health": () => ({ status: healthy ? 200 : 503, body: { ...HEALTH_OK, readonly_cannot_write: healthy } }),
    });
    render(<StatusBadges />);
    await waitFor(() => expect(state("vault")).toBe("live"));
    expect(fn).toHaveBeenCalledTimes(1);

    healthy = false;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(HEALTH_POLL_MS);
    });
    await waitFor(() => expect(state("vault")).toBe("down"));
    expect(fn).toHaveBeenCalledTimes(2);
  });
});

describe("routing and navigation", () => {
  it("parses hash routes", () => {
    expect(parseHash("")).toEqual({ view: "altar" });
    expect(parseHash("#/altar")).toEqual({ view: "altar" });
    expect(parseHash("#/xray/abc-123")).toEqual({ view: "xray", id: "abc-123" });
    expect(parseHash("#/ghost-diff")).toEqual({ view: "ghost-diff" });
    expect(parseHash("#/seance")).toEqual({ view: "seance" });
    expect(parseHash("#/nonsense")).toEqual({ view: "altar" });
  });

  it("renders the Ghost Diff page and the Séance Console with aria-current on the active item", async () => {
    mockFetch({
      "GET /api/health": { status: 200, body: HEALTH_OK },
      "GET /api/resurrections": { status: 200, body: [] },
      "GET /api/seance/presets": { status: 200, body: { presets: [] } },
      "GET /api/seance/audit?limit=5": {
        status: 200,
        body: { entries: [], chain_intact: true, first_broken_seq: null, note: "" },
      },
    });
    window.location.hash = "#/ghost-diff";
    render(<App />);
    // Spec 06 replaced the Ghost Diff placeholder with the real page.
    expect(screen.getByRole("heading", { name: "Ghost Diff & Certificate" })).toBeInTheDocument();
    expect(await screen.findByText(/No resurrections yet/)).toBeInTheDocument();
    expect(screen.queryByText("Arrives in spec 06.")).not.toBeInTheDocument();
    const nav = screen.getByRole("navigation", { name: "Main" });
    expect(within(nav).getByRole("link", { name: "Ghost Diff & Certificate" })).toHaveAttribute("aria-current", "page");
    expect(within(nav).getByRole("link", { name: "Altar & Hex X-Ray" })).not.toHaveAttribute("aria-current");

    await act(async () => {
      window.location.hash = "#/seance";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    // Spec 03 replaced the Séance placeholder with the real console.
    expect(screen.getByRole("heading", { name: "Séance Console" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Ask" })).toBeInTheDocument();
    expect(screen.queryByText("Arrives in spec 03.")).not.toBeInTheDocument();
    expect(within(nav).getByRole("link", { name: "Séance Console" })).toHaveAttribute("aria-current", "page");
  });
});

describe("past resurrections drawer", () => {
  const row = (i: number, sha = `sha-${i}`, created = `2026-12-01T10:${String(59 - (i % 60)).padStart(2, "0")}:00Z`) => ({
    id: `id-${i}`,
    source_filename: `file_${i}.dbf`,
    source_sha256: sha,
    target_table: `file_${i}`,
    encoding: "cp1252",
    encoding_source: "Header-Extracted",
    created_at: created,
    byte_map: "[]",
    field_list: "[]",
  });

  const openDrawer = () => fireEvent.click(screen.getByRole("button", { name: "History" }));

  it("starts closed and toggles with aria-expanded", async () => {
    mockFetch({
      "GET /api/health": { status: 200, body: HEALTH_OK },
      "GET /api/resurrections": { status: 200, body: [row(0)] },
    });
    render(<App />);
    const toggle = screen.getByRole("button", { name: "History" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("dialog", { name: "Past resurrections" })).not.toBeInTheDocument();
    openDrawer();
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(await screen.findByText("file_0.dbf")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Close history" }));
    expect(screen.queryByText("file_0.dbf")).not.toBeInTheDocument();
    expect(toggle).toHaveAttribute("aria-expanded", "false");
  });

  it("keeps one entry per source SHA-256, linking to the latest upload", async () => {
    mockFetch({
      "GET /api/health": { status: 200, body: HEALTH_OK },
      "GET /api/resurrections": {
        status: 200,
        body: [
          { ...row(1, "same"), source_filename: "county.dbf", created_at: "2026-12-01T09:00:00Z" },
          { ...row(2, "same"), source_filename: "county.dbf", created_at: "2026-12-02T09:00:00Z" },
          { ...row(3, "same"), source_filename: "county.dbf", created_at: "2026-11-30T09:00:00Z" },
          row(4, "other"),
        ],
      },
    });
    render(<App />);
    openDrawer();
    const entries = await screen.findAllByText("county.dbf");
    expect(entries).toHaveLength(1);
    expect(entries[0].closest("a")).toHaveAttribute("href", "#/xray/id-2");
    const uploads = within(entries[0].closest("a")!).getByTestId("history-uploads");
    expect(uploads).toHaveTextContent("3×");
    expect(uploads).toHaveAttribute("title", "latest of 3 uploads");
    expect(screen.getByText("file_4.dbf")).toBeInTheDocument();
  });

  it("lists 25 sources, links each to its X-Ray, and shows more on request", async () => {
    mockFetch({
      "GET /api/health": { status: 200, body: HEALTH_OK },
      "GET /api/resurrections": { status: 200, body: Array.from({ length: 30 }, (_, i) => row(i)) },
    });
    render(<App />);
    openDrawer();
    await screen.findByText("file_0.dbf");
    expect(screen.getByText("file_24.dbf")).toBeInTheDocument();
    expect(screen.queryByText("file_25.dbf")).not.toBeInTheDocument();
    expect(screen.getByText("file_0.dbf").closest("a")).toHaveAttribute("href", "#/xray/id-0");

    fireEvent.click(screen.getByRole("button", { name: /Show more \(5 older\)/ }));
    await screen.findByText("file_29.dbf");
    expect(screen.queryByRole("button", { name: /Show more/ })).not.toBeInTheDocument();
  });

  it("hides test-suite resurrections behind a Show test runs toggle", async () => {
    mockFetch({
      "GET /api/health": { status: 200, body: HEALTH_OK },
      "GET /api/resurrections": {
        status: 200,
        body: [
          { ...row(1), source_filename: "county.dbf", is_test_run: false },
          { ...row(2), source_filename: "pbt_abc.dbf", is_test_run: true },
          { ...row(3), source_filename: "pbt_def.dbf", is_test_run: true },
        ],
      },
    });
    render(<App />);
    openDrawer();
    await screen.findByText("county.dbf");
    expect(screen.queryByText("pbt_abc.dbf")).not.toBeInTheDocument();
    const toggle = screen.getByTestId("show-test-runs");
    expect(toggle).toHaveTextContent("Show test runs (2)");
    expect(toggle).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(toggle);
    expect(screen.getByText("pbt_abc.dbf")).toBeInTheDocument();
    expect(screen.getByText("pbt_def.dbf")).toBeInTheDocument();
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(toggle).toHaveTextContent("Hide test runs (2)");

    fireEvent.click(toggle);
    expect(screen.queryByText("pbt_abc.dbf")).not.toBeInTheDocument();
  });

  it("has no test-run toggle when there are no test runs", async () => {
    mockFetch({
      "GET /api/health": { status: 200, body: HEALTH_OK },
      "GET /api/resurrections": { status: 200, body: [{ ...row(1), is_test_run: false }] },
    });
    render(<App />);
    openDrawer();
    await screen.findByText("file_1.dbf");
    expect(screen.queryByTestId("show-test-runs")).not.toBeInTheDocument();
  });

  it("shows an empty state", async () => {
    mockFetch({
      "GET /api/health": { status: 200, body: HEALTH_OK },
      "GET /api/resurrections": { status: 200, body: [] },
    });
    render(<App />);
    openDrawer();
    expect(await screen.findByText(/None yet/)).toBeInTheDocument();
  });
});

describe("asArray", () => {
  it("accepts arrays and JSON-encoded arrays, rejects other shapes", () => {
    expect(asArray([1, 2])).toEqual([1, 2]);
    expect(asArray('[{"a":1}]')).toEqual([{ a: 1 }]);
    expect(() => asArray('{"a":1}')).toThrow();
    expect(() => asArray(5)).toThrow();
  });
});
