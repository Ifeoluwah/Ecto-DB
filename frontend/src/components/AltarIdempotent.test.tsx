import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { mockFetch } from "../test/fetchMock";
import { Altar } from "./Altar";
import { tinyDbf } from "../test/dbfFixture";

const VERIFIED = { record_count_ok: true, checksum_ok: true, round_trip_ok: true, round_trip_verified: true };

describe("Altar: idempotent uploads", () => {
  it("shows the already-resurrected notice, opens the X-Ray or resurrects again with force", async () => {
    const onResurrected = vi.fn();
    const { calls } = mockFetch({
      "POST /api/resurrect": {
        status: 200,
        body: { resurrection_id: "old-id", already_resurrected: true, created_at: "2026-12-01T10:00:00Z", verification: VERIFIED },
      },
      "POST /api/resurrect?force=true": {
        status: 200,
        body: { resurrection_id: "new-id", already_resurrected: false, verification: VERIFIED },
      },
    });
    render(<Altar onResurrected={onResurrected} />);
    await userEvent.upload(screen.getByLabelText("DBF file"), new File([tinyDbf()], "parish.dbf"));
    await userEvent.click(screen.getByRole("button", { name: "Resurrect" }));
    const notice = await screen.findByTestId("already-resurrected");
    expect(notice).toHaveTextContent("Already resurrected on 1 Dec 2026 · certificate ✓");
    expect(onResurrected).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Open X-Ray" }));
    expect(onResurrected).toHaveBeenLastCalledWith("old-id");

    await userEvent.click(screen.getByRole("button", { name: "Resurrect again" }));
    await waitFor(() => expect(onResurrected).toHaveBeenLastCalledWith("new-id"));
    // Only uploads: the Altar also loads the Graveyard on mount for the sample chip's file facts.
    expect(calls.filter((c) => c.key.startsWith("POST ")).map((c) => c.key)).toEqual(["POST /api/resurrect", "POST /api/resurrect?force=true"]);
  });
});
