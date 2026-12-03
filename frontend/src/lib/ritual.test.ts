import { describe, expect, it } from "vitest";
import type { Certificate } from "../api";
import {
  connectorPath,
  countAt,
  PASS_TEXT,
  pointVisible,
  RITUAL,
  rowsStreamed,
  scramble,
  spansIgnited,
  stampOutcome,
} from "./ritual";

const cert = (over: Partial<Certificate> = {}): Certificate => ({
  certificate_id: "c1",
  header_record_count: 3233,
  loaded_record_count: 3233,
  normalised_table_checksum: "ab",
  round_trip_verified: true,
  property_test_example_count: 1600,
  ...over,
});

describe("stampOutcome", () => {
  it("passes only when the real verification passed", () => {
    expect(stampOutcome(null, cert())).toEqual({ kind: "pass", text: PASS_TEXT });
    expect(PASS_TEXT).toBe("0 RECORDS LOST · 0 VALUES ALTERED");
    expect(
      stampOutcome({ record_count_ok: true, checksum_ok: true, round_trip_ok: true, round_trip_verified: true }, null).kind
    ).toBe("pass");
  });

  it("names each failed check from the creating response", () => {
    const out = stampOutcome(
      { record_count_ok: true, checksum_ok: false, round_trip_ok: false, round_trip_verified: false },
      cert({ round_trip_verified: true })
    );
    expect(out).toEqual({
      kind: "fail",
      failed: ["checksum", "round-trip export"],
      text: "VERIFICATION FAILED · checksum, round-trip export check",
    });
  });

  it("falls back to the certificate, naming what it can tell apart", () => {
    expect(stampOutcome(null, cert({ round_trip_verified: false, loaded_record_count: 3200 })).text).toBe(
      "VERIFICATION FAILED · record count check"
    );
    expect(stampOutcome(null, cert({ round_trip_verified: false })).text).toBe(
      "VERIFICATION FAILED · checksum or round-trip export check"
    );
    expect(stampOutcome(null, null).kind).toBe("none");
  });
});

describe("timeline", () => {
  it("streams rows, ignites spans by 2 s, and counts up to the exact value", () => {
    expect(rowsStreamed(0, 40)).toBe(0);
    expect(rowsStreamed(RITUAL.streamEnd, 40)).toBe(40);
    expect(spansIgnited(0, 30)).toBe(0);
    expect(spansIgnited(1000, 30)).toBe(15);
    expect(spansIgnited(RITUAL.igniteEnd, 30)).toBe(30);
    expect(countAt(RITUAL.countStart, 3233)).toBe(0);
    const mid = countAt((RITUAL.countStart + RITUAL.countEnd) / 2, 3233);
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(3233);
    expect(countAt(RITUAL.countEnd, 3233)).toBe(3233);
    expect(RITUAL.total).toBe(8000);
  });

  it("scrambles only the unresolved tail of the SHA-256", () => {
    const sha = "0123456789abcdef".repeat(4);
    expect(scramble(sha, 1)).toBe(sha);
    const half = scramble(sha, 0.5, () => 0.999);
    expect(half.slice(0, 32)).toBe(sha.slice(0, 32));
    expect(half.slice(32)).toBe("f".repeat(32));
    expect(half).toHaveLength(64);
  });
});

describe("connector geometry", () => {
  it("draws a horizontal S-curve between the endpoints", () => {
    expect(connectorPath(0, 10, 100, 50)).toBe("M 0 10 C 50 10, 50 50, 100 50");
  });

  it("hides endpoints outside any clip box", () => {
    const pane = { left: 0, top: 100, right: 300, bottom: 400 };
    const viewport = { left: 0, top: 0, right: 1000, bottom: 800 };
    expect(pointVisible(10, 200, [pane, viewport])).toBe(true);
    expect(pointVisible(10, 50, [pane, viewport])).toBe(false); // scrolled above the pane
    expect(pointVisible(10, 420, [pane, viewport])).toBe(false);
  });
});
