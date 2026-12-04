import type { EncodingEvidence, EncodingSource, Field, ResurrectionDetail, Span } from "../api";

type FieldSpec = { name: string; type: string; length: number; decimals: number; fallback?: boolean };

const DEFAULT_FIELDS: FieldSpec[] = [
  { name: "NAME", type: "C", length: 20, decimals: 0 },
  { name: "TEL_NO", type: "N", length: 10, decimals: 2 },
];

/**
 * Builds a real dBASE III header (+ one record) and the byte_map / field_list
 * exactly as backend/app/parsers/dbf.py names them, so the X-Ray is tested
 * against the same span names it gets in production.
 */
export function makeDetail(
  opts: {
    fields?: FieldSpec[];
    id?: string;
    asStrings?: boolean;
    langDriver?: number;
    encoding?: string;
    encodingSource?: EncodingSource;
    evidence?: EncodingEvidence | null;
  } = {}
): ResurrectionDetail {
  const langDriver = opts.langDriver ?? 0x57;
  const fields = opts.fields ?? DEFAULT_FIELDS;
  const headerLength = 32 + 32 * fields.length + 1;
  const recordLength = 1 + fields.reduce((n, f) => n + f.length, 0);
  const bytes = new Uint8Array(headerLength + recordLength);
  const view = new DataView(bytes.buffer);

  bytes[0] = 0x03;
  bytes[1] = 119; // 2019
  bytes[2] = 8;
  bytes[3] = 2;
  view.setUint32(4, 1, true);
  view.setUint16(8, headerLength, true);
  view.setUint16(10, recordLength, true);
  bytes[29] = langDriver;

  const spans: Span[] = [
    { offset: 0, length: 1, name: "version", value_repr: "0x03" },
    { offset: 1, length: 1, name: "last_update_yy", value_repr: "119" },
    { offset: 2, length: 1, name: "last_update_mm", value_repr: "8" },
    { offset: 3, length: 1, name: "last_update_dd", value_repr: "2" },
    { offset: 4, length: 4, name: "record_count", value_repr: "1" },
    { offset: 8, length: 2, name: "header_length", value_repr: String(headerLength) },
    { offset: 10, length: 2, name: "record_length", value_repr: String(recordLength) },
    {
      offset: 29,
      length: 1,
      name: "language_driver_byte",
      value_repr: `0x${langDriver.toString(16).toUpperCase().padStart(2, "0")}`,
    },
  ];

  fields.forEach((f, i) => {
    const o = 32 + 32 * i;
    for (let c = 0; c < f.name.length; c++) bytes[o + c] = f.name.charCodeAt(c);
    bytes[o + 11] = f.type.charCodeAt(0);
    bytes[o + 16] = f.length;
    bytes[o + 17] = f.decimals;
    spans.push(
      { offset: o, length: 11, name: `field_${f.name}_name`, value_repr: f.name },
      { offset: o + 11, length: 1, name: `field_${f.name}_type`, value_repr: f.type },
      { offset: o + 16, length: 1, name: `field_${f.name}_length`, value_repr: String(f.length) },
      { offset: o + 17, length: 1, name: `field_${f.name}_decimal_count`, value_repr: String(f.decimals) }
    );
  });
  bytes[headerLength - 1] = 0x0d;
  spans.push(
    { offset: headerLength - 1, length: 1, name: "header_terminator", value_repr: "0x0D" },
    { offset: headerLength, length: 0, name: "first_record_offset", value_repr: String(headerLength) }
  );
  bytes[headerLength] = 0x20; // not deleted
  const text = "Autauga";
  for (let c = 0; c < text.length; c++) bytes[headerLength + 1 + c] = text.charCodeAt(c);

  const fieldList: Field[] = fields.map((f) => ({
    name: f.name,
    column_name: f.name.toLowerCase(),
    type: f.type,
    length: f.length,
    decimal_count: f.decimals,
    fallback: f.fallback ?? false,
  }));

  let binary = "";
  bytes.forEach((b) => (binary += String.fromCharCode(b)));

  const asStrings = opts.asStrings ?? true;
  return {
    id: opts.id ?? "res-1",
    source_filename: "county.dbf",
    target_table: "county",
    encoding: opts.encoding ?? "cp1252",
    encoding_source: opts.encodingSource ?? "Header-Extracted",
    encoding_evidence: opts.evidence ?? null,
    created_at: "2026-12-01T10:00:00Z",
    source_sha256: "ab".repeat(32),
    // The real GET endpoint returns these two as JSON strings.
    byte_map: (asStrings ? JSON.stringify(spans) : spans) as unknown as Span[],
    field_list: (asStrings ? JSON.stringify(fieldList) : fieldList) as unknown as Field[],
    raw_header_bytes: btoa(binary),
  };
}

/**
 * A minimal, valid dBASE III file (one C field, `rows` blank records) for tests that
 * choose a file on the Altar: its header peek reads as a real header.
 */
export function tinyDbf(rows = 1): Uint8Array<ArrayBuffer> {
  const headerLength = 32 + 32 + 1;
  const recordLength = 1 + 4;
  const bytes = new Uint8Array(headerLength + rows * recordLength + 1);
  const view = new DataView(bytes.buffer);
  bytes[0] = 0x03;
  bytes[1] = 119;
  bytes[2] = 8;
  bytes[3] = 2;
  view.setUint32(4, rows, true);
  view.setUint16(8, headerLength, true);
  view.setUint16(10, recordLength, true);
  bytes.set([0x4e, 0x41, 0x4d, 0x45], 32); // NAME
  bytes[32 + 11] = 0x43; // C
  bytes[32 + 16] = 4;
  bytes[headerLength - 1] = 0x0d;
  bytes.fill(0x20, headerLength, headerLength + rows * recordLength);
  bytes[bytes.length - 1] = 0x1a;
  return bytes;
}
