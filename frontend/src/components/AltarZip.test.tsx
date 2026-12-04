import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { ZipImportResult } from "../api";
import { getCurrent, getCurrentProject } from "../lib/current";
import { mockFetch } from "../test/fetchMock";
import { tinyDbf } from "../test/dbfFixture";
import { Altar } from "./Altar";

const ON = { status: 200, body: { cpg: true, zip: true, url: false, memo_dbt: true } };
const OFF = { status: 200, body: { cpg: true, zip: false, url: false, memo_dbt: true } };
const input = () => screen.getByLabelText("DBF file") as HTMLInputElement;
const zip = (name = "parish archive.zip") => new File([new Uint8Array([0x50, 0x4b, 3, 4])], name);

const RESULT: ZipImportResult = {
  project_id: "AbCdEfGhIjKlMnOpQrStUv",
  name: "parish archive",
  files: 3,
  verified: 2,
  summary: "2 of 3 verified",
  results: [
    { filename: "parish.dbf", status: "resurrected", resurrection_id: "r1", table_name: "parish", row_count: 2,
      verification: { record_count_ok: true, checksum_ok: true, round_trip_ok: true, round_trip_verified: true } },
    { filename: "ledger.dbf", status: "resurrected", resurrection_id: "r2", table_name: "ledger", row_count: 2,
      verification: { record_count_ok: true, checksum_ok: true, round_trip_ok: true, round_trip_verified: true } },
    { filename: "vestry.dbf", status: "refused", http_status: 422, detail: "MemoFieldError", reasons: ["Field NOTES is type 'M' (memo)"] },
  ],
  ignored: [{ name: "README.txt", reason: "not a .dbf, .cpg or .dbt" }],
};

async function ready(features = ON, reply: { status: number; body: unknown } = { status: 201, body: RESULT }) {
  const fetched = mockFetch({ "GET /api/ingest/features": features, "POST /api/projects/import-zip": reply });
  render(<Altar onResurrected={vi.fn()} />);
  await waitFor(() => expect(input().accept).toContain(features.body.zip ? ".zip" : ".dbt"));
  return fetched;
}

describe("Altar zip -> project (spec 11 Task E)", () => {
  it("offers 'Resurrect as project' and lists n of m verified, failures and ignored entries", async () => {
    const { calls } = await ready();
    await userEvent.upload(input(), zip());
    expect(screen.getByTestId("zip-name")).toHaveTextContent("parish archive.zip");
    expect(screen.queryByRole("button", { name: "Resurrect" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Resurrect as project" }));
    const result = await screen.findByTestId("zip-result");
    expect(within(result).getByTestId("zip-summary")).toHaveTextContent("2 of 3 verified");
    expect(within(result).getByTestId("zip-failures")).toHaveTextContent("vestry.dbf: Field NOTES is type 'M' (memo)");
    expect(within(result).getByTestId("zip-ignored")).toHaveTextContent("1 entry ignored");
    expect(within(result).getByTestId("zip-ignored")).toHaveTextContent("README.txt · not a .dbf, .cpg or .dbt");
    expect(within(result).getByRole("link", { name: "Open project →" })).toHaveAttribute("href", expect.stringContaining(RESULT.project_id));
    // The new project and its first verified file are current, for Ghost Diff and the Séance.
    expect(getCurrentProject()).toBe(RESULT.project_id);
    expect(getCurrent()).toBe("r1");
    const post = calls.find((c) => c.key === "POST /api/projects/import-zip");
    expect(((post?.init?.body as FormData).get("file") as File).name).toBe("parish archive.zip");
  });

  it("shows the server's refusal of a hostile zip", async () => {
    await ready(ON, { status: 422, body: { detail: "zip entry '../../evil.dbf' climbs out of the archive with '..'" } });
    await userEvent.upload(input(), zip());
    await userEvent.click(screen.getByRole("button", { name: "Resurrect as project" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("climbs out of the archive");
    expect(screen.queryByTestId("zip-result")).not.toBeInTheDocument();
  });

  it("refuses a zip dropped together with other files", async () => {
    await ready();
    fireEvent.drop(screen.getByTestId("drop-zone"), { dataTransfer: { files: [zip(), new File([tinyDbf()], "a.dbf")] } });
    expect(await screen.findByRole("alert")).toHaveTextContent("Drop the .zip on its own");
  });

  it("does not offer zips when the server has them off", async () => {
    await ready(OFF);
    expect(input().accept).not.toContain(".zip");
    fireEvent.drop(screen.getByTestId("drop-zone"), { dataTransfer: { files: [zip()] } });
    expect(await screen.findByRole("alert")).toHaveTextContent("Zip archives are not accepted on this server.");
  });
});
