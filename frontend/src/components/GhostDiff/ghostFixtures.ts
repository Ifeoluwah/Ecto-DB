import type { GhostPage, NaiveSimulation, Proof, RealTools } from "../../api";
import { makeDetail } from "../../test/dbfFixture";
import { mockFetch, type Reply } from "../../test/fetchMock";
export const ID = "res-1";

export const PROOF: Proof = {
  resurrection_id: ID,
  table: "parish",
  source_sha256: "ab".repeat(32),
  header_record_count: 2,
  table_record_count: 2,
  source_checksum: "cd".repeat(32),
  table_checksum: "cd".repeat(32),
  checks: { record_count_ok: true, checksum_ok: true, round_trip_ok: true },
  check_results: [
    { id: "record_count", name: "record count", passed: true, evidence: "header 2 = table 2", failure: null },
    { id: "checksum", name: "checksum", passed: true, evidence: "SHA-256 cdcdcdcd…cdcd on both sides", failure: null },
    { id: "round_trip", name: "round trip", passed: true, evidence: "export → re-parse: 4 values equal", failure: null },
  ],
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
    { id: "deleted", title: "Deleted records dropped", explains: "Records flagged deleted in the source are silently discarded.", count: 1, unit: "records",
      examples: [{ row: 2, column: null, lazarus: "kept, flagged deleted", naive: "dropped" }] },
  ],
  altered_cells: 3,
  dropped_values: 0,
  naive_altered_total: 3,
  lazarus_altered: 0,
  headline: "Naive import: 3 values silently altered. Lazarus: 0.",
  affected_rows: [1, 2],
  affected_row_count: 2,
};

export const GHOST: GhostPage = {
  resurrection_id: ID,
  encoding: "utf-8",
  encoding_source: "Detected",
  total_records: 2,
  start_row: 1,
  records: [
    {
      row: 1, deleted: false, deletion_flag: " ", in_table: true, naive_dropped: false,
      fields: [
        { field: "NAME", column: "name", type: "C", pg_type: "TEXT", raw_hex: "4D 61", raw_text: "Mayagüez   ",
          typed: "Mayagüez", typed_is_null: false, chips: ["padding removed", "detected UTF-8"], pii_withheld: false,
          naive: { rules: ["encoding"], value: "MayagÃ¼ez" } },
        { field: "AMOUNT", column: "amount", type: "N", pg_type: "NUMERIC", raw_hex: "20 20", raw_text: "   12.50",
          typed: "12.50", typed_is_null: false, chips: ["Decimal", "padding removed"], pii_withheld: false, naive: null },
      ],
    },
    {
      row: 2, deleted: true, deletion_flag: "*", in_table: true, naive_dropped: true,
      fields: [
        { field: "NAME", column: "name", type: "C", pg_type: "TEXT", raw_hex: "42", raw_text: "Baldwin    ",
          typed: "Baldwin", typed_is_null: false, chips: ["padding removed"], pii_withheld: false, naive: null },
        { field: "AMOUNT", column: "amount", type: "N", pg_type: "NUMERIC", raw_hex: "20", raw_text: "        ",
          typed: null, typed_is_null: true, chips: ["blank → NULL"], pii_withheld: false, naive: null },
      ],
    },
  ],
};

const SETTINGS = (call: string) => ({ call, options: "defaults", files: [".dbf"], cpg_present: false });
const classes = (counts: Partial<Record<"encoding" | "leading_zeros" | "float" | "deleted" | "other", number>>) =>
  (["encoding", "leading_zeros", "float", "deleted", "other"] as const).map((id) => ({
    id,
    title: id,
    count: counts[id] ?? 0,
    unit: id === "deleted" ? ("records" as const) : ("values" as const),
    examples: [],
  }));

export const REAL_TOOLS: RealTools = {
  resurrection_id: ID,
  source_sha256: "ab".repeat(32),
  label: "Real tools, default settings",
  lazarus_encoding: "utf-8",
  records: 2,
  fields: 2,
  method: "compared cell by cell",
  tools: [
    {
      tool: "gdal", name: "GDAL (pyogrio)", version: "GDAL 3.12.4 · pyogrio 0.13.0",
      settings: SETTINGS("pyogrio.read_dataframe(path)"), settings_label: "settings: defaults, .dbf only",
      run_at: "2026-12-03T10:00:00Z", cached: true, timed_out: false, status: "ok", error: null,
      total_altered: 3, rows_returned: 1, records: 2, classes: classes({ encoding: 1, deleted: 1 }),
      first_example: { class: "encoding", row: 1, column: "name", lazarus: "O’Brien", tool: "O\u0092Brien" },
    },
    {
      tool: "dbfread_pandas", name: "pandas + dbfread", version: "dbfread 2.0.7 · pandas 3.1.2",
      settings: SETTINGS("pandas.DataFrame(iter(dbfread.DBF(path)))"), settings_label: "settings: defaults, .dbf only",
      run_at: "2026-12-03T10:00:00Z", cached: true, timed_out: false, status: "error",
      error: "UnicodeDecodeError: 'ascii' codec can't decode byte 0xc3", total_altered: null, classes: [], first_example: null,
    },
    {
      tool: "csv_round_trip", name: "pandas CSV round trip", version: "GDAL 3.12.4 · pandas 3.1.2",
      settings: SETTINGS("df.to_csv(csv); pandas.read_csv(csv)"), settings_label: "settings: defaults, .dbf only",
      run_at: "2026-12-03T10:00:00Z", cached: false, timed_out: false, status: "ok", error: null,
      total_altered: 0, rows_returned: 2, records: 2, classes: classes({}), first_example: null,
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
    [`GET /api/resurrections/${ID}/real-tools`]: { status: 200, body: REAL_TOOLS },
    ...extra,
  });
}

