import type { Span } from "../api";

// Span names emitted by backend/app/parsers/dbf.py:
//   header:   version, last_update_yy|mm|dd, record_count, header_length,
//             record_length, language_driver_byte
//   field:    field_<NAME>_name | _type | _length | _decimal_count
//   other:    header_terminator, first_record_offset (length 0, a marker)

export type FieldPart = "name" | "type" | "length" | "decimal_count";

/** Colour class of a span in the hex dump. */
export type SpanKind = "header" | "name" | "type" | "size" | "terminator" | "other";

export const KIND_COLOUR: Record<SpanKind, string> = {
  // One palette (design.md): emerald, amber, rose and zinc shades only. All >= 4.5:1 on the hex well.
  header: "#7CF2B0", // header scalars (emerald)
  name: "#E4E4E7", // field name bytes (zinc-200)
  type: "#F2B84B", // field type byte (amber)
  size: "#34D399", // length / decimal count (emerald-400)
  terminator: "#FB7185", // 0x0D header terminator (rose-400)
  other: "#A1A1AA", // zinc-400
};

export const KIND_LABEL: Record<Exclude<SpanKind, "other">, string> = {
  header: "Header scalars",
  name: "Field name",
  type: "Field type",
  size: "Length / decimals",
  terminator: "Terminator",
};

export type SpanModel = {
  id: number;
  offset: number;
  length: number;
  name: string;
  valueRepr: string;
  groupKey: string; // header:<fact> | field:<NAME> | header:terminator | other:<name>
  kind: SpanKind;
  part: string; // human-readable part of the group this span holds
  order: number; // position in file order, used by the reveal animation
};

export type ByteMapModel = {
  spans: SpanModel[];
  firstRecordOffset: number | null;
};

const HEADER_GROUP: Record<string, { key: string; part: string }> = {
  version: { key: "version", part: "version byte" },
  last_update_yy: { key: "last_update", part: "last update: year" },
  last_update_mm: { key: "last_update", part: "last update: month" },
  last_update_dd: { key: "last_update", part: "last update: day" },
  record_count: { key: "record_count", part: "record count" },
  header_length: { key: "header_length", part: "header length" },
  record_length: { key: "record_length", part: "record length" },
  language_driver_byte: { key: "language_driver_byte", part: "language-driver byte" },
};

// Longest suffix first, so a name such as TEL_NO keeps its own underscore.
const FIELD_SUFFIXES: { suffix: string; part: FieldPart }[] = [
  { suffix: "_decimal_count", part: "decimal_count" },
  { suffix: "_length", part: "length" },
  { suffix: "_name", part: "name" },
  { suffix: "_type", part: "type" },
];

const FIELD_PART_LABEL: Record<FieldPart, string> = {
  name: "field name",
  type: "field type",
  length: "field length",
  decimal_count: "decimal count",
};

export const headerKey = (fact: string) => `header:${fact}`;
export const fieldKey = (name: string) => `field:${name}`;

export function parseFieldSpanName(name: string): { field: string; part: FieldPart } | null {
  if (!name.startsWith("field_")) return null;
  const rest = name.slice("field_".length);
  for (const { suffix, part } of FIELD_SUFFIXES) {
    if (rest.endsWith(suffix) && rest.length > suffix.length) {
      return { field: rest.slice(0, -suffix.length), part };
    }
  }
  return null;
}

export function buildModel(byteMap: Span[]): ByteMapModel {
  let firstRecordOffset: number | null = null;
  const visible: Span[] = [];
  for (const s of byteMap) {
    if (s.name === "first_record_offset") {
      firstRecordOffset = s.offset;
      continue;
    }
    if (s.length > 0) visible.push(s);
  }
  visible.sort((a, b) => a.offset - b.offset);

  const spans = visible.map((s, i): SpanModel => {
    const header = HEADER_GROUP[s.name];
    const field = parseFieldSpanName(s.name);
    let groupKey: string;
    let part: string;
    let kind: SpanKind;
    if (header) {
      groupKey = headerKey(header.key);
      part = header.part;
      kind = "header";
    } else if (field) {
      groupKey = fieldKey(field.field);
      part = `${field.field} ${FIELD_PART_LABEL[field.part]}`;
      kind = field.part === "name" ? "name" : field.part === "type" ? "type" : "size";
    } else if (s.name === "header_terminator") {
      groupKey = headerKey("terminator");
      part = "header terminator";
      kind = "terminator";
    } else {
      groupKey = `other:${s.name}`;
      part = s.name;
      kind = "other";
    }
    return {
      id: i,
      offset: s.offset,
      length: s.length,
      name: s.name,
      valueRepr: s.value_repr,
      groupKey,
      kind,
      part,
      order: i,
    };
  });
  return { spans, firstRecordOffset };
}

/** Maps each byte offset to the id of the span covering it, or -1. */
export function buildByteIndex(spans: SpanModel[], size: number): Int32Array {
  const index = new Int32Array(size).fill(-1);
  for (const s of spans) {
    const end = Math.min(size, s.offset + s.length);
    for (let o = Math.max(0, s.offset); o < end; o++) index[o] = s.id;
  }
  return index;
}

export const VERSION_MEANING: Record<number, string> = {
  0x02: "FoxBASE",
  0x03: "dBASE III, no memo",
  0x04: "dBASE IV, no memo",
  0x30: "Visual FoxPro",
  0x31: "Visual FoxPro, autoincrement",
  0x83: "dBASE III with memo",
  0x8b: "dBASE IV with memo",
  0xf5: "FoxPro with memo",
};

export type HeaderFacts = {
  version: { raw: string; meaning: string };
  lastUpdate: { iso: string | null; raw: string };
  recordCount: string;
  headerLength: string;
  recordLength: string;
  languageDriver: string;
  terminatorOffset: number | null;
};

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function headerFacts(byteMap: Span[]): HeaderFacts {
  const value = (name: string) => byteMap.find((s) => s.name === name)?.value_repr ?? "";
  const versionRaw = value("version");
  const versionNum = Number.parseInt(versionRaw, 16);
  const yy = Number(value("last_update_yy"));
  const mm = Number(value("last_update_mm"));
  const dd = Number(value("last_update_dd"));
  const valid =
    Number.isInteger(yy) && Number.isInteger(mm) && Number.isInteger(dd) && mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31;
  const terminator = byteMap.find((s) => s.name === "header_terminator");
  return {
    version: {
      raw: versionRaw,
      meaning: Number.isNaN(versionNum) ? "unknown" : (VERSION_MEANING[versionNum] ?? "unknown variant"),
    },
    lastUpdate: {
      // dBASE stores the year as years since 1900.
      iso: valid ? `${1900 + yy}-${pad2(mm)}-${pad2(dd)}` : null,
      raw: `YY=${value("last_update_yy")} MM=${value("last_update_mm")} DD=${value("last_update_dd")}`,
    },
    recordCount: value("record_count"),
    headerLength: value("header_length"),
    recordLength: value("record_length"),
    languageDriver: value("language_driver_byte"),
    terminatorOffset: terminator ? terminator.offset : null,
  };
}

const TYPE_MEANING: Record<string, string> = {
  C: "Character",
  N: "Numeric",
  F: "Float",
  D: "Date",
  L: "Logical",
  M: "Memo (.dbt)",
};

const PG_TYPE: Record<string, string> = {
  C: "TEXT",
  N: "NUMERIC",
  F: "NUMERIC",
  D: "DATE",
  L: "BOOLEAN",
  M: "TEXT",
};

export function typeMeaning(t: string): string {
  return TYPE_MEANING[t] ?? "Unknown";
}

/** Mirrors backend/app/parsers/loader.py: fallback columns are stored as TEXT. */
export function postgresType(t: string, fallback: boolean): string {
  return fallback ? "TEXT" : (PG_TYPE[t] ?? "TEXT");
}
