import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { GhostPage, NaiveSimulation, Proof } from "../../api";
import { makeDetail } from "../../test/dbfFixture";
import { mockFetch, type Reply } from "../../test/fetchMock";
import { GhostDiffPage } from "./GhostDiffPage";
import { showPadding } from "./RecordSlider";

const ID = "res-1";

export const PROOF: Proof = {
  resurrection_id: ID,
  table: "parish",
  source_sha256: "ab".repeat(32),
  header_record_count: 2,
  table_record_count: 2,
  source_checksum: "cd".repeat(32),
  table_checksum: "cd".repeat(32),
  checks: { record_count_ok: true, checksum_ok: true, round_trip_ok: true },
  metrics: ["non_null", "null", "distinct", "sum", "sha256"],
  columns: [
    {
      column: "name", field: "NAME", type: "C", fallback: false,
      source: { non_null: 2, null: 0, distinct: 2, sum: null, sha256: "aa" },
      table: { non_null: 2, null: 0, distinct: 2, sum: null, sha256: "aa" },
      match: { non_null: true, null: true, distinct: true, sum: null, sha256: true },
      all_match: true,
    },
    {
      column: "amount", field: "AMOUNT", type: "N", fallback: false,
      source: { non_null: 1, null: 1, distinct: 1, sum: "12.50", sha256: "bb" },
      table: { non_null: 1, null: 1, distinct: 1, sum: "12.50", sha256: "bb" },
      match: { non_null: true, null: true, distinct: true, sum: true, sha256: true },
      all_match: true,
    },
  ],
  all_match: true,
  checked: "re-checked now",
  certificate: {
    certificate_id: "cert-1", seq: 42, header_record_count: 2, loaded_record_count: 2, records_lost: 0,
    normalised_table_checksum: "cd".repeat(32), round_trip_verified: true, property_test_example_count: 1600,
  },
  audit_chain: { chain_intact: true, first_broken_seq: null, note: "Hash-based verification" },
};

export const NAIVE: NaiveSimulation = {
  resurrection_id: ID,
  label: "Naive import simulation",
  undeclared_encoding: true,
  lazarus_encoding: "utf-8",
  rules: [
    { id: "encoding", title: "Undeclared encoding read as cp1252", explains: "", count: 1, unit: "values",
      examples: [{ row: 1, column: "name", lazarus: "Mayagüez", naive: "MayagÃ¼ez" }] },
    { id: "leading_zeros", title: "Digit-only text converted to integers", explains: "", count: 2, unit: "values",
      examples: [{ row: 1, column: "code", lazarus: "01001", naive: "1001" }] },
    { id: "float", title: "Numbers converted to float64", explains: "", count: 0, unit: "values", examples: [] },
    { id: "deleted", title: "Deleted records dropped", explains: "", count: 0, unit: "records", examples: [] },
  ],
  altered_cells: 3,
  dropped_values: 0,
  naive_altered_total: 3,
  lazarus_altered: 0,
  headline: "A naive import would have silently altered 3 values in this archive. Lazarus altered 0.",
};

export const GHOST: GhostPage = {
  resurrection_id: ID,
  encoding: "utf-8",
  encoding_source: "Detected",
  total_records: 2,
  start_row: 1,
  records: [
    {
      row: 1, deleted: false, deletion_flag: " ", in_table: true,
      fields: [
        { field: "NAME", column: "name", type: "C", pg_type: "TEXT", raw_hex: "4D 61", raw_text: "Mayagüez   ",
          typed: "Mayagüez", typed_is_null: false, chips: ["padding removed", "detected UTF-8"], pii_withheld: false },
        { field: "AMOUNT", column: "amount", type: "N", pg_type: "NUMERIC", raw_hex: "20 20", raw_text: "   12.50",
          typed: "12.50", typed_is_null: false, chips: ["Decimal", "padding removed"], pii_withheld: false },
      ],
    },
    {
      row: 2, deleted: true, deletion_flag: "*", in_table: true,
      fields: [
        { field: "NAME", column: "name", type: "C", pg_type: "TEXT", raw_hex: "42", raw_text: "Baldwin    ",
          typed: "Baldwin", typed_is_null: false, chips: ["padding removed"], pii_withheld: false },
        { field: "AMOUNT", column: "amount", type: "N", pg_type: "NUMERIC", raw_hex: "20", raw_text: "        ",
          typed: null, typed_is_null: true, chips: ["blank → NULL"], pii_withheld: false },
      ],
    },
  ],
};

export function serveGhost(proof: Proof = PROOF, extra: Record<string, Reply> = {}) {
  const detail = makeDetail();
  return mockFetch({
    "GET /api/resurrections": { status: 200, body: [{ ...detail, id: ID }] },
    [`GET /api/resurrections/${ID}`]: { status: 200, body: detail },
    [`GET /api/resurrections/${ID}/proof`]: { status: 200, body: proof },
    [`GET /api/resurrections/${ID}/naive`]: { status: 200, body: NAIVE },
    [`GET /api/resurrections/${ID}/ghost?row=1&limit=20`]: { status: 200, body: GHOST },
    ...extra,
  });
}

describe("Ghost Diff page", () => {
  it("shows the naive-import headline and the naive vs Lazarus side by side", async () => {
    serveGhost();
    render(<GhostDiffPage />);
    expect(await screen.findByTestId("naive-headline")).toHaveTextContent(
      "A naive import would have silently altered 3 values in this archive. Lazarus altered 0."
    );
    expect(screen.getByText("Naive import simulation")).toBeInTheDocument();
    expect(screen.getByTestId("naive-value")).toHaveTextContent("MayagÃ¼ez");
    expect(screen.getByTestId("lazarus-value")).toHaveTextContent("Mayagüez");
    expect(within(screen.getByTestId("rule-leading_zeros")).getByText("2")).toBeInTheDocument();
  });

  it("slides between raw bytes and typed values, with change chips", async () => {
    serveGhost();
    render(<GhostDiffPage />);
    const record = await screen.findByTestId("record-1");
    const raw = within(record).getAllByTestId("raw-value");
    expect(raw[0]).toHaveTextContent("Mayagüez···"); // padding made visible
    expect(within(record).getAllByTestId("typed-value")[0]).toHaveTextContent(/^Mayagüez$/);
    const layer = within(record).getByTestId("raw-layer");
    expect(layer.style.clipPath).toBe("inset(0 50% 0 0)");
    fireEvent.change(within(record).getByRole("slider", { name: "Before/after slider for row 1" }), { target: { value: "80" } });
    expect(layer.style.clipPath).toBe("inset(0 20% 0 0)");
    expect(layer.className).toContain("crt");
    expect(within(record).getByTestId("chips-NAME")).toHaveTextContent("padding removed");
    expect(within(record).getByTestId("chips-NAME")).toHaveTextContent("detected UTF-8");

    // Pick the deleted record 2
    await userEvent.click(screen.getByRole("button", { name: "2*" }));
    const second = screen.getByTestId("record-2");
    expect(within(second).getAllByTestId("typed-value")[1]).toHaveTextContent("NULL");
    expect(within(second).getByTestId("chips-AMOUNT")).toHaveTextContent("blank → NULL");
  });

  it("searches by row number", async () => {
    const page2: GhostPage = { ...GHOST, start_row: 2, records: [GHOST.records[1]] };
    const { calls } = serveGhost(PROOF, { [`GET /api/resurrections/${ID}/ghost?row=2&limit=20`]: { status: 200, body: page2 } });
    render(<GhostDiffPage />);
    await screen.findByTestId("record-1");
    await userEvent.type(screen.getByLabelText("Row number"), "2");
    await userEvent.click(screen.getByRole("button", { name: "Show" }));
    expect(await screen.findByTestId("record-2")).toBeInTheDocument();
    expect(calls.map((c) => c.key)).toContain(`GET /api/resurrections/${ID}/ghost?row=2&limit=20`);
  });

  it("shows the certificate with checks, proof grid, chain and manifest download", async () => {
    serveGhost();
    render(<GhostDiffPage />);
    const cert = await screen.findByTestId("ghost-certificate");
    expect(cert).toHaveAttribute("data-state", "verified");
    expect(within(cert).getAllByText("✓ passed")).toHaveLength(3);
    expect(within(cert).getByTestId("ghost-dormant")).toHaveTextContent(/^Last touched 2 Aug 2019 · dormant \d+ years?$/);
    expect(within(cert).getByTestId("ghost-chain")).toHaveTextContent("Audit chain intact ✓ · certificate #42");
    expect(within(cert).getByText("1,600")).toBeInTheDocument();
    const grid = within(cert).getByTestId("proof-grid");
    expect(within(grid).getByTestId("proof-name")).toHaveAttribute("data-match", "true");
    expect(within(grid).getAllByLabelText("matches")).toHaveLength(9); // 4 + 5 metrics
    expect(within(grid).getAllByLabelText("not applicable")).toHaveLength(1); // no sum for text
    expect(within(cert).getByRole("link", { name: "Download verification manifest" })).toHaveAttribute(
      "href", `/api/resurrections/${ID}/manifest`
    );
  });

  it("marks mismatched metrics in the proof grid", async () => {
    const broken: Proof = {
      ...PROOF,
      all_match: false,
      checks: { ...PROOF.checks, checksum_ok: false },
      columns: [PROOF.columns[0], { ...PROOF.columns[1], all_match: false, match: { ...PROOF.columns[1].match, sum: false, sha256: false } }],
    };
    serveGhost(broken);
    render(<GhostDiffPage />);
    const cert = await screen.findByTestId("ghost-certificate");
    expect(cert).toHaveAttribute("data-state", "mismatch");
    expect(within(cert).getByTestId("proof-amount")).toHaveAttribute("data-match", "false");
    expect(within(cert).getAllByLabelText("does not match")).toHaveLength(2);
    expect(within(cert).getByText("✕ failed")).toBeInTheDocument();
  });

  it("explains a missing source file", async () => {
    serveGhost(PROOF, {
      [`GET /api/resurrections/${ID}/proof`]: { status: 409, body: { detail: "The source file of resurrection res-1 is not stored" } },
    });
    render(<GhostDiffPage />);
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("is not stored"));
  });

  it("makes padding visible", () => {
    expect(showPadding("ab  \x00")).toBe("ab··␀");
  });
});
