import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import App from "../App";
import { getCurrent, setCurrent } from "../lib/current";
import { makeDetail } from "../test/dbfFixture";
import { HEALTH_OK, mockFetch, type Reply } from "../test/fetchMock";
import { setReducedMotion } from "../test/setup";
import { GHOST, PROOF, REAL_TOOLS } from "./GhostDiff/ghostFixtures";

// Two resurrections from different files; B is the newer one.
const A = { ...makeDetail({ id: "res-A" }), source_filename: "parish.dbf", source_sha256: "a".repeat(64), created_at: "2026-12-01T09:00:00Z", is_test_run: false };
const B = { ...makeDetail({ id: "res-B" }), source_filename: "ledger.dbf", source_sha256: "b".repeat(64), created_at: "2026-12-02T09:00:00Z", is_test_run: false };

function serve(extra: Record<string, Reply> = {}) {
  const per = (d: typeof A): Record<string, Reply> => ({
    [`GET /api/resurrections/${d.id}`]: { status: 200, body: d },
    [`POST /api/resurrections/${d.id}/labels`]: { status: 503, body: { detail: "none" } },
    [`GET /api/resurrections/${d.id}/proof`]: { status: 200, body: { ...PROOF, resurrection_id: d.id } },
    [`GET /api/resurrections/${d.id}/real-tools`]: { status: 200, body: { ...REAL_TOOLS, resurrection_id: d.id } },
    [`GET /api/resurrections/${d.id}/ghost?row=1&limit=20`]: { status: 200, body: { ...GHOST, resurrection_id: d.id } },
  });
  return mockFetch({
    "GET /api/health": { status: 200, body: HEALTH_OK },
    "GET /api/resurrections": { status: 200, body: [B, A] }, // newest first
    "GET /api/seance/presets": { status: 200, body: { presets: [] } },
    "GET /api/seance/audit?limit=5": { status: 200, body: { entries: [], chain_intact: true, first_broken_seq: null, note: "" } },
    "GET /api/resurrections/gone": { status: 404, body: { detail: "Resurrection 'gone' not found" } },
    ...per(A),
    ...per(B),
    ...extra,
  });
}

async function go(hash: string) {
  await act(async () => {
    window.location.hash = hash;
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
}

const navLink = (name: string) => within(screen.getByRole("navigation", { name: "Main" })).getByRole("link", { name });
const xrayTab = () => navLink("Altar & Hex X-Ray");
const picker = () => screen.getByRole("combobox", { name: "Resurrection" }) as HTMLSelectElement;

describe("navigation keeps the current resurrection", () => {
  it("X-Ray → Ghost Diff → back to X-Ray returns to the same resurrection (not the latest)", async () => {
    setReducedMotion(true);
    serve();
    window.location.hash = "#/xray/res-A";
    render(<App />);
    await screen.findByTestId("xray");
    expect(getCurrent()).toBe("res-A");
    expect(xrayTab()).toHaveAttribute("href", "#/xray/res-A");

    await go(navLink("Ghost Diff & Certificate").getAttribute("href")!);
    await waitFor(() => expect(picker().value).toBe("res-A")); // the current one, though res-B is newer
    expect(window.location.hash).toBe("#/ghost-diff/res-A");

    await go(xrayTab().getAttribute("href")!);
    expect(window.location.hash).toBe("#/xray/res-A");
    expect(await screen.findByTestId("xray")).toBeInTheDocument();
  });

  it('"+ New resurrection" opens the Altar without forgetting the current one', async () => {
    setReducedMotion(true);
    serve();
    window.location.hash = "#/xray/res-A";
    render(<App />);
    const link = await screen.findByRole("link", { name: "+ New resurrection" });
    expect(link).toHaveAttribute("href", "#/altar");
    await go(link.getAttribute("href")!);
    expect(screen.queryByTestId("xray")).not.toBeInTheDocument();
    expect(xrayTab()).toHaveAttribute("aria-current", "page"); // the Altar is under the same tab
    expect(getCurrent()).toBe("res-A");
    expect(xrayTab()).toHaveAttribute("href", "#/xray/res-A");
    // History is untouched
    fireEvent.click(screen.getByRole("button", { name: "History" }));
    expect(await screen.findByText("parish.dbf")).toBeInTheDocument();
  });

  it("Ghost Diff follows the current id, and its picker updates it everywhere", async () => {
    setReducedMotion(true);
    setCurrent("res-A");
    serve();
    window.location.hash = "#/ghost-diff";
    render(<App />);
    await waitFor(() => expect(picker().value).toBe("res-A"));
    expect(xrayTab()).toHaveAttribute("href", "#/xray/res-A");

    // The picker navigates to the chosen resurrection; it becomes current on every page
    fireEvent.change(picker(), { target: { value: "res-B" } });
    await go(window.location.hash);
    await waitFor(() => expect(getCurrent()).toBe("res-B"));
    expect(xrayTab()).toHaveAttribute("href", "#/xray/res-B");
    await go("#/seance");
    const archive = (await screen.findByRole("combobox", { name: "Archive" })) as HTMLSelectElement;
    await waitFor(() => expect(archive.value).toBe("res-B"));

    // And the Séance picker changes it back for every page
    fireEvent.change(archive, { target: { value: "res-A" } });
    expect(getCurrent()).toBe("res-A");
    expect(xrayTab()).toHaveAttribute("href", "#/xray/res-A");
  });

  it("the Séance scopes questions to the current resurrection", async () => {
    setReducedMotion(true);
    setCurrent("res-A");
    const { calls } = serve({ "POST /api/seance/ask": { status: 503, body: { detail: "No answer engine available" } } });
    window.location.hash = "#/seance";
    render(<App />);
    await waitFor(() => expect((screen.getByRole("combobox", { name: "Archive" }) as HTMLSelectElement).value).toBe("res-A"));
    fireEvent.change(screen.getByLabelText("Your question"), { target: { value: "how many?" } });
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));
    await waitFor(() => expect(calls.some((c) => c.key === "POST /api/seance/ask")).toBe(true));
    const body = JSON.parse(String(calls.find((c) => c.key === "POST /api/seance/ask")!.init?.body));
    expect(body).toEqual({ question: "how many?", resurrection_id: "res-A" });
  });

  it("falls back to the Altar quietly when the stored id no longer exists", async () => {
    setCurrent("gone");
    serve();
    window.location.hash = "#/xray/gone";
    render(<App />);
    await waitFor(() => expect(window.location.hash).toBe("#/altar"));
    await go(window.location.hash);
    expect(getCurrent()).toBeNull();
    expect(screen.queryByText(/No resurrection with id/)).not.toBeInTheDocument();
    expect(xrayTab()).toHaveAttribute("href", "#/altar");
  });

  it("drops a stale stored id even when the page does not show it", async () => {
    setCurrent("gone");
    serve();
    window.location.hash = "#/graveyard";
    render(<App />);
    await waitFor(() => expect(getCurrent()).toBeNull());
    expect(xrayTab()).toHaveAttribute("href", "#/altar");
  });

  it("a reload keeps the current id", async () => {
    setReducedMotion(true);
    serve();
    window.location.hash = "#/xray/res-A";
    const first = render(<App />);
    await screen.findByTestId("xray");
    first.unmount();
    // Reload on another tab: sessionStorage survives, the hash has no id
    window.location.hash = "#/seance";
    render(<App />);
    expect(xrayTab()).toHaveAttribute("href", "#/xray/res-A");
    await waitFor(() => expect((screen.getByRole("combobox", { name: "Archive" }) as HTMLSelectElement).value).toBe("res-A"));
  });
});
