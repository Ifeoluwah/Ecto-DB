// X-Ray findings, encoding telemetry and file anatomy (GET /api/resurrections/{id}/findings).
// Every number comes from the stored source re-read by the Lazarus parser.

export type AnatomyPart = "header" | "descriptors" | "active" | "deleted" | "end_marker" | "trailing";
export type AnatomySegment = { part: AnatomyPart; label: string; offset: number; bytes: number; count?: number };
export type Anatomy = { file_size: number; segments: AnatomySegment[] };

export type Telemetry = {
  codec: string;
  source: string;
  single_byte: boolean;
  non_ascii_bytes: number;
  multibyte_sequences: number | null;
  invalid_bytes: number;
  text_fields: number;
};

export type FlaggedCell = { row: number; column: string; field: string; snippet: string; reasons: string[]; offset: number; length: number };
export type LeadingZeros = { column: string; field: string; count: number; examples: { row: number; value: string }[]; offset: number; length: number };

export type Findings = {
  deleted: { count: number; first_rows: number[]; offset: number; length: number } | null;
  flagged: FlaggedCell[];
  flagged_total: number;
  trailing: { count: number; offset: number; parser_warning: string } | null;
  leading_zeros: LeadingZeros[];
  none: boolean;
};

export type FindingsReport = { resurrection_id: string; anatomy: Anatomy; telemetry: Telemetry; findings: Findings };

export type HexWindow = { offset: number; length: number; file_size: number; bytes: string };

const n = (x: number) => x.toLocaleString("en-US");
const plural = (x: number, one: string, many = `${one}s`) => `${n(x)} ${x === 1 ? one : many}`;

/** "<codec> · <how decided> · <n> multi-byte sequences · 0 invalid bytes (strict decode)" (single-byte: "<n> non-ASCII bytes"). */
export function telemetryText(t: Telemetry, decided: string): string {
  const label = t.single_byte ? t.codec : "UTF-8";
  const count = t.single_byte
    ? plural(t.non_ascii_bytes, "non-ASCII byte")
    : plural(t.multibyte_sequences ?? 0, "multi-byte sequence");
  return [label, decided, count, `${plural(t.invalid_bytes, "invalid byte")} (strict decode)`].join(" · ");
}

/** Each segment's share of the file, in percent (the bar's widths). */
export function shares(a: Anatomy): number[] {
  return a.segments.map((s) => (a.file_size > 0 ? (100 * s.bytes) / a.file_size : 0));
}

export function segmentTitle(s: AnatomySegment): string {
  const count = s.count !== undefined && (s.part === "active" || s.part === "deleted") ? ` · ${plural(s.count, "record")}` : s.part === "descriptors" && s.count !== undefined ? ` · ${plural(s.count, "field")}` : "";
  return `${s.label}${count} · ${plural(s.bytes, "byte")} · from offset ${n(s.offset)}`;
}
