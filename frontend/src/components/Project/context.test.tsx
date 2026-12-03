import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import App from "../../App";
import type { Project, ProjectFile } from "../../api";
import { getCurrent, getCurrentProject } from "../../lib/current";
import { makeDetail } from "../../test/dbfFixture";
import { HEALTH_OK, mockFetch, type Reply } from "../../test/fetchMock";
import { setReducedMotion } from "../../test/setup";

const PID = "AbCdEfGhIjKlMnOpQrStUv";

function file(id: string, filename: string): ProjectFile {
  return {
    resurrection_id: id, filename, source_sha256: id.padEnd(64, "0"), table: filename.replace(".dbf", ""),
    records: 3, encoding: "cp1252", encoding_source: "Header-Extracted", header_date: null,
    created_at: "2026-12-03T10:00:00Z", certificate: { present: true, seq: 1, records_match: true, verified: true },
    real_tools: [], real_tools_status: "ready", real_tool_total: 0, worst_tool: null,
  };
}
const PROJECT: Project = {
  id: PID, name: "Parish & ledger", created_at: "2026-12-03T09:00:00Z", is_demo: false,
  files: [file("f-1", "parish.dbf"), file("f-2", "ledger.dbf")],
  totals: { files: 2, records: 6, verified: 2, tools_altered: 0, tools_pending: 0, lazarus_altered: 0 },
  certificate_chain_intact: true, max_files: 50,
};
const detail = (id: string, name: string, project_id: string | null) => ({
  ...makeDetail({ id }), source_filename: name, source_sha256: id.padEnd(64, "0"), created_at: "2026-12-01T09:00:00Z",
  is_test_run: false, project_id,
});
const SINGLE = detail("s-1", "census.dbf", null);

function serve(extra: Record<string, Reply> = {}) {
  return mockFetch({
    "GET /api/health": { status: 200, body: HEALTH_OK },
    "GET /api/resurrections": { status: 200, body: [SINGLE] },
    [`GET /api/projects/${PID}`]: { status: 200, body: PROJECT },
    [`GET /api/projects/${PID}/summary`]: { status: 200, body: { id: PID, name: PROJECT.name, file_count: 2 } },
    "GET /api/resurrections/f-1": { status: 200, body: detail("f-1", "parish.dbf", PID) },
    "GET /api/resurrections/f-2": { status: 200, body: detail("f-2", "ledger.dbf", PID) },
    "GET /api/resurrections/s-1": { status: 200, body: SINGLE },
    "POST /api/resurrections/f-1/labels": { status: 503, body: { detail: "none" } },
    "POST /api/resurrections/f-2/labels": { status: 503, body: { detail: "none" } },
    "POST /api/resurrections/s-1/labels": { status: 503, body: { detail: "none" } },
    [`GET /api/seance/presets?project_id=${PID}`]: {
      status: 200,
      body: { presets: [{ id: "project-counts", title: "Compare record counts across this project's files", explains: "",
        expect: "allowed", sql: "SELECT 1", available: true, unavailable_reason: null, ring1: { passed: true, detail: null }, check_ok: true }] },
    },
    "GET /api/seance/presets": { status: 200, body: { presets: [] } },
    "GET /api/seance/audit?limit=5": { status: 200, body: { entries: [], chain_intact: true, first_broken_seq: null, note: "" } },
    ...extra,
  });
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
async function startAt(hash: string) {
  window.location.hash = hash;
  await tick();
}
async function go(hash: string) {
  await act(async () => {
    window.location.hash = hash;
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    await tick();
  });
}
const switcher = () => screen.getByRole("combobox", { name: "Project file" }) as HTMLSelectElement;
const options = (s: HTMLSelectElement) => [...s.options].filter((o) => !o.disabled).map((o) => o.textContent);

describe("project context everywhere", () => {
  it("X-Ray inside a project: breadcrumb and a switcher limited to the project's files", async () => {
    setReducedMotion(true);
    serve();
    await startAt(`#/project/${PID}/file/f-1`);
    render(<App />);
    const bar = await screen.findByTestId("project-bar");
    expect(within(bar).getByRole("link", { name: "Parish & ledger" })).toHaveAttribute("href", `#/project/${PID}`);
    expect(within(within(bar).getByTestId("project-crumb")).getByText("parish.dbf")).toHaveAttribute("aria-current", "page");
    expect(options(switcher())).toEqual(["parish.dbf", "ledger.dbf"]); // never census.dbf, a single file
    expect(switcher().value).toBe("f-1");
    fireEvent.change(switcher(), { target: { value: "f-2" } });
    await go(window.location.hash);
    expect(window.location.hash).toBe(`#/project/${PID}/file/f-2`);
    await waitFor(() => expect(getCurrent()).toBe("f-2"));
    expect(getCurrentProject()).toBe(PID);
  });

  it("Ghost Diff inside a project offers only the project's files", async () => {
    setReducedMotion(true);
    serve();
    await startAt(`#/project/${PID}`);
    render(<App />);
    await screen.findByTestId("project-page");
    await go("#/ghost-diff");
    await screen.findByTestId("project-bar");
    const picker = (await screen.findByRole("combobox", { name: "Resurrection" })) as HTMLSelectElement;
    // The source filename only; the table is in each option's tooltip
    expect(options(picker)).toEqual(["parish.dbf", "ledger.dbf"]);
    expect([...picker.options].filter((o) => !o.disabled).map((o) => o.title)).toEqual(["table resurrected.parish", "table resurrected.ledger"]);
    expect(picker.className).not.toContain("max-w-");
    expect(options(switcher())).toEqual(["parish.dbf", "ledger.dbf"]);
    fireEvent.change(switcher(), { target: { value: "f-2" } });
    await go(window.location.hash);
    expect(window.location.hash).toBe("#/ghost-diff/f-2");
    await waitFor(() => expect(getCurrent()).toBe("f-2"));
  });

  it("the Séance in a project is scoped to every project table, for questions, SQL and presets", async () => {
    setReducedMotion(true);
    const { calls } = serve({
      "POST /api/seance/ask": { status: 503, body: { detail: "No answer engine available" } },
      "POST /api/seance/sql": { status: 503, body: { detail: "No" } },
      [`POST /api/seance/presets/project-counts/run?project_id=${PID}`]: { status: 503, body: { detail: "No" } },
    });
    await startAt(`#/project/${PID}`);
    render(<App />);
    await screen.findByTestId("project-page");
    await go("#/seance");
    expect(await screen.findByTestId("seance-project-scope")).toHaveTextContent("All 2 files in this project");
    expect(screen.queryByRole("combobox", { name: "Archive" })).not.toBeInTheDocument();
    expect(await screen.findByTestId("project-bar")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Your question"), { target: { value: "how many?" } });
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));
    await waitFor(() => expect(calls.some((c) => c.key === "POST /api/seance/ask")).toBe(true));
    const body = JSON.parse(String(calls.find((c) => c.key === "POST /api/seance/ask")!.init?.body));
    expect(body).toEqual({ question: "how many?", project_id: PID });
    const preset = await screen.findByRole("button", { name: /Compare record counts across this project's files/ });
    fireEvent.click(preset);
    await waitFor(() => expect(calls.some((c) => c.key === `POST /api/seance/presets/project-counts/run?project_id=${PID}`)).toBe(true));
    expect(calls.some((c) => c.key === `GET /api/seance/presets?project_id=${PID}`)).toBe(true);
  });

  it("opening a single file leaves the project; so does + New resurrection", async () => {
    setReducedMotion(true);
    serve();
    await startAt(`#/project/${PID}/file/f-1`);
    render(<App />);
    await screen.findByTestId("project-bar");
    expect(getCurrentProject()).toBe(PID);
    await go("#/xray/s-1");
    await waitFor(() => expect(getCurrentProject()).toBeNull());
    expect(screen.queryByTestId("project-bar")).not.toBeInTheDocument();

    await go(`#/project/${PID}/file/f-1`);
    await waitFor(() => expect(getCurrentProject()).toBe(PID));
    fireEvent.click(await screen.findByRole("link", { name: "+ New resurrection" }));
    await go("#/altar");
    expect(getCurrentProject()).toBeNull();
    expect(getCurrent()).toBeNull();
  });

  it("an #/xray link to a project file finds its project", async () => {
    setReducedMotion(true);
    serve();
    await startAt("#/xray/f-2");
    render(<App />);
    await waitFor(() => expect(getCurrentProject()).toBe(PID));
    const bar = await screen.findByTestId("project-bar");
    expect(within(within(bar).getByTestId("project-crumb")).getByText("ledger.dbf")).toHaveAttribute("aria-current", "page");
  });
});
