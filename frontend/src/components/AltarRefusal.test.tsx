import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { mockFetch } from "../test/fetchMock";
import { Altar } from "./Altar";
import { GraveyardPage } from "./Graveyard/GraveyardPage";
import { tinyDbf } from "../test/dbfFixture";

const REASONS = [
  "Field AMOUNT is type 'Y' (Visual FoxPro currency), not supported yet",
  "Field NOTES is type 'M' (memo): its text lives in a separate .dbt (dBASE) or .fpt (FoxPro) file. Upload the dBASE III .dbt with the same name alongside the .dbf to load it (FoxPro .fpt is not supported); without it Lazarus refuses the file rather than lose that text silently",
];

describe("Lazarus refused this file", () => {
  it("shows a refusal card on the Altar listing each reason", async () => {
    mockFetch({
      "POST /api/resurrect": {
        status: 422,
        body: { detail: `MemoFieldError: ${REASONS.join("; ")}`, refused: true, reasons: REASONS },
      },
    });
    render(<Altar onResurrected={() => {}} />);
    await userEvent.upload(screen.getByLabelText("DBF file"), new File([tinyDbf()], "ledger.dbf"));
    await userEvent.click(screen.getByRole("button", { name: "Resurrect" }));
    const card = await screen.findByTestId("refusal-card");
    expect(card).toHaveAttribute("role", "alert");
    expect(card).toHaveTextContent("Lazarus refused this file: ledger.dbf");
    expect(within(card).getAllByTestId("refusal-reason").map((r) => r.textContent)).toEqual(REASONS);
    expect(card).toHaveTextContent("Nothing was loaded.");
    expect(screen.queryByText("Resurrection failed")).not.toBeInTheDocument();
  });

  it("shows the same card for a refused graveyard archive", async () => {
    mockFetch({
      "GET /api/graveyard": {
        status: 200,
        body: {
          label: "Real tools, default settings", directory: "sample-data/graveyard", parsed_count: 0,
          tool_totals: [], worst_tool: null, real_altered_total: 0, verified_count: 0, headline: "The graveyard is empty.",
          archives: [{ filename: "vfp.dbf", demo_name: "graveyard:vfp.dbf", bytes: 99, error: "UnsupportedFieldTypeError: x",
                       refusal_reasons: [REASONS[0]] }],
        },
      },
    });
    render(<GraveyardPage />);
    const tomb = await screen.findByTestId("tomb");
    expect(tomb).toHaveAttribute("data-state", "refused");
    expect(within(tomb).getByTestId("refusal-card")).toHaveTextContent("Lazarus refused this file: vfp.dbf");
    expect(within(tomb).getByTestId("refusal-reason")).toHaveTextContent("type 'Y' (Visual FoxPro currency)");
  });
});
