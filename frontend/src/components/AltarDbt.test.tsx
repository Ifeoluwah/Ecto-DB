import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { mockFetch } from "../test/fetchMock";
import { tinyDbf } from "../test/dbfFixture";
import { typeMeaning } from "../lib/byteMap";
import { Altar } from "./Altar";

const ON = { status: 200, body: { cpg: true, zip: false, url: false, memo_dbt: true } };
const OFF = { status: 200, body: { cpg: true, zip: false, url: false, memo_dbt: false } };
const input = () => screen.getByLabelText("DBF file") as HTMLInputElement;
const vestry = () => {
  const b = tinyDbf();
  b[0] = 0x83; // dBASE III with memo
  return new File([b], "vestry.dbf");
};
const posts = (calls: { key: string; init?: RequestInit }[]) => calls.filter((c) => c.key.startsWith("POST "));

async function ready(features = ON) {
  const fetched = mockFetch({
    "GET /api/ingest/features": features,
    "POST /api/resurrect": { status: 200, body: { resurrection_id: "new-id" } },
  });
  render(<Altar onResurrected={vi.fn()} />);
  await waitFor(() => expect(input().accept).toBe(features.body.memo_dbt ? ".dbf,.cpg,.dbt" : ".dbf,.cpg"));
  return fetched;
}

describe("Altar .dbt memo file (spec 11 Task D)", () => {
  it("pairs the .dbf with its .dbt and uploads both; the peek names the memo dialect", async () => {
    const { calls } = await ready();
    await userEvent.upload(input(), [vestry(), new File([new Uint8Array(512)], "VESTRY.DBT")]);
    expect(await screen.findByTestId("peek-dbt")).toHaveTextContent("+ VESTRY.DBT · .dbt memo");
    expect(await screen.findByTestId("peek-dialect")).toHaveTextContent("dBASE III with memo");
    await userEvent.click(screen.getByRole("button", { name: "Resurrect" }));
    await waitFor(() => expect(posts(calls)).toHaveLength(1));
    const body = posts(calls)[0].init?.body as FormData;
    expect((body.get("dbt") as File).name).toBe("VESTRY.DBT");
  });

  it.each([
    ["a FoxPro .fpt", () => [vestry(), new File(["x"], "vestry.fpt")], "FoxPro .fpt memo files are not supported"],
    ["a .dbt of another file", () => [vestry(), new File(["x"], "ledger.dbt")], "ledger.dbt does not belong to vestry.dbf"],
  ])("refuses %s before any upload", async (_label, make, message) => {
    const { calls } = await ready();
    fireEvent.drop(screen.getByTestId("drop-zone"), { dataTransfer: { files: make() } });
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(posts(calls)).toHaveLength(0);
  });

  it("offers no .dbt when the server has INGEST_MEMO_DBT off", async () => {
    await ready(OFF);
    fireEvent.drop(screen.getByTestId("drop-zone"), { dataTransfer: { files: [vestry(), new File(["x"], "vestry.dbt")] } });
    expect(await screen.findByRole("alert")).toHaveTextContent(".dbt memo files are not accepted on this server.");
  });

  it("names the memo type in the field cards", () => {
    expect(typeMeaning("M")).toBe("Memo (.dbt)");
  });
});
