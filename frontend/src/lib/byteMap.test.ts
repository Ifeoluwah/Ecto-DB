import { describe, expect, it } from "vitest";
import type { Span } from "../api";
import { asArray } from "../api";
import { makeDetail } from "../test/dbfFixture";
import { buildByteIndex, buildModel, headerFacts, parseFieldSpanName, postgresType, typeMeaning } from "./byteMap";
import { asciiChar, base64ToBytes, hexByte, offsetLabel, rowCount } from "./hex";

const spans = () => asArray<Span>(makeDetail().byte_map);

describe("parseFieldSpanName", () => {
  it.each([
    ["field_NAME_name", "NAME", "name"],
    ["field_NAME_type", "NAME", "type"],
    ["field_NAME_length", "NAME", "length"],
    ["field_NAME_decimal_count", "NAME", "decimal_count"],
    ["field_TEL_NO_name", "TEL_NO", "name"],
    ["field_TEL_NO_decimal_count", "TEL_NO", "decimal_count"],
    ["field_A_LENGTH_length", "A_LENGTH", "length"],
    ["field_X_TYPE_name", "X_TYPE", "name"],
    ["field_X_name_type", "X_name", "type"],
  ])("%s -> %s / %s", (spanName, field, part) => {
    expect(parseFieldSpanName(spanName)).toEqual({ field, part });
  });

  it("rejects non-field names", () => {
    expect(parseFieldSpanName("version")).toBeNull();
    expect(parseFieldSpanName("field__name")).toBeNull();
  });
});

describe("buildModel", () => {
  it("groups header scalars, field descriptors and the terminator", () => {
    const model = buildModel(spans());
    const groups = new Set(model.spans.map((s) => s.groupKey));
    expect(groups).toEqual(
      new Set([
        "header:version",
        "header:last_update",
        "header:record_count",
        "header:header_length",
        "header:record_length",
        "header:language_driver_byte",
        "field:NAME",
        "field:TEL_NO",
        "header:terminator",
      ])
    );
    // The three date bytes share one group
    expect(model.spans.filter((s) => s.groupKey === "header:last_update")).toHaveLength(3);
    // Each field has its four descriptor spans
    expect(model.spans.filter((s) => s.groupKey === "field:TEL_NO").map((s) => s.length)).toEqual([11, 1, 1, 1]);
  });

  it("extracts the zero-length first_record_offset marker instead of drawing it", () => {
    const model = buildModel(spans());
    expect(model.firstRecordOffset).toBe(97);
    expect(model.spans.some((s) => s.name === "first_record_offset")).toBe(false);
  });

  it("orders spans by file offset for the reveal", () => {
    const shuffled = [...spans()].reverse();
    const model = buildModel(shuffled);
    const offsets = model.spans.map((s) => s.offset);
    expect(offsets).toEqual([...offsets].sort((a, b) => a - b));
    expect(model.spans.map((s) => s.order)).toEqual(model.spans.map((_, i) => i));
  });

  it("keeps unknown span names visible in their own group", () => {
    const model = buildModel([{ offset: 12, length: 2, name: "mystery", value_repr: "?" }]);
    expect(model.spans[0].groupKey).toBe("other:mystery");
  });

  it("maps every byte to its span", () => {
    const model = buildModel(spans());
    const index = buildByteIndex(model.spans, 128);
    const at = (o: number) => (index[o] >= 0 ? model.spans[index[o]].name : null);
    expect(at(0)).toBe("version");
    expect(at(5)).toBe("record_count");
    expect(at(12)).toBeNull(); // reserved header bytes
    expect(at(32)).toBe("field_NAME_name");
    expect(at(42)).toBe("field_NAME_name");
    expect(at(43)).toBe("field_NAME_type");
    expect(at(44)).toBeNull(); // reserved descriptor bytes
    expect(at(96)).toBe("header_terminator");
    expect(at(97)).toBeNull(); // record data
  });
});

describe("headerFacts", () => {
  it("reads the header scalars and the last-update date", () => {
    const facts = headerFacts(spans());
    expect(facts.version).toEqual({ raw: "0x03", meaning: "dBASE III, no memo" });
    expect(facts.lastUpdate.iso).toBe("2019-08-02");
    expect(facts.recordCount).toBe("1");
    expect(facts.headerLength).toBe("97");
    expect(facts.recordLength).toBe("31");
    expect(facts.languageDriver).toBe("0x57");
    expect(facts.terminatorOffset).toBe(96);
  });

  it("does not invent a date from impossible header bytes", () => {
    const s = spans().map((x) => (x.name === "last_update_mm" ? { ...x, value_repr: "13" } : x));
    expect(headerFacts(s).lastUpdate.iso).toBeNull();
  });
});

describe("type helpers", () => {
  it("names types and mirrors the loader's Postgres mapping", () => {
    expect(typeMeaning("C")).toBe("Character");
    expect(typeMeaning("L")).toBe("Logical");
    expect(postgresType("N", false)).toBe("NUMERIC");
    expect(postgresType("D", false)).toBe("DATE");
    expect(postgresType("L", false)).toBe("BOOLEAN");
    expect(postgresType("N", true)).toBe("TEXT");
  });
});

describe("hex helpers", () => {
  it("formats bytes, offsets and ASCII", () => {
    expect(hexByte(0x0d)).toBe("0D");
    expect(offsetLabel(577)).toBe("00000241");
    expect(asciiChar(0x41)).toBe("A");
    expect(asciiChar(0x7e)).toBe("~");
    expect(asciiChar(0x0d)).toBe(".");
    expect(asciiChar(0xa3)).toBe(".");
    expect(rowCount(97)).toBe(7);
    expect(Array.from(base64ToBytes(btoa("\x03\xff")))).toEqual([3, 255]);
  });
});
