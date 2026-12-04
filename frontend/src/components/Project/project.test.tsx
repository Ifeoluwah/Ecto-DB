import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import App from "../../App";
import type { Project, ProjectFile } from "../../api";
import { rememberedProjects, rememberProject } from "../../lib/projects";
import { makeDetail } from "../../test/dbfFixture";
import { HEALTH_OK, mockFetch, type Reply } from "../../test/fetchMock";
import { setReducedMotion } from "../../test/setup";
import { Altar } from "../Altar";
import { ProjectPage } from "./ProjectPage";

const PID = "AbCdEfGhIjKlMnOpQrStUv";

function file(over: Partial<ProjectFile> & { resurrection_id: string; filename: string }): ProjectFile {
  return {
    table: over.filename.replace(".dbf", ""),
    source_sha256: over.filename.padEnd(64, "0").slice(0, 64),
    records: 3,
    encoding: "cp1252",
    encoding_source: "Header-Extracted",
    header_date: "1997-03-14",
    created_at: "2026-12-03T10:00:00Z",
    certificate: { present: true, seq: 7, records_match: true, verified: true },
    real_tools: [
      { tool: "gdal", name: "GDAL (pyogrio)", short: "GDAL", version: "3", status: "ok", error: null, total_altered: 1 },
      { tool: "csv_round_trip", name: "pandas CSV round trip", short: "CSV", version: "3", status: "ok", error: null, total_altered: 3 },
    ],
    real_tools_status: "ready",
    real_tool_total: 3,
    worst_tool: "csv_round_trip",
    ...over,
  };
}

function project(files: ProjectFile[], over: Partial<Project> = {}): Project {
  const ready = files.filter((f) => f.real_tools_status === "ready");
  const verified = files.filter((f) => f.certificate.verified).length;
  return {
    id: PID,
    name: "Parish & ledger",
    created_at: "2026-12-03T09:00:00Z",
    is_demo: false,
    files,
    totals: {
      files: files.length,
      records: files.reduce((s, f) => s + (f.records ?? 0), 0),
      verified,
      tools_altered: ready.length ? ready.reduce((s, f) => s + (f.real_tool_total ?? 0), 0) : null,
      tools_pending: files.length - ready.length,
      lazarus_altered: files.length && verified === files.length ? 0 : null,
    },
    certificate_chain_intact: true,
    max_files: 50,
    ...over,
  };
}

const TWO = project([
  file({ resurrection_id: "f-1", filename: "parish.dbf", records: 3 }),
  file({ resurrection_id: "f-2", filename: "ledger.dbf", records: 2, real_tool_total: 2, header_date: null }),
]);

describe("project page", () => {
  it("shows the name, the totals strip and the file table, all from the API", async () => {
    mockFetch({ [`GET /api/projects/${PID}`]: { status: 200, body: TWO } });
    render(<ProjectPage id={PID} />);
    expect(await screen.findByRole("heading", { name: "Parish & ledger" })).toBeInTheDocument();
    expect(screen.getByTestId("project-totals")).toHaveTextContent(
      "2 files · 5 records · 2 of 2 verified · tools would have altered 5 values · Lazarus 0",
    );
    const rows = screen.getAllByTestId("project-file-row");
    expect(rows.map((r) => within(r).getByRole("link").textContent)).toEqual(["parish.dbf", "ledger.dbf"]);
    expect(rows[0]).toHaveTextContent("14 Mar 1997");
    expect(rows[1]).toHaveTextContent("—"); // no header date: nothing is invented
    expect(within(rows[0]).getByTestId("dot-certificate")).toHaveAttribute("data-state", "pass");
    expect(within(rows[0]).getByRole("link")).toHaveAttribute("href", `#/project/${PID}/file/f-1`);
    // Remembered for the History drawer
    expect(rememberedProjects()).toEqual([{ id: PID, name: "Parish & ledger" }]);
  });

  it("follows the data: pending comparisons, an unverified file, other numbers", async () => {
    const p = project([
      file({ resurrection_id: "f-1", filename: "a.dbf", records: 1200 }),
      file({
        resurrection_id: "f-2",
        filename: "b.dbf",
        records: 34,
        certificate: { present: true, seq: 9, records_match: true, verified: false },
        real_tools: null,
        real_tools_status: "pending",
        real_tool_total: null,
        worst_tool: null,
      }),
    ]);
    mockFetch({ [`GET /api/projects/${PID}`]: { status: 200, body: p } });
    render(<ProjectPage id={PID} />);
    const strip = await screen.findByTestId("project-totals");
    expect(strip).toHaveTextContent("2 files · 1,234 records · 1 of 2 verified · comparing standard tools on 1 file… · Lazarus: not every file verified");
    expect(strip).not.toHaveTextContent("Lazarus 0");
    const rows = screen.getAllByTestId("project-file-row");
    expect(within(rows[1]).getByTestId("dot-certificate")).toHaveAttribute("data-state", "fail");
    expect(rows[1]).toHaveTextContent("comparing…");
  });

  it("says plainly that projects are unlisted, not private, and offers no way to delete", async () => {
    mockFetch({ [`GET /api/projects/${PID}`]: { status: 200, body: TWO } });
    render(<ProjectPage id={PID} />);
    expect(await screen.findByTestId("unlisted-note")).toHaveTextContent(
      "Projects are unlisted, not private: anyone with this link can view them. " +
        "Their tables can also be read through the public read-only GraphQL API.",
    );
    expect(screen.queryByRole("button", { name: /delete|remove/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /delete|remove/i })).not.toBeInTheDocument();
  });

  it("an unknown link says so", async () => {
    mockFetch({ [`GET /api/projects/${PID}`]: { status: 404, body: { detail: "Project not found" } } });
    render(<ProjectPage id={PID} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("No project with this link.");
  });

  it("uploads several dropped files one per request, refusing non-.dbf files locally", async () => {
    let state = project([]);
    const uploaded: string[] = [];
    const { calls } = mockFetch({
      [`GET /api/projects/${PID}`]: () => ({ status: 200, body: state }),
      [`POST /api/projects/${PID}/files`]: (init?: RequestInit): Reply => {
        const f = (init?.body as FormData).get("files") as File;
        uploaded.push(f.name);
        const id = `f-${uploaded.length}`;
        state = project([...state.files, file({ resurrection_id: id, filename: f.name })]);
        return {
          status: 200,
          body: { results: [{ filename: f.name, status: "resurrected", resurrection_id: id, table_name: "t", row_count: 3,
            verification: { record_count_ok: true, checksum_ok: true, round_trip_ok: true, round_trip_verified: true } }] },
        };
      },
    });
    render(<ProjectPage id={PID} />);
    await screen.findByTestId("project-totals");
    const files = [new File([new Uint8Array(4)], "parish.dbf"), new File([new Uint8Array(4)], "notes.txt"), new File([new Uint8Array(4)], "ledger.dbf")];
    fireEvent.drop(screen.getByTestId("project-drop-zone"), { dataTransfer: { files } });
    await waitFor(() => expect(screen.getAllByTestId("project-file-row")).toHaveLength(2));
    expect(uploaded).toEqual(["parish.dbf", "ledger.dbf"]); // one request each, in order; notes.txt never sent
    expect(calls.filter((c) => c.key.startsWith("POST")).length).toBe(2);
    const states = screen.getAllByTestId("upload-row").map((r) => r.getAttribute("data-state"));
    expect(states).toEqual(["resurrected", "refused", "resurrected"]);
    expect(screen.getAllByTestId("upload-row")[1]).toHaveTextContent("not a .dbf file");
    expect(screen.getByTestId("project-totals")).toHaveTextContent("2 files · 6 records · 2 of 2 verified");
  });
});

describe("Altar: create a project", () => {
  it("names a project, creates it and opens it", async () => {
    const { calls } = mockFetch({
      "GET /api/projects/demo": { status: 404, body: { detail: "No demo project yet" } },
      "POST /api/projects": { status: 201, body: { id: PID, name: "Parish records", created_at: "2026-12-03T09:00:00Z" } },
    });
    render(<Altar onResurrected={() => {}} />);
    await userEvent.click(screen.getByRole("button", { name: "Create a project" }));
    await userEvent.type(screen.getByLabelText("Project name"), "Parish records");
    await userEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(window.location.hash).toBe(`#/project/${PID}`));
    const post = calls.find((c) => c.key === "POST /api/projects")!;
    expect(JSON.parse(String(post.init?.body))).toEqual({ name: "Parish records" });
    expect(rememberedProjects()).toEqual([{ id: PID, name: "Parish records" }]);
    expect(screen.queryByRole("link", { name: /Open the demo project/ })).not.toBeInTheDocument();
  });

  it("Enter in the name creates the project and never submits the upload form (no nested forms)", async () => {
    const { calls } = mockFetch({
      "GET /api/projects/demo": { status: 404, body: { detail: "No demo project yet" } },
      "POST /api/projects": { status: 201, body: { id: PID, name: "Ledgers", created_at: "2026-12-03T09:00:00Z" } },
    });
    render(<Altar onResurrected={() => {}} />);
    await userEvent.click(screen.getByRole("button", { name: "Create a project" }));
    expect(document.querySelectorAll("form form")).toHaveLength(0);
    await userEvent.type(screen.getByLabelText("Project name"), "Ledgers{Enter}");
    await waitFor(() => expect(window.location.hash).toBe(`#/project/${PID}`));
    expect(calls.map((c) => c.key).filter((k) => k.startsWith("POST"))).toEqual(["POST /api/projects"]);
  });

  it("links to the demo project when the seed made one", async () => {
    mockFetch({ "GET /api/projects/demo": { status: 200, body: { id: PID, name: "Demo project: heritage archives" } } });
    render(<Altar onResurrected={() => {}} />);
    expect(await screen.findByRole("link", { name: "Open the demo project →" })).toHaveAttribute("href", `#/project/${PID}`);
  });
});

const A = { ...makeDetail({ id: "f-1" }), source_filename: "parish.dbf", source_sha256: "a".repeat(64), created_at: "2026-12-01T09:00:00Z", is_test_run: false, project_id: PID };
const SINGLE = { ...makeDetail({ id: "s-1" }), source_filename: "census.dbf", source_sha256: "c".repeat(64), created_at: "2026-12-02T09:00:00Z", is_test_run: false };

function serveApp() {
  return mockFetch({
    "GET /api/health": { status: 200, body: HEALTH_OK },
    "GET /api/resurrections": { status: 200, body: [SINGLE] },
    [`GET /api/projects/${PID}`]: { status: 200, body: TWO },
    [`GET /api/projects/${PID}/summary`]: { status: 200, body: { id: PID, name: "Parish & ledger", file_count: 2 } },
    "GET /api/resurrections/f-1": { status: 200, body: A },
    "POST /api/resurrections/f-1/labels": { status: 503, body: { detail: "none" } },
  });
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
async function startAt(hash: string) {
  window.location.hash = hash;
  await tick();
}

describe("projects in the app", () => {
  it("a file opens its X-Ray inside the project, under the breadcrumb Project › file", async () => {
    setReducedMotion(true);
    serveApp();
    await startAt(`#/project/${PID}`);
    render(<App />);
    const link = (await screen.findAllByTestId("project-file-row"))[0].querySelector("a")!;
    await act(async () => {
      window.location.hash = link.getAttribute("href")!;
      window.dispatchEvent(new HashChangeEvent("hashchange"));
      await tick();
    });
    expect(await screen.findByTestId("xray")).toBeInTheDocument();
    const crumb = await screen.findByTestId("project-crumb");
    expect(within(crumb).getByRole("link", { name: "Parish & ledger" })).toHaveAttribute("href", `#/project/${PID}`);
    expect(within(crumb).getByText("parish.dbf")).toHaveAttribute("aria-current", "page");
  });

  it("History lists the browser's projects, with file counts, above single files", async () => {
    setReducedMotion(true);
    serveApp();
    rememberProject(PID, "Parish & ledger");
    await startAt("#/altar");
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "History" }));
    const projects = await screen.findByTestId("history-projects");
    await waitFor(() => expect(projects).toHaveTextContent("2 files"));
    const link = within(projects).getByRole("link", { name: /Parish & ledger/ });
    expect(link).toHaveAttribute("href", `#/project/${PID}`);
    const single = await screen.findByText("census.dbf");
    expect(projects.compareDocumentPosition(single) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText("Single files")).toBeInTheDocument();
  });

  it("History without projects looks as before", async () => {
    setReducedMotion(true);
    serveApp();
    await startAt("#/altar");
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "History" }));
    expect(await screen.findByText("census.dbf")).toBeInTheDocument();
    expect(screen.queryByTestId("history-projects")).not.toBeInTheDocument();
    expect(screen.queryByText("Single files")).not.toBeInTheDocument();
  });
});
