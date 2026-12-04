import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import FIXTURES from "../../../backend/tests/parsers/header_peek_fixtures.json";
import { mockFetch } from "../test/fetchMock";
import { tinyDbf } from "../test/dbfFixture";
import { Altar } from "./Altar";

const pick = (file: File) => userEvent.upload(screen.getByLabelText("DBF file"), file);

function census(size?: number): File {
  const f = FIXTURES[0];
  const header = Uint8Array.from(atob(f.header_b64), (c) => c.charCodeAt(0));
  const bytes = new Uint8Array(size ?? f.size);
  bytes.set(header.subarray(0, Math.min(header.length, bytes.length)));
  return new File([bytes], "tl_2019_us_county.dbf");
}

describe("Altar header peek (spec 11 Task A)", () => {
  it("shows rows, columns, dialect, last updated and the declared encoding in the drop circle, with no upload", async () => {
    const { calls } = mockFetch({});
    render(<Altar onResurrected={() => {}} />);
    const before = calls.length;
    await pick(census());
    const peek = await screen.findByTestId("header-peek");
    expect(peek).toHaveAttribute("data-ok", "true");
    expect(within(peek).getByTestId("peek-shape")).toHaveTextContent("3,233 rows · 17 columns");
    expect(within(peek).getByTestId("peek-dialect")).toHaveTextContent("dBASE III, no memo");
    expect(within(peek).getByTestId("peek-dialect")).toHaveTextContent("2019");
    expect(within(peek).getByTestId("peek-encoding")).toHaveTextContent("not declared (0x00)");
    expect(within(screen.getByTestId("drop-zone")).getByTestId("peek-name")).toHaveTextContent("tl_2019_us_county.dbf");
    expect(screen.getByRole("button", { name: "Resurrect" })).toBeEnabled();
    expect(calls.length).toBe(before); // the peek makes no network call
  });

  it("names a declared code page", async () => {
    mockFetch({});
    render(<Altar onResurrected={() => {}} />);
    const b = tinyDbf(3);
    b[29] = 0x57;
    await pick(new File([b], "parish.dbf"));
    expect(await screen.findByTestId("peek-encoding")).toHaveTextContent("declared: cp1252");
    expect(screen.getByTestId("peek-shape")).toHaveTextContent("3 rows · 1 column");
  });

  it.each([
    ["a non-dbf file", () => new File([new TextEncoder().encode("id,name\n1,Autauga\n".repeat(50))], "notes.dbf")],
    ["a truncated file", () => census(5000)],
    ["a header claiming 10,000 fields", () => {
      const fields = 10_000;
      const bytes = new Uint8Array(32 + 32 * fields + 1);
      const v = new DataView(bytes.buffer);
      bytes[0] = 0x03;
      v.setUint16(8, 0xffff, true);
      v.setUint16(10, 1 + fields, true);
      for (let i = 0; i < fields; i++) {
        bytes.set([0x46, 0x49, 0x45, 0x4c, 0x44], 32 + 32 * i);
        bytes[32 + 32 * i + 11] = 0x43;
        bytes[32 + 32 * i + 16] = 1;
      }
      return new File([bytes], "wide.dbf");
    }],
  ])("%s shows 'Not a readable .dbf header' with Resurrect disabled", async (_label, make) => {
    mockFetch({});
    render(<Altar onResurrected={() => {}} />);
    await pick(make());
    const peek = await screen.findByTestId("header-peek");
    expect(peek).toHaveAttribute("data-ok", "false");
    expect(peek).toHaveTextContent("Not a readable .dbf header");
    expect(screen.getByRole("button", { name: "Resurrect" })).toBeDisabled();
  });

  it("renders a hostile file name as text, never HTML", async () => {
    mockFetch({});
    render(<Altar onResurrected={() => {}} />);
    const name = '<img src=x onerror="alert(1)">.dbf';
    await pick(new File([tinyDbf()], name));
    await waitFor(() => expect(screen.getByTestId("peek-name")).toHaveTextContent(name));
    expect(screen.getByTestId("drop-zone").querySelector("img")).toBeNull();
  });
});
