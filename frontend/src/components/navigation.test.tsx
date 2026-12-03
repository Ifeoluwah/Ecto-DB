import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import App from "../App";
import { getCurrent, setCurrent } from "../lib/current";
import { makeDetail } from "../test/dbfFixture";
import { HEALTH_OK, mockFetch, type Reply } from "../test/fetchMock";
import { setReducedMotion } from "../test/setup";
import { GHOST, PROOF, REAL_TOOLS } from "./GhostDiff/ghostFixtures";

// A full page reload: fresh copies of the app and its in-memory state.
async function reload() {
  vi.resetModules();
  const { default: FreshApp } = await import("../App");
  const fresh = await import("../lib/current");
  return { FreshApp, getFreshCurrent: fresh.getCurrent };
}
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

  it("a full reload with no id in the URL starts fresh at the Altar", async () => {
    setReducedMotion(true);
    serve();
    window.location.hash = "#/xray/res-A";
    const first = render(<App />);
    await screen.findByTestId("xray");
    expect(getCurrent()).toBe("res-A");
    first.unmount();
    // Nothing is stored in the browser for the current resurrection
    expect(Object.keys(sessionStorage).filter((k) => k.includes("current"))).toEqual([]);
    window.location.hash = "#/seance";
    const { FreshApp, getFreshCurrent } = await reload();
    render(<FreshApp />);
    expect(getFreshCurrent()).toBeNull();
    expect(xrayTab()).toHaveAttribute("href", "#/altar");
    await waitFor(() => expect((screen.getByRole("combobox", { name: "Archive" }) as HTMLSelectElement).value).toBe(""));
  });
});

describe("only user choices set the current resurrection", () => {
  it("fresh load: Ghost Diff asks to pick one, selects nothing, and the Altar tab still opens the Altar", async () => {
    setReducedMotion(true);
    const { calls } = serve();
    window.location.hash = "#/ghost-diff";
    render(<App />);
    const pick = await screen.findByTestId("ghost-pick");
    expect(within(pick).getByRole("heading", { name: "Pick a resurrection" })).toBeInTheDocument();
    expect(within(pick).getAllByTestId("recent-chip").map((a) => a.getAttribute("href"))).toEqual([
      "#/ghost-diff/res-B",
      "#/ghost-diff/res-A",
    ]);
    expect(picker().value).toBe("");
    expect(getCurrent()).toBeNull();
    expect(window.location.hash).toBe("#/ghost-diff");
    expect(calls.some((c) => c.key.includes("/real-tools") || c.key.includes("/ghost?"))).toBe(false);
    expect(xrayTab()).toHaveAttribute("href", "#/altar");
    await go(xrayTab().getAttribute("href")!);
    expect(screen.queryByTestId("xray")).not.toBeInTheDocument();
    expect(screen.getByLabelText("DBF file")).toBeInTheDocument();
  });
  it("choosing in the Ghost Diff picker, then the Altar tab opens that X-Ray", async () => {
    setReducedMotion(true);
    serve();
    window.location.hash = "#/ghost-diff";
    render(<App />);
    await screen.findByTestId("ghost-pick");
    fireEvent.change(picker(), { target: { value: "res-A" } });
    await go(window.location.hash);
    await waitFor(() => expect(getCurrent()).toBe("res-A"));
    expect(window.location.hash).toBe("#/ghost-diff/res-A");
    expect(xrayTab()).toHaveAttribute("href", "#/xray/res-A");
    await go(xrayTab().getAttribute("href")!);
    expect(await screen.findByTestId("xray")).toBeInTheDocument();
  });
  it("a recent chip on the Ghost Diff also sets current", async () => {
    setReducedMotion(true);
    serve();
    window.location.hash = "#/ghost-diff";
    render(<App />);
    const chips = await screen.findAllByTestId("recent-chip");
    await go(chips[1].getAttribute("href")!);
    await waitFor(() => expect(getCurrent()).toBe("res-A"));
    expect(xrayTab()).toHaveAttribute("href", "#/xray/res-A");
  });
  it("with an empty History, the Ghost Diff offers the sample chips", async () => {
    setReducedMotion(true);
    serve({ "GET /api/resurrections": { status: 200, body: [] } });
    window.location.hash = "#/ghost-diff";
    render(<App />);
    expect(await screen.findByTestId("sample-chips")).toBeInTheDocument();
    expect(getCurrent()).toBeNull();
    expect(xrayTab()).toHaveAttribute("href", "#/altar");
  });
  it("an upload at the Altar sets current", async () => {
    setReducedMotion(true);
    serve({ "POST /api/resurrect": { status: 200, body: { resurrection_id: "res-A", table_name: "parish" } } });
    window.location.hash = "#/altar";
    render(<App />);
    expect(getCurrent()).toBeNull();
    await userEvent.upload(screen.getByLabelText("DBF file"), new File([new Uint8Array(10)], "parish.dbf"));
    await userEvent.click(screen.getByRole("button", { name: "Resurrect" }));
    await waitFor(() => expect(getCurrent()).toBe("res-A"));
    expect(xrayTab()).toHaveAttribute("href", "#/xray/res-A");
  });
  it("a reload on Ghost Diff after a choice keeps it, because the id is in the URL", async () => {
    setReducedMotion(true);
    serve();
    window.location.hash = "#/ghost-diff";
    const first = render(<App />);
    await screen.findByTestId("ghost-pick");
    fireEvent.change(picker(), { target: { value: "res-A" } });
    await go(window.location.hash);
    expect(window.location.hash).toBe("#/ghost-diff/res-A");
    first.unmount();
    const { FreshApp, getFreshCurrent } = await reload();
    render(<FreshApp />);
    await waitFor(() => expect(picker().value).toBe("res-A"));
    expect(getFreshCurrent()).toBe("res-A");
    expect(xrayTab()).toHaveAttribute("href", "#/xray/res-A");
    expect(screen.queryByTestId("ghost-pick")).not.toBeInTheDocument();
  });
  it("a reload on a bare tab forgets the choice: Ghost Diff asks again", async () => {
    setReducedMotion(true);
    serve();
    window.location.hash = "#/xray/res-B";
    const first = render(<App />);
    await screen.findByTestId("xray");
    first.unmount();
    window.location.hash = "#/ghost-diff";
    const { FreshApp, getFreshCurrent } = await reload();
    render(<FreshApp />);
    expect(await screen.findByTestId("ghost-pick")).toBeInTheDocument();
    expect(getFreshCurrent()).toBeNull();
    expect(xrayTab()).toHaveAttribute("href", "#/altar");
  });
  it("an #/xray/<id> link opens that resurrection on a fresh load", async () => {
    setReducedMotion(true);
    serve();
    window.location.hash = "#/xray/res-B";
    const { FreshApp, getFreshCurrent } = await reload();
    render(<FreshApp />);
    expect(await screen.findByTestId("xray")).toBeInTheDocument();
    expect(getFreshCurrent()).toBe("res-B");
    expect(xrayTab()).toHaveAttribute("href", "#/xray/res-B");
  });
});
