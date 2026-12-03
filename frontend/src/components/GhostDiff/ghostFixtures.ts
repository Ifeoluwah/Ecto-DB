import type { GhostPage, Proof, RealTools } from "../../api";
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

export const GHOST: GhostPage = {
  resurrection_id: ID,
  encoding: "utf-8",
  encoding_source: "Detected",
  total_records: 2,
  start_row: 1,
  records: [
    {
      row: 1, deleted: false, deletion_flag: " ", in_table: true, real_missing: [],
      fields: [
        { field: "NAME", column: "name", type: "C", pg_type: "TEXT", raw_hex: "4D 61", raw_text: "Mayagüez   ",
          typed: "Mayagüez", typed_is_null: false, chips: ["padding removed", "detected UTF-8"], pii_withheld: false,
          real: [{ tool: "csv_round_trip", name: "pandas CSV round trip", class: "encoding", value: "MayagÃ¼ez" }] },
        { field: "AMOUNT", column: "amount", type: "N", pg_type: "NUMERIC", raw_hex: "20 20", raw_text: "   12.50",
          typed: "12.50", typed_is_null: false, chips: ["Decimal", "padding removed"], pii_withheld: false, real: [] },
      ],
    },
    {
      row: 2, deleted: true, deletion_flag: "*", in_table: true, real_missing: ["GDAL (pyogrio)", "pandas CSV round trip"],
      fields: [
        { field: "NAME", column: "name", type: "C", pg_type: "TEXT", raw_hex: "42", raw_text: "Baldwin    ",
          typed: "Baldwin", typed_is_null: false, chips: ["padding removed"], pii_withheld: false, real: [] },
        { field: "AMOUNT", column: "amount", type: "N", pg_type: "NUMERIC", raw_hex: "20", raw_text: "        ",
          typed: null, typed_is_null: true, chips: ["blank → NULL"], pii_withheld: false, real: [] },
      ],
    },
  ],
};

const SETTINGS = (call: string, cpg = false) => ({ call, options: "defaults", files: [".dbf"], cpg_present: cpg });
type Counts = Partial<Record<"encoding" | "leading_zeros" | "float" | "deleted" | "number_format" | "other", number>>;
const classes = (counts: Counts) =>
  (["encoding", "leading_zeros", "float", "deleted", "number_format", "other"] as const).map((id) => ({
    id,
    title: id,
    count: counts[id] ?? 0,
    unit: id === "deleted" ? ("records" as const) : ("values" as const),
    examples: [],
  }));

/**
 * Two records. Row 1: the CSV round trip garbles NAME (GDAL does not). Row 2 is
 * flagged deleted and every tool that ran left it out (2 fields each).
 * GDAL: 2 altered. CSV round trip: 1 + 2 = 3. dbfread: error. These totals match
 * GHOST cell by cell (see "filter counts match real-tool results").
 */
const ENC_EXAMPLE = { class: "encoding" as const, row: 1, column: "name", lazarus: "Mayagüez", tool: "MayagÃ¼ez" };
const DROP_EXAMPLE = { class: "deleted" as const, row: 2, column: null, lazarus: "kept, flagged deleted", tool: "dropped" };

export const REAL_TOOLS: RealTools = {
  resurrection_id: ID,
  source_sha256: "ab".repeat(32),
  label: "Real tools, default settings",
  lazarus_encoding: "utf-8",
  records: 2,
  fields: 2,
  method: "compared cell by cell",
  lazarus_altered: 0,
  headline: "Standard tools silently altered up to 3 values. Lazarus altered 0.",
  headline_parts: ["Standard tools silently altered up to 3 values.", "Lazarus altered 0."],
  subline: "Given the .dbf alone, as files often travel without their .cpg sidecar.",
  worst_tool: "csv_round_trip",
  proof: { tool: "csv_round_trip", name: "pandas CSV round trip", example: ENC_EXAMPLE },
  affected_rows: [1, 2],
  affected_row_count: 2,
  tools: [
    {
      tool: "gdal", name: "GDAL (pyogrio)", short: "GDAL", version: "GDAL 3.12.4 · pyogrio 0.13.0",
      settings: SETTINGS("pyogrio.read_dataframe(path)"), settings_label: "settings: defaults, .dbf only",
      run_at: "2026-12-03T10:00:00Z", cached: true, timed_out: false, status: "ok", error: null,
      error_type: null, encoding_used: "ISO-8859-1",
      total_altered: 2, rows_returned: 1, records: 2, classes: classes({ deleted: 1 }),
      first_example: DROP_EXAMPLE, affected_rows: [2], affected_row_count: 1,
    },
    {
      tool: "dbfread_pandas", name: "pandas + dbfread", short: "pandas with dbfread", version: "dbfread 2.0.7 · pandas 3.1.2",
      settings: SETTINGS("pandas.DataFrame(iter(dbfread.DBF(path)))"), settings_label: "settings: defaults, .dbf only",
      run_at: "2026-12-03T10:00:00Z", cached: true, timed_out: false, status: "error",
      error: "UnicodeDecodeError: 'ascii' codec can't decode byte 0xc3", error_type: "UnicodeDecodeError",
      encoding_used: "ascii", total_altered: null, classes: [],
      first_example: null, affected_rows: [], affected_row_count: 0,
    },
    {
      tool: "csv_round_trip", name: "pandas CSV round trip", short: "a pandas CSV round trip", version: "GDAL 3.12.4 · pandas 3.1.2",
      settings: SETTINGS("df.to_csv(csv); pandas.read_csv(csv)"), settings_label: "settings: defaults, .dbf only",
      run_at: "2026-12-03T10:00:00Z", cached: false, timed_out: false, status: "ok", error: null,
      error_type: null, encoding_used: "ISO-8859-1, then CSV as UTF-8",
      total_altered: 3, rows_returned: 1, records: 2, classes: classes({ encoding: 1, deleted: 1 }),
      first_example: ENC_EXAMPLE, affected_rows: [1, 2], affected_row_count: 2,
    },
  ],
};

/** A file no tool altered: every number comes from here, not the component. */
export const REAL_TOOLS_CLEAN: RealTools = {
  ...REAL_TOOLS,
  lazarus_altered: 0,
  headline: "Standard tools read this file correctly. Lazarus agrees: 0 altered.",
  headline_parts: ["Standard tools read this file correctly.", "Lazarus agrees: 0 altered."],
  subline: "Given the .dbf with its .cpg sidecar.",
  worst_tool: "gdal",
  proof: null,
  affected_rows: [],
  affected_row_count: 0,
  tools: REAL_TOOLS.tools
    .filter((t) => t.status === "ok")
    .map((t) => ({ ...t, settings: SETTINGS(t.settings.call, true), total_altered: 0, classes: classes({}), first_example: null, affected_rows: [], affected_row_count: 0 })),
};

export function serveGhost(proof: Proof = PROOF, extra: Record<string, Reply> = {}) {
  const detail = makeDetail();
  return mockFetch({
    "GET /api/resurrections": { status: 200, body: [{ ...detail, id: ID }] },
    [`GET /api/resurrections/${ID}`]: { status: 200, body: detail },
    [`GET /api/resurrections/${ID}/proof`]: { status: 200, body: proof },
    [`GET /api/resurrections/${ID}/ghost?row=1&limit=20`]: { status: 200, body: GHOST },
    [`GET /api/resurrections/${ID}/real-tools`]: { status: 200, body: REAL_TOOLS },
    ...extra,
  });
}
