import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { mockFetch } from "../test/fetchMock";
import { Altar } from "./Altar";
import { GhostDiffPage } from "./GhostDiff/GhostDiffPage";
import { ID, PROOF, serveGhost } from "./GhostDiff/ghostFixtures";

const ON = { status: 200, body: { cpg: true, zip: true, url: true, memo_dbt: true } };
const OFF = { status: 200, body: { cpg: true, zip: true, url: false, memo_dbt: true } };
const URL = "https://www2.census.gov/geo/tl_2019_us_county.dbf";

describe("Altar: or paste a link (spec 11 Task F)", () => {
  it("sends the link to the server and opens the resurrection", async () => {
    const onResurrected = vi.fn();
    const { calls } = mockFetch({
      "GET /api/ingest/features": ON,
      "POST /api/resurrect-url": { status: 200, body: { kind: "file", resurrection_id: "new-id", table_name: "county" } },
    });
    render(<Altar onResurrected={onResurrected} />);
    const field = await screen.findByLabelText("or paste a link");
    await userEvent.type(field, URL);
    await userEvent.click(screen.getByRole("button", { name: "Fetch" }));
    await waitFor(() => expect(onResurrected).toHaveBeenCalledWith("new-id"));
    const post = calls.find((c) => c.key === "POST /api/resurrect-url");
    expect(JSON.parse(String(post?.init?.body))).toEqual({ url: URL });
  });

  it("shows the server's refusal", async () => {
    mockFetch({
      "GET /api/ingest/features": ON,
      "POST /api/resurrect-url": { status: 422, body: { detail: "the host 'evil.example' is not on this server's allowlist" } },
    });
    render(<Altar onResurrected={vi.fn()} />);
    await userEvent.type(await screen.findByLabelText("or paste a link"), "https://evil.example/x.dbf{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent("not on this server's allowlist");
  });

  it("is hidden when INGEST_URL is off", async () => {
    mockFetch({ "GET /api/ingest/features": OFF });
    render(<Altar onResurrected={vi.fn()} />);
    await waitFor(() => expect((screen.getByLabelText("DBF file") as HTMLInputElement).accept).toContain(".zip"));
    expect(screen.queryByTestId("paste-link")).not.toBeInTheDocument();
  });
});

describe("Certificate shows where a pasted link came from", () => {
  it("lists the final URL and the resolved address", async () => {
    serveGhost({ ...PROOF, provenance: { kind: "url", url: URL, final_url: URL, resolved_ip: "93.184.216.34", redirects: [] } });
    render(<GhostDiffPage id={ID} />);
    const line = await screen.findByTestId("provenance-url");
    expect(line).toHaveTextContent(`Retrieved from${URL}93.184.216.34`);
  });
});
