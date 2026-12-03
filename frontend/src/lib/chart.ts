// Deterministic chart planning for Séance results (pure, tested).
//
// The question's keyword says which chart was requested (backend
// seance/intent.py); the returned rows decide which chart is possible. Every
// mark is taken directly from a returned row. Cells that are redacted,
// flagged by Ring 3, empty or not numeric are excluded and reported, never
// changed. The answer engine never draws or supplies chart data.
import type { FlaggedCell, SeanceResult } from "../api";

export type ChartIntent = "any" | "bar" | "histogram" | "line" | "donut" | "map";

export const MAX_BARS = 15;
export const MAX_DONUT = 6;
export const NUMERIC_TYPES = new Set(["int2", "int4", "int8", "numeric", "float4", "float8", "money", "oid"]);
const NAME_LIKE = /name|label|title/i;

/**
 * The column that labels each mark: a name-like text column (NAMELSAD, NAME) before
 * any other text column (codes such as STATEFP), never a _lazarus_ bookkeeping column.
 */
export function labelColumn(columns: string[], types: string[], exclude: number[] = []): number {
  const text = columns
    .map((c, i) => i)
    .filter((i) => !exclude.includes(i) && !NUMERIC_TYPES.has(types[i]) && !columns[i].startsWith("_lazarus"));
  return text.find((i) => NAME_LIKE.test(columns[i])) ?? text[0] ?? -1;
}
const DATE_TYPES = new Set(["date", "timestamp", "timestamptz"]);
const LAT = /(^|_)lat(itude)?($|_)|intptlat|^lat/i;
const LON = /(^|_)(lon|lng|long|longitude)($|_)|intptlon|^lon|^lng/i;

/** One mark: its label, its number, the exact value as returned, and its result row (0-based). */
export type Mark = { label: string; value: number; raw: string; row: number };
export type MapPoint = { lat: number; lon: number; label: string; rawLat: string; rawLon: string; row: number };

type Base = { caption: string; note: string | null; excluded: Set<string>; excludedCount: number };
export type ChartPlan =
  | { kind: "none" }
  | { kind: "note"; note: string }
  | (Base & { kind: "stat"; y: string; mark: Mark })
  | (Base & { kind: "bar"; x: string; y: string; marks: Mark[]; more: number })
  | (Base & { kind: "line"; x: string; y: string; marks: (Mark & { t: number })[] })
  | (Base & { kind: "donut"; x: string; y: string; marks: Mark[] })
  | (Base & { kind: "map"; lat: string; lon: string; points: MapPoint[] });

export const NO_NUMERIC_NOTE = "No numeric metric to chart, showing table";
export const NOT_TIME_NOTE = "x isn't time-based: showing bars";
export const DONUT_NOTE = `A donut needs at most ${MAX_DONUT} categories, all positive: showing bars`;
export const NO_COORDS_NOTE = "No latitude/longitude columns: showing bars";
export const FLAGGED_NOTE = "Ring 3 flagged cells in these results, so no chart: see the table";

const key = (row: number, column: string) => `${row}:${column}`;
const isRedacted = (v: unknown) => typeof v === "string" && /^\[REDACTED:[A-Z_]+\]$/.test(v.trim());

/** The number in a returned cell, or null. Numeric types arrive as strings (Decimal) or numbers. */
export function numberOf(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v !== "string" || !v.trim() || isRedacted(v)) return null;
  const n = Number(v.trim());
  return Number.isFinite(n) ? n : null;
}

const rawOf = (v: unknown) => (v === null || v === undefined ? "NULL" : String(v));

/** Compact axis label: 25.9B, 1.2M, 950. Exact values go in the hover title. */
export function compact(n: number): string {
  // One decimal whenever the number is abbreviated (26.0B, 3.2K); plain below 1,000.
  const abbreviated = Math.abs(n) >= 1000;
  return new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1, minimumFractionDigits: abbreviated ? 1 : 0 }).format(n);
}

/** A time value for a date or year-like cell, else null. */
export function timeOf(v: unknown, type: string): number | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  if (DATE_TYPES.has(type)) {
    const t = Date.parse(s);
    return Number.isFinite(t) ? t : null;
  }
  if (/^\d{4}$/.test(s)) {
    const y = Number(s);
    return y >= 1000 && y <= 2999 ? Date.UTC(y, 0, 1) : null;
  }
  if (/^\d{4}-\d{2}(-\d{2})?$/.test(s)) {
    const t = Date.parse(s.length === 7 ? `${s}-01` : s);
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

/** Latitude and longitude columns, if names match and ≥95% of rows hold in-range values for both. */
export function coordinateColumns(columns: string[], rows: unknown[][]): { lat: number; lon: number } | null {
  const lat = columns.findIndex((c) => LAT.test(c));
  const lon = columns.findIndex((c) => LON.test(c));
  if (lat < 0 || lon < 0 || lat === lon || rows.length === 0) return null;
  const ok = rows.filter((r) => {
    const a = numberOf(r[lat]);
    const b = numberOf(r[lon]);
    return a !== null && b !== null && a >= -90 && a <= 90 && b >= -180 && b <= 180;
  }).length;
  return ok / rows.length >= 0.95 ? { lat, lon } : null;
}

type Input = Pick<SeanceResult, "columns" | "rows" | "flagged_cells" | "blocked" | "answer_kind" | "column_types" | "chart_intent">;

export function planChart(result: Input): ChartPlan {
  const intent = (result.chart_intent ?? null) as ChartIntent | null;
  if (!intent || result.blocked || result.answer_kind === "schema") return { kind: "none" };
  const { columns, rows } = result;
  if (rows.length === 0) return { kind: "note", note: "No rows to chart" };
  if (result.flagged_cells.length > 0) return { kind: "note", note: FLAGGED_NOTE };

  const types = result.column_types ?? [];
  const flagged = new Set(result.flagged_cells.map((f: FlaggedCell) => key(f.row_index, f.column)));
  const excluded = new Set<string>();
  const usable = (r: number, c: number) => !flagged.has(key(r, columns[c])) && !isRedacted(rows[r][c]);
  const caption = (y: string, x?: string) =>
    `Chart of ${rows.length.toLocaleString("en-US")} result ${rows.length === 1 ? "row" : "rows"} · ${y}${x ? ` by ${x}` : ""}`;
  const done = <T extends object>(plan: T) => ({ ...plan, excluded, excludedCount: excluded.size });

  // Map: requested (or any chart) and the data has plausible coordinates
  const coords = coordinateColumns(columns, rows);
  if (coords && (intent === "map" || intent === "any")) {
    const labelCol = labelColumn(columns, types, [coords.lat, coords.lon]);
    const points: MapPoint[] = [];
    rows.forEach((r, i) => {
      const a = usable(i, coords.lat) ? numberOf(r[coords.lat]) : null;
      const b = usable(i, coords.lon) ? numberOf(r[coords.lon]) : null;
      if (a === null || b === null || a < -90 || a > 90 || b < -180 || b > 180) {
        excluded.add(key(i, columns[coords.lat])).add(key(i, columns[coords.lon]));
        return;
      }
      points.push({ lat: a, lon: b, label: labelCol >= 0 ? rawOf(r[labelCol]) : `row ${i + 1}`, rawLat: rawOf(r[coords.lat]), rawLon: rawOf(r[coords.lon]), row: i });
    });
    return done({
      kind: "map" as const, lat: columns[coords.lat], lon: columns[coords.lon], points,
      caption: `${caption(columns[coords.lat], columns[coords.lon])} · points only`, note: null,
    });
  }

  const numeric = columns.map((c, i) => i).filter((i) => NUMERIC_TYPES.has(types[i]) && !columns[i].startsWith("_lazarus"));
  if (numeric.length === 0) return { kind: "note", note: NO_NUMERIC_NOTE };
  const yi = numeric[0];
  const y = columns[yi];

  // One row, one numeric column: a big stat
  if (rows.length === 1 && numeric.length === 1) {
    const v = usable(0, yi) ? numberOf(rows[0][yi]) : null;
    if (v === null) return { kind: "note", note: NO_NUMERIC_NOTE };
    return done({ kind: "stat" as const, y, mark: { label: y, value: v, raw: rawOf(rows[0][yi]), row: 0 }, caption: caption(y), note: null });
  }

  const xi = labelColumn(columns, types, [yi]);
  const xIndex = xi >= 0 ? xi : columns.findIndex((c, i) => i !== yi);
  if (xIndex < 0) return { kind: "note", note: NO_NUMERIC_NOTE };
  const x = columns[xIndex];

  const marks: Mark[] = [];
  rows.forEach((r, i) => {
    const v = usable(i, yi) ? numberOf(r[yi]) : null;
    const labelOk = usable(i, xIndex);
    if (v === null || !labelOk) {
      if (v === null) excluded.add(key(i, y));
      if (!labelOk) excluded.add(key(i, x));
      return;
    }
    marks.push({ label: rawOf(r[xIndex]), value: v, raw: rawOf(r[yi]), row: i });
  });
  if (marks.length === 0) return { kind: "note", note: NO_NUMERIC_NOTE };

  const bars = (note: string | null) => {
    const sorted = [...marks].sort((a, b) => b.value - a.value || a.row - b.row);
    return done({ kind: "bar" as const, x, y, marks: sorted.slice(0, MAX_BARS), more: Math.max(0, sorted.length - MAX_BARS), caption: caption(y, x), note });
  };

  if (intent === "line") {
    const xt = types[xIndex] ?? "";
    const timed = marks.map((m) => ({ ...m, t: timeOf(rows[m.row][xIndex], xt) }));
    if (timed.some((m) => m.t === null)) return bars(NOT_TIME_NOTE);
    const sorted = (timed as (Mark & { t: number })[]).sort((a, b) => a.t - b.t);
    return done({ kind: "line" as const, x, y, marks: sorted, caption: caption(y, x), note: null });
  }
  if (intent === "donut") {
    if (marks.length > MAX_DONUT || marks.some((m) => m.value <= 0)) return bars(DONUT_NOTE);
    return done({ kind: "donut" as const, x, y, marks: [...marks].sort((a, b) => b.value - a.value), caption: caption(y, x), note: null });
  }
  return bars(intent === "map" ? NO_COORDS_NOTE : null);
}
