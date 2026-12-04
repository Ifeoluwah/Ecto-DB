import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { mockFetch } from "../test/fetchMock";
import { tinyDbf } from "../test/dbfFixture";
import { Altar, CPG_MAX_BYTES } from "./Altar";
import { GhostDiffPage } from "./GhostDiff/GhostDiffPage";
import { ID, PROOF, serveGhost } from "./GhostDiff/ghostFixtures";

const FEATURES_ON = { status: 200, body: { cpg: true, zip: false, url: false, memo_dbt: false } };
const FEATURES_OFF = { status: 200, body: { cpg: false, zip: false, url: false, memo_dbt: false } };
const input = () => screen.getByLabelText("DBF file") as HTMLInputElement;
const dbf = (name = "parish.dbf") => new File([tinyDbf()], name);
const cpg = (name = "PARISH.CPG", text = "437") => new File([text], name);
const posts = (calls: { key: string }[]) => calls.filter((c) => c.key.startsWith("POST "));

async function ready(features = FEATURES_ON) {
  const fetched = mockFetch({
    "GET /api/ingest/features": features,
    "POST /api/resurrect": { status: 200, body: { resurrection_id: "new-id" } },
  });
  render(<Altar onResurrected={vi.fn()} />);
  await waitFor(() => expect(input().accept).toBe(features.body.cpg ? ".dbf,.cpg" : ".dbf"));
  return fetched;
}

describe("Altar .cpg sidecar (spec 11 Task B)", () => {
  it("pairs a .dbf with its .cpg (case-insensitive stem) and uploads both", async () => {
    const { calls } = await ready();
    expect(input().multiple).toBe(true);
    await userEvent.upload(input(), [dbf(), cpg()]);
    expect(await screen.findByTestId("peek-cpg")).toHaveTextContent("+ PARISH.CPG · .cpg sidecar");
    await userEvent.click(screen.getByRole("button", { name: "Resurrect" }));
    await waitFor(() => expect(posts(calls)).toHaveLength(1));
    const form = posts(calls)[0] as unknown as { init: RequestInit };
    const body = form.init.body as FormData;
    expect((body.get("file") as File).name).toBe("parish.dbf");
    expect((body.get("cpg") as File).name).toBe("PARISH.CPG");
  });

  it.each([
    ["a .cpg of another file", [dbf(), cpg("ledger.cpg")], "ledger.cpg does not belong to parish.dbf"],
    ["an oversized .cpg", [dbf(), cpg("parish.cpg", "1".repeat(CPG_MAX_BYTES + 1))], `at most ${CPG_MAX_BYTES} bytes`],
    ["a .cpg alone", [cpg()], "Choose the .dbf together with its sidecar files."],
    ["two .dbf files", [dbf(), dbf("ledger.dbf")], "Choose one .dbf at a time"],
  ])("refuses %s before any upload", async (_label, files, message) => {
    const { calls } = await ready();
    await userEvent.upload(input(), files as File[]);
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(screen.queryByRole("button", { name: "Resurrect" })).not.toBeInTheDocument();
    expect(posts(calls)).toHaveLength(0);
  });

  it("offers no .cpg when the server has INGEST_CPG off", async () => {
    await ready(FEATURES_OFF);
    expect(input().multiple).toBe(false);
    const { fireEvent } = await import("@testing-library/react");
    fireEvent.drop(screen.getByTestId("drop-zone"), { dataTransfer: { files: [dbf(), cpg()] } });
    expect(await screen.findByRole("alert")).toHaveTextContent(".cpg sidecars are not accepted on this server.");
  });
});

describe("Certificate lists the .cpg (spec 11 Task B)", () => {
  it("shows the sidecar's name, declared code page and SHA-256", async () => {
    const sha = "c0".repeat(32);
    serveGhost({ ...PROOF, sidecars: [{ kind: "cpg", filename: "PARISH.CPG", sha256: sha, size: 5, used: true, declares: "cp437" }] });
    render(<GhostDiffPage id={ID} />);
    const line = await screen.findByTestId("sidecar-cpg");
    expect(line).toHaveTextContent("Sidecar .cpg");
    expect(line).toHaveTextContent("PARISH.CPG · declares cp437");
    expect(within(line).getByTitle(sha)).toHaveTextContent(`sha256: ${sha.slice(0, 8)}…${sha.slice(-8)}`);
  });

  it("shows no sidecar line without one", async () => {
    serveGhost();
    render(<GhostDiffPage id={ID} />);
    await screen.findByTestId("ghost-certificate");
    expect(screen.queryByTestId("sidecar-cpg")).not.toBeInTheDocument();
  });
});
