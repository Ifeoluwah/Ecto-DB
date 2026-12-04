// Typed helpers for the Lazarus DB backend. All paths are relative so the
// Vite dev server (and later the prod proxy) forwards them to FastAPI.

export type Health = {
  status: string;
  pools_reachable: boolean;
  readonly_cannot_write: boolean;
  audit_triggers_present: boolean;
  chain_intact: boolean;
  postgraphile_reachable: boolean;
};

export type Span = {
  offset: number;
  length: number;
  name: string;
  value_repr: string;
};

export type Field = {
  name: string;
  column_name: string;
  type: string;
  length: number;
  decimal_count: number;
  fallback: boolean;
};

export type EncodingSource =
  | "Header-Extracted"
  | "Detected"
  | "Assumed"
  | "User-Specified"
  | "Sidecar-declared (.cpg)";

/** A sidecar file kept with its source (spec 11): a .cpg code page or a .dbt memo file. */
export type Sidecar = {
  kind: "cpg" | "dbt";
  filename: string;
  sha256: string;
  size: number;
  /** False when a user override outranked the .cpg; it is still kept and listed. */
  used: boolean;
  declares?: string;
};

/** Where a resurrection's bytes came from when not a direct upload (spec 11 Tasks E and F). */
export type Provenance = { kind: "url" | "zip"; [key: string]: unknown };

/** Which spec 11 inputs this server accepts (flags read at startup). */
export type IngestFeatures = { cpg: boolean; zip: boolean; url: boolean; memo_dbt: boolean };

export type ResurrectionSummary = {
  id: string;
  source_filename: string;
  source_sha256: string;
  target_table: string;
  encoding: string;
  encoding_source: EncodingSource;
  created_at: string;
  is_test_run?: boolean; // made by the backend test suite (hidden behind "Show test runs")
};

/** Present for Detected / Assumed encodings; counted from the resurrected table. */
export type EncodingEvidence = {
  non_ascii_bytes: number;
  example: string | null;
};

/** Latest Resurrection Certificate for the resurrection's table (read-only). */
export type Certificate = {
  certificate_id: string;
  header_record_count: number | null;
  loaded_record_count: number | null;
  normalised_table_checksum: string | null;
  round_trip_verified: boolean | null;
  property_test_example_count: number | null;
};

export type ResurrectionDetail = ResurrectionSummary & {
  byte_map: Span[];
  field_list: Field[];
  raw_header_bytes: string; // base64
  encoding_evidence?: EncodingEvidence | null;
  certificate?: Certificate | null;
  /** The table's actual Postgres column types; null if the table no longer exists. */
  columns?: { name: string; data_type: string }[] | null;
  /** The project this file belongs to (spec 10); null or absent for a single file. */
  project_id?: string | null;
  sidecars?: Sidecar[];
  provenance?: Provenance | null;
};

/** One verification check with short evidence; on failure, the first difference (PII-redacted). */
export type CheckResult = {
  id: "record_count" | "checksum" | "round_trip";
  name: string;
  passed: boolean;
  evidence: string;
  failure: { row: number | null; column: string | null; expected: unknown; actual: unknown } | null;
};

/** The three checks from a fresh POST /api/resurrect (or a reused verified demo). */
export type Verification = {
  record_count_ok: boolean;
  checksum_ok: boolean;
  round_trip_ok: boolean;
  round_trip_verified: boolean;
  table_checksum?: string;
  checks?: CheckResult[];
};

export type ResurrectResult = {
  resurrection_id: string;
  table_name: string;
  row_count: number;
  encoding: string;
  encoding_source: EncodingSource;
  warnings: string[];
  verification?: Verification;
  reused?: boolean; // demo endpoint: an existing verified resurrection was returned
  already_resurrected?: boolean; // upload: same bytes already have a verified resurrection
  created_at?: string;
};

export type LabelsResponse = {
  labels: Record<string, string>;
  engine: string | null; // answer engine that produced them, e.g. "Groq"
  fallback_reason: string | null; // why earlier engines were skipped, e.g. "Kiro: disabled"
  model: string | null;
  created_at: string | null;
  cached: boolean;
  redaction_count: number;
};

export class ApiError extends Error {
  constructor(
    public status: number,
    public detail: string,
    /** Set when Lazarus refused the file: one reason per unsupported field. */
    public reasons?: string[]
  ) {
    super(detail);
    this.name = "ApiError";
  }
}

/**
 * The GET endpoints currently return byte_map and field_list as JSON-encoded
 * strings (asyncpg returns JSONB as text); POST /api/resurrect returns arrays.
 * Accept both.
 */
export function asArray<T>(value: unknown): T[] {
  if (Array.isArray(value)) return value as T[];
  if (typeof value === "string") {
    const parsed: unknown = JSON.parse(value);
    if (Array.isArray(parsed)) return parsed as T[];
  }
  throw new Error("expected an array or a JSON-encoded array");
}

async function errorFrom(res: Response): Promise<ApiError> {
  let detail = res.statusText || `HTTP ${res.status}`;
  let reasons: string[] | undefined;
  try {
    const body: unknown = await res.json();
    const r = (body as { reasons?: unknown })?.reasons;
    if (Array.isArray(r) && r.every((x) => typeof x === "string")) reasons = r as string[];
    const d = (body as { detail?: unknown })?.detail;
    if (typeof d === "string") detail = d;
    else if (Array.isArray(d))
      detail = d
        .map((x) => (x as { msg?: string })?.msg)
        .filter(Boolean)
        .join("; ");
  } catch {
    // keep statusText
  }
  return new ApiError(res.status, detail, reasons);
}

/** Health is read for both 200 (ok) and 503 (degraded); both carry the checks. */
export async function getHealth(): Promise<Health> {
  const res = await fetch("/api/health");
  if (res.status !== 200 && res.status !== 503) throw await errorFrom(res);
  return (await res.json()) as Health;
}

export async function listResurrections(): Promise<ResurrectionSummary[]> {
  const res = await fetch("/api/resurrections");
  if (!res.ok) throw await errorFrom(res);
  const rows = (await res.json()) as ResurrectionSummary[];
  return rows.map((r) => ({
    id: r.id,
    source_filename: r.source_filename,
    source_sha256: r.source_sha256,
    target_table: r.target_table,
    encoding: r.encoding,
    encoding_source: r.encoding_source,
    created_at: r.created_at,
    is_test_run: r.is_test_run ?? false,
  }));
}

export async function getResurrection(id: string): Promise<ResurrectionDetail> {
  const res = await fetch(`/api/resurrections/${encodeURIComponent(id)}`);
  if (!res.ok) throw await errorFrom(res);
  const raw = (await res.json()) as Record<string, unknown>;
  return {
    ...(raw as unknown as ResurrectionDetail),
    byte_map: asArray<Span>(raw.byte_map),
    field_list: asArray<Field>(raw.field_list),
  };
}

export async function resurrect(
  file: File,
  encoding: string | null,
  force = false,
  cpg: File | null = null,
  dbt: File | null = null
): Promise<ResurrectResult> {
  const form = new FormData();
  form.append("file", file, file.name);
  if (encoding) form.append("encoding", encoding);
  if (cpg) form.append("cpg", cpg, cpg.name);
  if (dbt) form.append("dbt", dbt, dbt.name);
  const res = await fetch(force ? "/api/resurrect?force=true" : "/api/resurrect", { method: "POST", body: form });
  if (!res.ok) throw await errorFrom(res);
  return remember((await res.json()) as ResurrectResult);
}

/** Spec 11 flags: which ingest inputs the UI may offer. All off when the server cannot be asked. */
export async function getIngestFeatures(): Promise<IngestFeatures> {
  const res = await fetch("/api/ingest/features");
  if (!res.ok) throw await errorFrom(res);
  const f = (await res.json()) as Partial<IngestFeatures>;
  return { cpg: f.cpg === true, zip: f.zip === true, url: f.url === true, memo_dbt: f.memo_dbt === true };
}

/** One-click demo: an allowlisted sample file, reused when already verified. */
export async function demoResurrect(name: "census" | "injection" | "countries" | `graveyard:${string}`): Promise<ResurrectResult> {
  const res = await fetch(`/api/demo/resurrect?name=${encodeURIComponent(name)}`, { method: "POST" });
  if (!res.ok) {
    const err = await errorFrom(res);
    if (res.status === 429) {
      const retry = res.headers.get("Retry-After");
      if (retry) err.detail = `${err.detail} (retry in ${retry} s)`;
    }
    throw err;
  }
  return remember((await res.json()) as ResurrectResult);
}

// The exact checks from the response that created (or reused) a resurrection,
// kept for the session so the X-Ray stamp can name a failed check. Without
// them the X-Ray falls back to the stored certificate.
const verificationKey = (id: string) => `lazarus:verification:${id}`;

function remember(result: ResurrectResult): ResurrectResult {
  if (result.verification) {
    try {
      sessionStorage.setItem(verificationKey(result.resurrection_id), JSON.stringify(result.verification));
    } catch {
      // storage unavailable: the certificate is used instead
    }
  }
  return result;
}

export function recalledVerification(id: string): Verification | null {
  try {
    const raw = sessionStorage.getItem(verificationKey(id));
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<Verification>;
    return typeof v.round_trip_verified === "boolean" ? (v as Verification) : null;
  } catch {
    return null;
  }
}

export async function postLabels(id: string): Promise<LabelsResponse> {
  const res = await fetch(`/api/resurrections/${encodeURIComponent(id)}/labels`, {
    method: "POST",
  });
  if (!res.ok) throw await errorFrom(res);
  return (await res.json()) as LabelsResponse;
}

// One labels request per resurrection per page session. React StrictMode runs
// effects twice in development, which would otherwise send two engine calls.
// Failures are forgotten so a later open (e.g. after a key is added) retries.
const labelRequests = new Map<string, Promise<LabelsResponse>>();

export function requestLabelsOnce(id: string): Promise<LabelsResponse> {
  const existing = labelRequests.get(id);
  if (existing) return existing;
  const request = postLabels(id);
  labelRequests.set(id, request);
  request.catch(() => labelRequests.delete(id));
  return request;
}

export function resetLabelRequests(): void {
  labelRequests.clear();
}

// ---------------------------------------------------------------------------
// Séance (spec 03)
// ---------------------------------------------------------------------------

export type SeanceRing = {
  ring: 1 | 2 | 3;
  name: string;
  passed: boolean | null; // null: not reached
  detail: string;
};

export type FlaggedCell = { row_index: number; column: string; reasons: string[] };

export type ColumnStat = {
  column: string;
  type: string;
  count: number;
  nulls: number;
  redacted: number;
  flagged: number;
  min: string | null;
  max: string | null;
  sum: string | null;
  mean: string | null; // Decimal, 28 significant digits
};
export type TableProvenance = {
  table: string;
  resurrection_id: string | null;
  source_filename: string | null;
  source_sha256: string | null;
  certificate: {
    seq: number;
    round_trip_verified: boolean | null;
    records: number | null;
    records_match: boolean;
    same_source: boolean;
    verified: boolean;
    issued_at: string;
  } | null;
};
export type SeanceResult = {
  sql: string | null; // null when a meta-question was answered from schema (no query ran)
  blocked: boolean;
  blocked_ring: 1 | 2 | 3 | null;
  blocked_reason: string | null;
  rings: SeanceRing[];
  columns: string[];
  rows: unknown[][];
  row_count: number;
  truncated: boolean;
  flagged_cells: FlaggedCell[];
  notice: string;
  mode: "ask" | "sql" | "preset";
  engine: string | null;
  model: string | null;
  fallback_reason: string | null;
  attempts?: number;
  retry_reason?: string | null;
  preset?: { id: string; title: string; expect: string; explains: string };
  /** "schema": a meta-question answered from schema metadata in plain text; no query ran. */
  answer_kind?: "rows" | "schema";
  /** Postgres type name per column ("int8", "numeric", "text", "date"…), from Ring 2's prepared statement. */
  column_types?: string[];
  /** Exact (Decimal) stats per numeric column; NULL, redacted and flagged cells left out and counted. */
  column_stats?: ColumnStat[];
  /** Cells shown redacted (PII) in these rows. */
  redacted_cells?: number;
  /** Where the rows came from: each table the query read, its source file and real certificate. */
  provenance?: TableProvenance[];
  executed_at?: string;
  chain_intact?: boolean;
  first_broken_seq?: number | null;
  /** The chart the question asked for (backend seance/intent.py), or null: no chart UI at all. */
  chart_intent?: "any" | "bar" | "histogram" | "line" | "donut" | "map" | null;
  schema_answer?: string | null;
  schema_answer_label?: string | null;
  /** Measured Ring 2 time (read-only transaction), ms; null when no query ran or it failed. */
  execution_ms?: number | null;
  /** This query's query_audit_log seq; null when no query ran. */
  audit_seq?: number | null;
};

export type SeancePreset = {
  id: string;
  title: string;
  explains: string;
  expect: "allowed" | "flagged" | "blocked:1";
  sql: string | null;
  available: boolean;
  unavailable_reason: string | null;
  ring1: { passed: boolean; detail: string | null } | null;
  check_ok: boolean | null;
};

export type AuditEntry = {
  seq: number;
  created_at: string;
  status: "allowed" | "blocked";
  source: string;
  sql_snippet: string;
  duration_ms: number | null;
  row_count: number | null;
};

export type AuditTrail = {
  entries: AuditEntry[];
  chain_intact: boolean;
  first_broken_seq: number | null;
  note: string;
};

async function postJson<T>(url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    const err = await errorFrom(res);
    const retry = res.status === 429 ? res.headers.get("Retry-After") : null;
    if (retry) err.detail = `${err.detail} (retry in ${retry} s)`;
    throw err;
  }
  return (await res.json()) as T;
}

export function seanceAsk(question: string, resurrectionId?: string | null, projectId?: string | null): Promise<SeanceResult> {
  return postJson("/api/seance/ask", {
    question,
    ...(resurrectionId ? { resurrection_id: resurrectionId } : {}),
    // Spec 10: the engine sees every table in the project; Ring 1 allows only those.
    ...(projectId ? { project_id: projectId } : {}),
  });
}
export function seanceSql(sql: string, projectId?: string | null): Promise<SeanceResult> {
  return postJson("/api/seance/sql", projectId ? { sql, project_id: projectId } : { sql });
}
const projectQuery = (projectId?: string | null) => (projectId ? `?project_id=${encodeURIComponent(projectId)}` : "");
export function runPreset(id: string, projectId?: string | null): Promise<SeanceResult> {
  return postJson(`/api/seance/presets/${encodeURIComponent(id)}/run${projectQuery(projectId)}`);
}
export async function getPresets(projectId?: string | null): Promise<SeancePreset[]> {
  const res = await fetch(`/api/seance/presets${projectQuery(projectId)}`);
  if (!res.ok) throw await errorFrom(res);
  return ((await res.json()) as { presets: SeancePreset[] }).presets;
}

export async function getAudit(limit = 5): Promise<AuditTrail> {
  const res = await fetch(`/api/seance/audit?limit=${limit}`);
  if (!res.ok) throw await errorFrom(res);
  return (await res.json()) as AuditTrail;
}

// ---------------------------------------------------------------------------
// Ghost Diff & Certificate (spec 06)
// ---------------------------------------------------------------------------

export type ProofMetric = "non_null" | "null" | "distinct" | "sum" | "sha256";

export type ColumnProof = {
  column: string;
  field: string;
  type: string;
  fallback: boolean;
  source: Record<ProofMetric, string | number | null>;
  table: Record<ProofMetric, string | number | null>;
  match: Record<ProofMetric, boolean | null>; // null: not applicable
  all_match: boolean;
};

export type Proof = {
  resurrection_id: string;
  table: string;
  source_sha256: string;
  header_record_count: number;
  table_record_count: number;
  source_checksum: string;
  table_checksum: string;
  checks: { record_count_ok: boolean; checksum_ok: boolean; round_trip_ok: boolean };
  check_results: CheckResult[];
  metrics: ProofMetric[];
  columns: ColumnProof[];
  all_match: boolean;
  checked: string;
  certificate: {
    certificate_id: string;
    seq: number;
    header_record_count: number | null;
    loaded_record_count: number | null;
    records_lost: number | null;
    normalised_table_checksum: string | null;
    round_trip_verified: boolean | null;
    property_test_example_count: number | null;
  } | null;
  audit_chain: { chain_intact: boolean; first_broken_seq: number | null; note: string } | null;
  /** Spec 11: sidecar files kept with the source, each with its SHA-256. */
  sidecars?: Sidecar[];
  provenance?: Provenance | null;
};

/** How a real tool's difference from Lazarus is classified (backend: verifier/realtools.py CLASSES). */
export type RealToolClassId = "encoding" | "leading_zeros" | "float" | "deleted" | "number_format" | "other";

export type RealCell = { tool: string; name: string; class: RealToolClassId; value: unknown };
export type GhostField = {
  field: string;
  column: string;
  type: string;
  pg_type: string;
  raw_hex: string | null;
  raw_text: string;
  typed: unknown;
  typed_is_null: boolean;
  chips: string[];
  pii_withheld: boolean;
  /** What each real tool returned for this cell when it differs from Lazarus (PII-redacted); empty if none did. */
  real: RealCell[];
};

export type GhostRecord = {
  row: number;
  deleted: boolean;
  deletion_flag: string;
  in_table: boolean;
  real_missing: string[]; // names of the real tools whose output left this record out
  fields: GhostField[];
};

export type GhostPage = {
  resurrection_id: string;
  encoding: string;
  encoding_source: string;
  total_records: number;
  start_row: number;
  records: GhostRecord[];
};

async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, signal ? { signal } : undefined);
  if (!res.ok) throw await errorFrom(res);
  return (await res.json()) as T;
}

const rid = (id: string) => encodeURIComponent(id);

export const getProof = (id: string, signal?: AbortSignal) => getJson<Proof>(`/api/resurrections/${rid(id)}/proof`, signal);
/** X-Ray findings, encoding telemetry and file anatomy, from the stored source. */
export const getFindings = (id: string, signal?: AbortSignal) =>
  getJson<import("./lib/findings").FindingsReport>(`/api/resurrections/${rid(id)}/findings`, signal);
/** Up to 1,024 raw bytes of the stored source (the X-Ray hex excerpt). */
export const getBytes = (id: string, offset: number, length: number, signal?: AbortSignal) =>
  getJson<import("./lib/findings").HexWindow>(`/api/resurrections/${rid(id)}/bytes?offset=${offset}&length=${length}`, signal);
export const getGhost = (id: string, row = 1) => getJson<GhostPage>(`/api/resurrections/${rid(id)}/ghost?row=${row}&limit=20`);
export const manifestUrl = (id: string) => `/api/resurrections/${rid(id)}/manifest`;
/** The verified table as one SQL file (CREATE TABLE, column comments, COPY data); 409 unless verified. */
export const exportSqlUrl = (id: string) => `/api/resurrections/${rid(id)}/export.sql`;
export const exportParquetUrl = (id: string) => `/api/resurrections/${rid(id)}/export.parquet`;
/** tools/verify.py, the standalone standard-library-only offline verifier (docs/canonical-form.md). */
export const offlineVerifierUrl = "/api/offline-verifier/verify.py";

/** Real-tool comparison: GDAL and pandas with default settings on the stored .dbf. */
export type RealToolExample = { row: number; column: string | null; lazarus: unknown; tool: unknown };
export type RealToolClass = {
  id: RealToolClassId;
  title: string;
  count: number;
  unit: "values" | "records";
  examples: RealToolExample[];
};
export type RealToolResult = {
  tool: string;
  name: string;
  short: string; // mid-sentence headline form, e.g. "a pandas CSV round trip"
  version: string | null;
  settings: { call: string; options: string; files: string[]; cpg_present: boolean };
  settings_label: string;
  run_at: string;
  cached: boolean;
  timed_out: boolean;
  status: "ok" | "error";
  error: string | null;
  /** The tool's own exception class when it failed (e.g. "UnicodeDecodeError"), or "Timeout". */
  error_type?: string | null;
  /** The text encoding the tool reports reading the .dbf with (e.g. "ISO-8859-1", "ascii"). */
  encoding_used?: string | null;
  total_altered: number | null;
  rows_returned?: number;
  records?: number;
  classes: RealToolClass[];
  first_example: (RealToolExample & { class: RealToolClassId }) | null;
  affected_rows: number[];
  affected_row_count: number;
};
export type RealTools = {
  resurrection_id: string;
  source_sha256: string;
  label: string;
  lazarus_encoding: string;
  records: number;
  fields: number;
  method: string;
  lazarus_altered: number | null;
  headline: string; // built by the backend from the tool results
  /** The headline in two parts, shown two-tone: [what the tools did, what Lazarus did]. */
  headline_parts?: [string, string];
  subline: string;
  worst_tool: string | null;
  proof: { tool: string; name: string; example: RealToolExample & { class: RealToolClassId } } | null;
  affected_rows: number[]; // rows any real tool altered or left out
  affected_row_count: number;
  tools: RealToolResult[];
};
export const getRealTools = (id: string) => getJson<RealTools>(`/api/resurrections/${rid(id)}/real-tools`);

export type ReverifyResult = {
  resurrection_id: string;
  table: string;
  ok: boolean;
  source_rows: number;
  table_rows: number;
  compared_cells: number;
  mismatch_count: number;
  mismatches: { _lazarus_row: number; column: string; expected: unknown; actual: unknown }[];
  checked_at: string;
};

export type RewriteHistoryResult = {
  attempted: string;
  role: string;
  table: string;
  seq: number;
  refused: boolean;
  sqlstate: string | null;
  message: string;
  note: string;
};

export const reverify = (id: string) => postJson<ReverifyResult>(`/api/resurrections/${rid(id)}/reverify`);
export const rewriteHistory = () => postJson<RewriteHistoryResult>("/api/demo/rewrite-history");

export type GraveyardArchive = {
  filename: string;
  demo_name: `graveyard:${string}`;
  bytes: number;
  sha256?: string;
  error: string | null;
  refusal_reasons?: string[]; // set when Lazarus refuses the file (unsupported dialect)
  era?: string | null;
  encoding?: string;
  encoding_source?: EncodingSource;
  record_count?: number;
  fields?: number;
  real_tools?: Pick<RealToolResult, "tool" | "name" | "short" | "version" | "status" | "error" | "total_altered">[];
  worst_tool?: string | null;
  real_altered_total?: number | null;
  resurrection_id?: string | null;
  certificate_verified?: boolean;
};

export type Graveyard = {
  label: string;
  directory: string;
  archives: GraveyardArchive[];
  parsed_count: number;
  tool_totals: { tool: string; name: string; short: string; status: "ok" | "error"; total_altered: number | null; archives_read: number; archives_failed: number }[];
  worst_tool: string | null;
  real_altered_total: number;
  verified_count: number;
  headline: string;
};

export const getGraveyard = () => getJson<Graveyard>("/api/graveyard");

// ---------------------------------------------------------------------------
// Projects (spec 10): several .dbf files resurrected and verified together.
// ---------------------------------------------------------------------------
export type ProjectToolTotal = {
  tool: string;
  name: string;
  short: string;
  version: string | null;
  status: "ok" | "error";
  error: string | null;
  total_altered: number | null;
};
export type ProjectFile = {
  resurrection_id: string;
  filename: string;
  source_sha256: string;
  table: string;
  records: number | null;
  encoding: string;
  encoding_source: EncodingSource;
  header_date: string | null; // Header-Extracted last-update date ("time of death")
  created_at: string;
  certificate: { present: boolean; seq: number | null; records_match: boolean | null; verified: boolean };
  real_tools: ProjectToolTotal[] | null;
  real_tools_status: "pending" | "ready";
  real_tool_total: number | null;
  worst_tool: string | null;
};
export type ProjectTotals = {
  files: number;
  records: number;
  verified: number;
  tools_altered: number | null;
  tools_pending: number;
  lazarus_altered: number | null;
};
export type Project = {
  id: string;
  name: string;
  created_at: string;
  is_demo: boolean;
  files: ProjectFile[];
  totals: ProjectTotals;
  certificate_chain_intact: boolean;
  max_files: number;
};
export type ProjectSummary = { id: string; name: string; file_count: number };
export type ProjectUploadResult =
  | {
      filename: string;
      status: "resurrected";
      resurrection_id: string;
      table_name: string;
      row_count: number;
      verification: Pick<Verification, "record_count_ok" | "checksum_ok" | "round_trip_ok" | "round_trip_verified">;
    }
  | { filename: string; status: "already_in_project"; resurrection_id: string; table_name: string; row_count: number }
  | { filename: string; status: "refused"; http_status: number; detail: string; reasons: string[] | null };

const pid = (id: string) => encodeURIComponent(id);
export const createProject = (name: string) =>
  postJson<{ id: string; name: string; created_at: string }>("/api/projects", { name });
export const getProject = (id: string) => getJson<Project>(`/api/projects/${pid(id)}`);
export const getProjectSummary = (id: string) => getJson<ProjectSummary>(`/api/projects/${pid(id)}/summary`);
export const getDemoProject = () => getJson<{ id: string; name: string }>("/api/projects/demo");

/** POST /api/projects/import-zip (spec 11 Task E): a .zip as a new project, with every per-file result. */
export type ZipImportResult = {
  project_id: string;
  name: string;
  files: number;
  verified: number;
  summary: string; // "n of m verified", from the server's counts
  results: ProjectUploadResult[];
  ignored: { name: string; reason: string }[];
};
export async function importZip(file: File): Promise<ZipImportResult> {
  const form = new FormData();
  form.append("file", file, file.name);
  const res = await fetch("/api/projects/import-zip", { method: "POST", body: form });
  if (!res.ok) throw await errorFrom(res);
  return (await res.json()) as ZipImportResult;
}

/** POST /api/resurrect-url (spec 11 Task F): the server fetches an allowlisted https link. */
export type UrlResult = ({ kind: "file" } & ResurrectResult) | ({ kind: "project" } & ZipImportResult);
export async function resurrectUrl(url: string): Promise<UrlResult> {
  const res = await fetch("/api/resurrect-url", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url }),
  });
  if (!res.ok) {
    const err = await errorFrom(res);
    const retry = res.status === 429 ? res.headers.get("Retry-After") : null;
    if (retry) err.detail = `${err.detail} (retry in ${retry} s)`;
    throw err;
  }
  const body = (await res.json()) as UrlResult;
  return body.kind === "file" ? (remember(body) as UrlResult) : body;
}

/** One file into a project (one request per file, so each stays under the 50 MB limit). */
export async function uploadProjectFile(id: string, file: File): Promise<ProjectUploadResult> {
  const form = new FormData();
  form.append("files", file, file.name);
  const res = await fetch(`/api/projects/${pid(id)}/files`, { method: "POST", body: form });
  if (!res.ok) {
    const err = await errorFrom(res);
    const retry = res.status === 429 ? res.headers.get("Retry-After") : null;
    if (retry) err.detail = `${err.detail} (retry in ${retry} s)`;
    throw err;
  }
  const body = (await res.json()) as { results: ProjectUploadResult[] };
  return body.results[0];
}

// ---------------------------------------------------------------------------
// Altar sample chips: facts read from each sample file by the Lazarus parser.
// ---------------------------------------------------------------------------
export type DemoSample = {
  name: string; // the demo endpoint's allowlisted name, e.g. "census" or "graveyard:<file>"
  filename: string;
  error: string | null;
  record_count?: number; // Header-Extracted
  encoding?: string;
  encoding_source?: EncodingSource;
  fields?: number;
};
export const getDemoSamples = () => getJson<{ samples: DemoSample[] }>("/api/demo/samples");