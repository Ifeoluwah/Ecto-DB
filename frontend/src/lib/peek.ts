// Spec 11 Task A: an instant header peek in the browser.
//
// Reads only the 32-byte header and the field descriptors of a chosen file
// (Blob.slice), never the records, and makes no network call. Every value comes
// from the file's own bytes. The bytes are untrusted: every read is bounds-checked,
// the descriptor read is capped at min(header_length, 65,535) bytes and at
// MAX_PEEK_FIELDS fields, and any inconsistency means "not readable".
import { VERSION_MEANING } from "./byteMap";

export const HEADER_BYTES = 32;
export const MAX_DESCRIPTOR_BYTES = 65_535;
export const MAX_PEEK_FIELDS = 255;

/** The server's language-driver map (backend/app/parsers/dbf.py LANGUAGE_DRIVER_MAP). */
export const LANGUAGE_DRIVER_CODEC: Record<number, string> = {
  0x01: "cp437",
  0x02: "cp850",
  0x03: "cp1252",
  0x57: "cp1252",
  0x64: "cp852",
  0x65: "cp866",
  0xc8: "cp1250",
};

export type Peek =
  | {
      ok: true;
      rows: number;
      columns: number;
      version: number;
      dialect: string;
      lastUpdated: string | null; // ISO date from the header, null when the bytes are not a valid date
      languageDriverByte: number;
      declared: string | null; // codec named by the language-driver byte
    }
  | { ok: false; reason: string };

export const UNREADABLE = "Not a readable .dbf header";

const hex2 = (n: number) => `0x${n.toString(16).toUpperCase().padStart(2, "0")}`;

/** Header date: YY is years since 1900 (as the server reads it); null unless a real calendar date. */
function headerDate(yy: number, mm: number, dd: number): string | null {
  const y = 1900 + yy;
  const d = new Date(Date.UTC(y, mm - 1, dd));
  if (mm < 1 || mm > 12 || dd < 1 || d.getUTCFullYear() !== y || d.getUTCMonth() !== mm - 1 || d.getUTCDate() !== dd) return null;
  return `${y}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`;
}

/**
 * Pure parse of the header bytes. `bytes` holds at least the first 32 bytes and,
 * when available, the descriptors; `fileSize` is the whole file's size.
 */
export function parseHeader(bytes: Uint8Array, fileSize: number): Peek {
  const no = (reason: string): Peek => ({ ok: false, reason });
  if (fileSize < HEADER_BYTES || bytes.length < HEADER_BYTES) return no("shorter than the 32-byte dBASE header");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = bytes[0];
  const rows = view.getUint32(4, true);
  const headerLength = view.getUint16(8, true);
  const recordLength = view.getUint16(10, true);
  const languageDriverByte = bytes[29];
  if (headerLength < HEADER_BYTES + 32 + 1) return no(`header length ${headerLength} is too small to hold a field`);
  if (recordLength < 2) return no(`record length ${recordLength} is too small`);
  if (headerLength > fileSize) return no(`header length ${headerLength} is past the end of the file`);
  const limit = Math.min(headerLength, MAX_DESCRIPTOR_BYTES, bytes.length);

  let columns = 0;
  let sum = 1; // the deletion flag
  let offset = HEADER_BYTES;
  let terminated = false;
  // Same walk as the server: descriptors until 0x0D, or until header_length - 1.
  while (offset < headerLength - 1) {
    if (offset >= limit) return no("file ends inside the field descriptors");
    if (bytes[offset] === 0x0d) {
      terminated = true;
      break;
    }
    if (columns >= MAX_PEEK_FIELDS) return no(`more than ${MAX_PEEK_FIELDS} fields`);
    if (offset + 32 > limit) return no("file ends inside a field descriptor");
    const first = bytes[offset];
    const type = bytes[offset + 11];
    if (first < 0x21 || first > 0x7e) return no(`field ${columns + 1} has no readable name`);
    if (type < 0x21 || type > 0x7e) return no(`field ${columns + 1} has type byte ${hex2(type)}`);
    sum += bytes[offset + 16];
    columns += 1;
    offset += 32;
  }
  if (columns === 0) return no("no field descriptors");
  if (!terminated && offset !== headerLength - 1) return no("field descriptors do not end where the header says");
  // Fields wider than the record cannot be read; a record with padding after its fields can.
  if (sum > recordLength) return no(`fields add up to ${sum} bytes but each record is ${recordLength}`);
  const expected = headerLength + rows * recordLength;
  if (fileSize < expected) return no(`truncated: the header promises ${expected.toLocaleString("en-GB")} bytes, the file has ${fileSize.toLocaleString("en-GB")}`);

  return {
    ok: true,
    rows,
    columns,
    version,
    dialect: VERSION_MEANING[version] ?? `unknown variant (${hex2(version)})`,
    lastUpdated: headerDate(bytes[1], bytes[2], bytes[3]),
    languageDriverByte,
    declared: LANGUAGE_DRIVER_CODEC[languageDriverByte] ?? null,
  };
}

async function readSlice(blob: Blob, end: number): Promise<Uint8Array> {
  const part = blob.slice(0, end);
  if (typeof part.arrayBuffer === "function") return new Uint8Array(await part.arrayBuffer());
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(new Uint8Array(r.result as ArrayBuffer));
    r.onerror = () => reject(r.error);
    r.readAsArrayBuffer(part);
  });
}

/** Peek at a chosen file: two small slices (32 bytes, then the descriptors). Never throws. */
export async function peekFile(blob: Blob): Promise<Peek> {
  try {
    const head = await readSlice(blob, HEADER_BYTES);
    if (head.length < HEADER_BYTES) return { ok: false, reason: "shorter than the 32-byte dBASE header" };
    const headerLength = new DataView(head.buffer, head.byteOffset, head.byteLength).getUint16(8, true);
    const bytes = await readSlice(blob, Math.min(headerLength, MAX_DESCRIPTOR_BYTES));
    return parseHeader(bytes, blob.size);
  } catch {
    return { ok: false, reason: "the file could not be read" };
  }
}

/** The encoding line: "declared: cp1252", "not declared (0x00)" or "not recognised (0x7B)". */
export function declaredText(p: Extract<Peek, { ok: true }>): string {
  if (p.declared) return `declared: ${p.declared}`;
  return p.languageDriverByte === 0 ? "not declared (0x00)" : `not recognised (${hex2(p.languageDriverByte)})`;
}
