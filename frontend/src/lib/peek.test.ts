import { describe, expect, it } from "vitest";
// The real sample headers and the server's own facts for them; backend/tests/parsers/
// test_header_peek_fixtures.py checks this file against parse_dbf on the real files.
import FIXTURES from "../../../backend/tests/parsers/header_peek_fixtures.json";
import { VERSION_MEANING } from "./byteMap";
import { declaredText, MAX_PEEK_FIELDS, parseHeader, peekFile, UNREADABLE } from "./peek";
import { tinyDbf } from "../test/dbfFixture";

type Fixture = (typeof FIXTURES)[number];
const bytesOf = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

/** A Blob of the real header followed by zeros up to the real file size. */
function blobOf(f: Fixture, size = f.size): Blob {
  const bytes = new Uint8Array(size);
  bytes.set(bytesOf(f.header_b64).subarray(0, Math.min(size, bytesOf(f.header_b64).length)));
  return new Blob([bytes]);
}

describe("header peek", () => {
  it("has the three sample fixtures", () => {
    expect(FIXTURES.map((f) => f.file)).toEqual(["tl_2019_us_county.dbf", "ne_10m_admin_0_countries.dbf", "graveyard/Scheduled_Monuments.dbf"]);
  });

  it.each(FIXTURES.map((f) => [f.file, f] as const))("matches the server's header facts for %s", async (_name, f) => {
    const p = await peekFile(blobOf(f));
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect({
      rows: p.rows,
      columns: p.columns,
      version: p.version,
      last_updated: p.lastUpdated,
      language_driver_byte: p.languageDriverByte,
      declared: p.declared,
    }).toEqual(f.expected);
    expect(p.dialect).toBe(VERSION_MEANING[f.expected.version]);
    expect(declaredText(p)).toBe(f.expected.declared ? `declared: ${f.expected.declared}` : "not declared (0x00)");
  });

  it("reads only the header: two slices, never past min(header_length, 65,535)", async () => {
    const f = FIXTURES[0];
    const blob = blobOf(f);
    const ends: number[] = [];
    const real = blob.slice.bind(blob);
    blob.slice = (start?: number, end?: number) => {
      ends.push(end ?? blob.size);
      return real(start, end);
    };
    await peekFile(blob);
    expect(ends).toEqual([32, bytesOf(f.header_b64).length]);
  });

  it("names a declared code page", () => {
    const b = tinyDbf();
    b[29] = 0x57;
    const p = parseHeader(b, b.length);
    expect(p.ok && declaredText(p)).toBe("declared: cp1252");
    b[29] = 0x7b;
    const q = parseHeader(b, b.length);
    expect(q.ok && declaredText(q)).toBe("not recognised (0x7B)");
  });

  it("refuses a file that is not a dBASE file", async () => {
    const text = new TextEncoder().encode("name,county\nAutauga,Alabama\n".repeat(40));
    const p = await peekFile(new Blob([text]));
    expect(p.ok).toBe(false);
    const png = new Uint8Array(400);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52]);
    expect((await peekFile(new Blob([png]))).ok).toBe(false);
    expect((await peekFile(new Blob([new Uint8Array(10)]))).ok).toBe(false);
  });

  it("refuses a truncated file, naming the shortfall", async () => {
    const f = FIXTURES[0];
    const p = await peekFile(blobOf(f, f.size - 1000));
    expect(p).toEqual({ ok: false, reason: expect.stringMatching(/^truncated/) });
    const q = await peekFile(blobOf(f, 300)); // ends inside the descriptors
    expect(q.ok).toBe(false);
  });

  it("refuses a header claiming 10,000 fields, reading at most 65,535 bytes", async () => {
    // 10,000 descriptors would need 320,033 header bytes; the 16-bit header length tops out at 65,535.
    const fields = 10_000;
    const bytes = new Uint8Array(32 + 32 * fields + 1);
    const view = new DataView(bytes.buffer);
    bytes[0] = 0x03;
    view.setUint32(4, 0, true);
    view.setUint16(8, 0xffff, true);
    view.setUint16(10, 1 + fields, true);
    for (let i = 0; i < fields; i++) {
      const o = 32 + 32 * i;
      bytes.set([0x46, 0x49, 0x45, 0x4c, 0x44], o);
      bytes[o + 11] = 0x43;
      bytes[o + 16] = 1;
    }
    const blob = new Blob([bytes]);
    const ends: number[] = [];
    const real = blob.slice.bind(blob);
    blob.slice = (start?: number, end?: number) => {
      ends.push(end ?? blob.size);
      return real(start, end);
    };
    const p = await peekFile(blob);
    expect(p).toEqual({ ok: false, reason: `more than ${MAX_PEEK_FIELDS} fields` });
    expect(Math.max(...ends)).toBeLessThanOrEqual(65_535);
  });

  it("never throws on hostile bytes", async () => {
    for (let seed = 1; seed <= 200; seed++) {
      let x = seed;
      const bytes = new Uint8Array(64 + (seed % 300));
      for (let i = 0; i < bytes.length; i++) {
        x = (x * 1103515245 + 12345) & 0x7fffffff;
        bytes[i] = x & 0xff;
      }
      const p = await peekFile(new Blob([bytes]));
      expect(typeof p.ok).toBe("boolean");
    }
    expect(UNREADABLE).toBe("Not a readable .dbf header");
  });
});
