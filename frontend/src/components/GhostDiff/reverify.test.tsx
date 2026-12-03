import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { GhostDiffPage } from "./GhostDiffPage";
import { serveGhost } from "./ghostFixtures";

const ID = "res-1";

describe("Re-verify against source", () => {
  it("keeps the certificate whole when the table still matches", async () => {
    serveGhost(undefined, {
      [`POST /api/resurrections/${ID}/reverify`]: {
        status: 200,
        body: { resurrection_id: ID, table: "parish", ok: true, source_rows: 2, table_rows: 2, compared_cells: 6,
                mismatch_count: 0, mismatches: [], checked_at: "2026-12-03T10:00:00Z" },
      },
    });
    render(<GhostDiffPage id={ID} />);
    await userEvent.click(await screen.findByRole("button", { name: "Re-verify against source" }));
    expect(await screen.findByTestId("reverify-ok")).toHaveTextContent("2 rows and 6 values match the stored source file");
    expect(screen.getByTestId("ghost-certificate")).toHaveAttribute("data-state", "verified");
    expect(screen.queryByTestId("certificate-crack")).not.toBeInTheDocument();
  });

  it("cracks the certificate red and names the row and column on a mismatch", async () => {
    serveGhost(undefined, {
      [`POST /api/resurrections/${ID}/reverify`]: {
        status: 200,
        body: {
          resurrection_id: ID, table: "parish_tampered", ok: false, source_rows: 2, table_rows: 2, compared_cells: 6,
          mismatch_count: 1, checked_at: "2026-12-03T10:00:00Z",
          mismatches: [{ _lazarus_row: 1, column: "name", expected: "Autauga", actual: "Autauga (tampered)" }],
        },
      },
    });
    render(<GhostDiffPage id={ID} />);
    await userEvent.click(await screen.findByRole("button", { name: "Re-verify against source" }));
    const failed = await screen.findByTestId("reverify-failed");
    expect(failed).toHaveTextContent("VERIFICATION FAILED · 1 value no longer match the source");
    expect(within(failed).getByTestId("mismatch")).toHaveTextContent(
      "row 1, column name: expected Autauga, found Autauga (tampered)"
    );
    const cert = screen.getByTestId("ghost-certificate");
    expect(cert).toHaveAttribute("data-state", "cracked");
    expect(cert.className).toContain("border-blood");
    expect(screen.getByTestId("certificate-crack")).toBeInTheDocument();
  });

  it("shows Postgres's refusal when trying to rewrite history", async () => {
    serveGhost(undefined, {
      "POST /api/demo/rewrite-history": {
        status: 200,
        body: {
          attempted: "UPDATE lazarus_audit.resurrection_certificates SET loaded_record_count = loaded_record_count WHERE seq = 42",
          role: "lazarus_ingestor", table: "lazarus_audit.resurrection_certificates", seq: 42, refused: true,
          sqlstate: "42501", message: "permission denied for table resurrection_certificates",
          note: "The append-only, hash-chained audit log refuses updates; this attempt was logged to security_events.",
        },
      },
    });
    render(<GhostDiffPage id={ID} />);
    await userEvent.click(await screen.findByRole("button", { name: "Try to rewrite history" }));
    const box = await screen.findByTestId("rewrite-result");
    expect(box).toHaveTextContent("Refused by Postgres · SQLSTATE 42501");
    expect(box).toHaveTextContent("permission denied for table resurrection_certificates");
    expect(box).toHaveTextContent("Attempted as lazarus_ingestor.");
  });
});
