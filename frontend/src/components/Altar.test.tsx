import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { mockFetch, type Reply } from "../test/fetchMock";
import { Altar } from "./Altar";
import { tinyDbf } from "../test/dbfFixture";

// Only uploads: the Altar also loads the Graveyard on mount for the sample chip's file facts.
const posts = (calls: { key: string; init?: RequestInit }[]) => calls.filter((c) => c.key.startsWith("POST "));
const dbf = (name = "parish.dbf") => new File([tinyDbf()], name);

async function pick(file: File) {
  await userEvent.upload(screen.getByLabelText("DBF file"), file);
}

describe("Altar", () => {
  it("uploads with the chosen encoding and reports the new resurrection", async () => {
    const onResurrected = vi.fn();
    const { calls } = mockFetch({
      "POST /api/resurrect": { status: 200, body: { resurrection_id: "new-id", table_name: "parish" } },
    });
    render(<Altar onResurrected={onResurrected} />);
    await pick(dbf());
    await userEvent.selectOptions(screen.getByLabelText("Encoding override"), "cp850");
    await userEvent.click(screen.getByRole("button", { name: "Resurrect" }));

    await waitFor(() => expect(onResurrected).toHaveBeenCalledWith("new-id"));
    const body = posts(calls)[0].init?.body as FormData;
    expect((body.get("file") as File).name).toBe("parish.dbf");
    expect(body.get("encoding")).toBe("cp850");
  });

  it("sends no encoding field for Auto-detect", async () => {
    const { calls } = mockFetch({ "POST /api/resurrect": { status: 200, body: { resurrection_id: "x" } } });
    render(<Altar onResurrected={() => {}} />);
    await pick(dbf());
    await userEvent.click(screen.getByRole("button", { name: "Resurrect" }));
    await waitFor(() => expect(posts(calls)).toHaveLength(1));
    expect((posts(calls)[0].init?.body as FormData).has("encoding")).toBe(false);
  });

  it("accepts a dropped file", async () => {
    render(<Altar onResurrected={() => {}} />);
    fireEvent.drop(screen.getByTestId("drop-zone"), { dataTransfer: { files: [dbf("dropped.dbf")] } });
    expect(await screen.findByText("dropped.dbf")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Resurrect" })).toBeEnabled();
  });

  it("shows the backend ParseError detail and points to the encoding override", async () => {
    const detail =
      "record 3, field 'NAME': cannot decode byte 0x81 as cp1252; use the encoding override parameter to specify the correct encoding";
    mockFetch({ "POST /api/resurrect": { status: 422, body: { detail } } });
    render(<Altar onResurrected={() => {}} />);
    await pick(dbf());
    await userEvent.click(screen.getByRole("button", { name: "Resurrect" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(detail);
    expect(alert).toHaveTextContent(/choose it in the encoding override/);
  });

  it("shows a MemoFieldError without the encoding hint", async () => {
    mockFetch({
      "POST /api/resurrect": { status: 422, body: { detail: "MemoFieldError: memo fields not supported yet" } },
    });
    render(<Altar onResurrected={() => {}} />);
    await pick(dbf());
    await userEvent.click(screen.getByRole("button", { name: "Resurrect" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("MemoFieldError: memo fields not supported yet");
    expect(alert).not.toHaveTextContent(/encoding override/);
  });

  it("explains a 413", async () => {
    mockFetch({ "POST /api/resurrect": { status: 413, body: { detail: "File exceeds 50 MB limit" } } });
    render(<Altar onResurrected={() => {}} />);
    await pick(dbf());
    await userEvent.click(screen.getByRole("button", { name: "Resurrect" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("larger than the 50 MB upload limit");
  });

  it("explains a network failure", async () => {
    mockFetch({
      "POST /api/resurrect": () => {
        throw new TypeError("Failed to fetch");
      },
    });
    render(<Altar onResurrected={() => {}} />);
    await pick(dbf());
    await userEvent.click(screen.getByRole("button", { name: "Resurrect" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not reach the Lazarus DB API");
  });

  it("rejects a non-.dbf file before uploading", async () => {
    const { calls } = mockFetch({});
    render(<Altar onResurrected={() => {}} />);
    fireEvent.drop(screen.getByTestId("drop-zone"), { dataTransfer: { files: [dbf("notes.txt")] } });
    expect(await screen.findByRole("alert")).toHaveTextContent("notes.txt is not a .dbf file.");
    expect(screen.queryByRole("button", { name: "Resurrect" })).not.toBeInTheDocument(); // no file: no controls
    expect(posts(calls)).toEqual([]);
  });

  it("disables a second submit while uploading", async () => {
    let release: () => void = () => {};
    const { calls } = mockFetch({
      "POST /api/resurrect": () =>
        new Promise<Reply>((resolve) => {
          release = () => resolve({ status: 200, body: { resurrection_id: "x" } });
        }),
    });
    render(<Altar onResurrected={() => {}} />);
    await pick(dbf());
    await userEvent.click(screen.getByRole("button", { name: "Resurrect" }));
    const busy = await screen.findByRole("button", { name: "Resurrecting…" });
    expect(busy).toBeDisabled();
    expect(screen.getByText("Parsing, loading and verifying parish.dbf…")).toBeInTheDocument();
    fireEvent.click(busy);
    expect(posts(calls)).toHaveLength(1);
    release();
    await waitFor(() => expect(screen.getByRole("button", { name: "Resurrect" })).toBeInTheDocument());
  });
});
