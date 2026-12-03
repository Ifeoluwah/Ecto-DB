// Timeline and pure helpers for the resurrection ritual in the X-Ray.
// Every visual is driven by real data; these helpers only decide *when* a real
// value is shown, never what it is.

import type { Certificate, Verification } from "../api";

/** Milliseconds from the start of the ritual. */
export const RITUAL = {
  streamEnd: 1600, // hex rows stream in, row by row
  igniteEnd: 2000, // spans ignite in file order
  factsStart: 1900, // header facts type in
  factStagger: 160,
  cardsStart: 2900, // field cards rise
  cardStagger: 60,
  connectAt: 4000, // byte-to-card connectors fade in
  countStart: 4300, // record count counts up
  countEnd: 5700,
  shaStart: 5000, // SHA-256 resolves
  shaEnd: 6600,
  stampAt: 6900, // certificate stamp lands
  total: 8000,
} as const;

export const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);

export function progress(t: number, start: number, end: number): number {
  return end <= start ? (t >= end ? 1 : 0) : clamp01((t - start) / (end - start));
}

export const easeOutCubic = (x: number) => 1 - Math.pow(1 - x, 3);

/** Rows streamed by time t, out of `rows`. */
export function rowsStreamed(t: number, rows: number): number {
  return Math.min(rows, Math.ceil(rows * progress(t, 0, RITUAL.streamEnd)));
}

/** Spans lit by time t (spans are lit in file order). */
export function spansIgnited(t: number, spans: number): number {
  if (spans === 0) return 0;
  return Math.min(spans, Math.floor((spans * t) / RITUAL.igniteEnd));
}

/** Count-up value: eases from 0 to the real value, landing exactly on it. */
export function countAt(t: number, value: number): number {
  const p = progress(t, RITUAL.countStart, RITUAL.countEnd);
  return p >= 1 ? value : Math.floor(value * easeOutCubic(p));
}

const HEX = "0123456789abcdef";

/**
 * The SHA-256 as shown at progress p: resolved characters are the real ones,
 * the rest are random hex. `rand` is injectable for tests.
 */
export function scramble(real: string, p: number, rand: () => number = Math.random): string {
  const resolved = Math.floor(real.length * clamp01(p));
  let out = real.slice(0, resolved);
  for (let i = resolved; i < real.length; i++) out += HEX[Math.floor(rand() * 16) % 16];
  return out;
}

export type StampOutcome =
  | { kind: "pass"; text: string }
  | { kind: "fail"; text: string; failed: string[] }
  | { kind: "none"; text: string };

export const PASS_TEXT = "0 RECORDS LOST · 0 VALUES ALTERED";

/**
 * The stamp for a resurrection. Uses the exact checks from the response that
 * created it when available; otherwise the stored certificate, which records
 * only the combined result and the two record counts.
 */
export function stampOutcome(verification: Verification | null, certificate: Certificate | null): StampOutcome {
  if (verification) {
    if (verification.round_trip_verified) return { kind: "pass", text: PASS_TEXT };
    const failed = [
      !verification.record_count_ok && "record count",
      !verification.checksum_ok && "checksum",
      !verification.round_trip_ok && "round-trip export",
    ].filter((x): x is string => Boolean(x));
    return failText(failed.length ? failed : ["verification"]);
  }
  if (certificate && certificate.round_trip_verified !== null) {
    if (certificate.round_trip_verified) return { kind: "pass", text: PASS_TEXT };
    const countsDiffer =
      certificate.header_record_count !== null &&
      certificate.loaded_record_count !== null &&
      certificate.header_record_count !== certificate.loaded_record_count;
    return failText([countsDiffer ? "record count" : "checksum or round-trip export"]);
  }
  return { kind: "none", text: "NO CERTIFICATE RECORDED" };
}

/** The stamp from the re-checked verification (GET /proof): pass only when every check passed. */
export function stampFromChecks(checks: { name: string; passed: boolean }[], extraFailures: string[] = []): StampOutcome {
  const failed = [...checks.filter((c) => !c.passed).map((c) => c.name), ...extraFailures];
  return failed.length === 0 ? { kind: "pass", text: PASS_TEXT } : failText(failed);
}

function failText(failed: string[]): StampOutcome {
  return { kind: "fail", failed, text: `VERIFICATION FAILED · ${failed.join(", ")} check` };
}

// ---------------------------------------------------------------------------
// Connector geometry
// ---------------------------------------------------------------------------

export type Box = { left: number; top: number; right: number; bottom: number };

/** A horizontal S-curve from a (byte) to b (card), as an SVG path. */
export function connectorPath(ax: number, ay: number, bx: number, by: number): string {
  const dx = Math.max(24, (bx - ax) * 0.5);
  const r = (n: number) => Math.round(n * 10) / 10;
  return `M ${r(ax)} ${r(ay)} C ${r(ax + dx)} ${r(ay)}, ${r(bx - dx)} ${r(by)}, ${r(bx)} ${r(by)}`;
}

/** True when the point lies inside every clipping box (scroll containers, viewport). */
export function pointVisible(x: number, y: number, clips: Box[]): boolean {
  return clips.every((c) => x >= c.left - 0.5 && x <= c.right + 0.5 && y >= c.top - 0.5 && y <= c.bottom + 0.5);
}
