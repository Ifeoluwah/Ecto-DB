// The Séance Report (pure, tested): a one-page brief built only from the
// returned rows, the backend's exact stats, schema metadata (column names and
// types, documented units) and the real resurrection, certificate and audit
// records. No outside knowledge and no model-written numbers.
import type { ColumnStat, SeanceResult, TableProvenance } from "../api";
import { compact, numberOf, NUMERIC_TYPES, labelColumn, type ChartPlan } from "./chart";
import { engineLabel, engineTitle } from "./engine";
import { unitOf } from "./units";

export const SUMMARY_LABEL = "summary of results";

export type Tile = { id: "rows" | "max" | "total" | "min"; label: string; value: string; exact: string; detail: string | null };
export type ChainState = "pass" | "fail" | "warn";
export type ChainNode = {
  id: "source" | "certificate" | "rings" | "engine" | "audit";
  title: string;
  value: string;
  state: ChainState;
  details: { label: string; value: string; mono?: boolean; copy?: boolean }[];
};
export type BarLine = { label: string; value: number; raw: string };

export type Report = {
  summary: string;
  tiles: Tile[];
  rowCount: number;
  truncated: boolean;
  stats: ColumnStat[];
  excluded: { redacted: number; flagged: number; empty: number };
  chartCaption: string | null;
  bars: BarLine[]; // the chart's marks as a text bar list, for the Markdown
  chain: ChainNode[];
  sql: string;
  executedAt: string;
};

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
const withUnit = (text: string, unit: string | null) => (unit ? `${text} ${unit}` : text);

/** Readable local time for an ISO timestamp (the ISO value stays in the hover title). */
export const localTime = (iso: string) => (iso ? new Date(iso).toLocaleString() : "unknown");

export function certificateText(p: TableProvenance): string {
  const c = p.certificate;
  if (!c) return "no certificate for this table";
  if (c.verified) return `verified · certificate #${c.seq}${c.records !== null ? ` · ${plural(c.records, "record")}` : ""}`;
  const why = [
    c.round_trip_verified ? null : "round trip not verified",
    c.records_match ? null : "record counts differ",
    c.same_source ? null : "issued for a different source file",
  ].filter(Boolean);
  return `not verified · certificate #${c.seq} (${why.join(", ")})`;
}

type Extreme = { label: string | null; value: number; raw: string };
export type Metric = { column: string; unit: string | null; max: Extreme | null; min: Extreme | null; total: string | null };

/**
 * The main numeric column: the chart's y when one applies, otherwise the first
 * numeric column with values. Its largest and smallest values come from the rows,
 * with their labels; cells the chart or stats leave out are skipped.
 */
export function mainMetric(result: SeanceResult, plan: ChartPlan): Metric | null {
  const { columns, rows } = result;
  const types = result.column_types ?? [];
  const stats = result.column_stats ?? [];
  const planned = plan.kind === "bar" || plan.kind === "donut" || plan.kind === "line" || plan.kind === "stat" ? plan.y : null;
  const column = planned ?? stats.find((s) => s.count > 0)?.column ?? null;
  if (!column) return null;
  const yi = columns.indexOf(column);
  if (yi < 0 || !NUMERIC_TYPES.has(types[yi])) return null;
  const xi = plan.kind === "bar" || plan.kind === "donut" || plan.kind === "line" ? columns.indexOf(plan.x) : labelColumn(columns, types, [yi]);
  const flagged = new Set(result.flagged_cells.map((f) => `${f.row_index}:${f.column}`));
  const excluded = plan.kind !== "none" && plan.kind !== "note" ? plan.excluded : new Set<string>();
  let max: Extreme | null = null;
  let min: Extreme | null = null;
  rows.forEach((r, i) => {
    if (flagged.has(`${i}:${column}`) || excluded.has(`${i}:${column}`)) return;
    const v = numberOf(r[yi]);
    if (v === null) return;
    const label = xi >= 0 && !excluded.has(`${i}:${columns[xi]}`) && !flagged.has(`${i}:${columns[xi]}`) ? String(r[xi]) : null;
    const e = { label, value: v, raw: String(r[yi]) };
    if (!max || v > max.value) max = e;
    if (!min || v < min.value) min = e;
  });
  return { column, unit: unitOf(column), max, min, total: stats.find((s) => s.column === column)?.sum ?? null };
}

export function tiles(result: SeanceResult, m: Metric | null): Tile[] {
  const out: Tile[] = [{
    id: "rows", label: "Rows", value: result.row_count.toLocaleString("en-US"),
    exact: result.truncated ? `${result.row_count} (first 200, Ring 2 limit)` : String(result.row_count),
    detail: result.truncated ? "first 200 (Ring 2 limit)" : null,
  }];
  if (!m || !m.max) return out;
  const fmt = (v: number) => withUnit(compact(v), m.unit);
  out.push({ id: "max", label: "Largest", value: fmt(m.max.value), exact: withUnit(m.max.raw, m.unit), detail: m.max.label });
  if (m.total !== null && result.row_count > 1) {
    out.push({ id: "total", label: `Total ${m.column}`, value: fmt(Number(m.total)), exact: withUnit(m.total, m.unit), detail: null });
  }
  if (m.min && result.row_count > 1 && m.min.label !== null) {
    out.push({ id: "min", label: "Smallest", value: fmt(m.min.value), exact: withUnit(m.min.raw, m.unit), detail: m.min.label });
  }
  return out;
}

/** One or two sentences: the rows and source, then the top label, its value and the spread. */
export function summarise(result: SeanceResult, m: Metric | null): string {
  const files = (result.provenance ?? []).map((p) => p.source_filename ?? p.table);
  const from = files.length ? ` from ${files.join(" and ")}` : "";
  const rows = result.truncated
    ? `The first ${plural(result.row_count, "row")}${from} (Ring 2 limit).`
    : `${plural(result.row_count, "row")}${from}.`;
  if (!m || !m.max) return rows;
  const fmt = (v: number) => withUnit(compact(v), m.unit);
  const top = m.max.label ? `${m.max.label} has the largest ${m.column}: ${fmt(m.max.value)}` : `The largest ${m.column} is ${fmt(m.max.value)}`;
  if (!m.min || m.min === m.max || result.row_count < 2) return `${rows} ${top}.`;
  const low = m.min.label ? `${m.min.label}, ${fmt(m.min.value)}` : fmt(m.min.value);
  if (m.min.value > 0) {
    const ratio = m.max.value / m.min.value;
    return `${rows} ${top}, ${ratio.toLocaleString("en-US", { maximumFractionDigits: 1 })}× the smallest (${low}).`;
  }
  return `${rows} ${top}; the smallest is ${low}.`;
}

function chain(result: SeanceResult): ChainNode[] {
  const prov = result.provenance ?? [];
  const sources = prov.map((p) => p.source_filename ?? p.table).join(", ") || "unknown";
  const firstSha = prov.find((p) => p.source_sha256)?.source_sha256 ?? null;
  const certs = prov.map((p) => p.certificate);
  const certOk = certs.length > 0 && certs.every((c) => c?.verified);
  const certMissing = certs.some((c) => c === null);
  const passed = result.rings.filter((r) => r.passed === true).length;
  const ringsOk = passed === result.rings.length && result.rings.length > 0;
  const flagged = result.flagged_cells.length;
  return [
    {
      id: "source", title: "Source file", value: firstSha ? `${firstSha.slice(0, 12)}…` : "unknown",
      state: firstSha ? "pass" : "warn",
      details: prov.flatMap((p) => [
        { label: "File", value: p.source_filename ?? "unknown" },
        { label: "Table", value: p.table, mono: true },
        { label: "SHA-256", value: p.source_sha256 ?? "unknown", mono: true, copy: !!p.source_sha256 },
      ]).concat(prov.length ? [] : [{ label: "File", value: sources }]),
    },
    {
      id: "certificate", title: "Certificate",
      value: certs.length === 1 && certs[0] ? `#${certs[0].seq} ${certs[0].verified ? "verified" : "not verified"}` : certMissing ? "none" : certOk ? "verified" : "not verified",
      state: certOk ? "pass" : certMissing ? "warn" : "fail",
      details: prov.flatMap((p) => [
        { label: p.table, value: certificateText(p) },
        ...(p.certificate ? [{ label: "Issued", value: localTime(p.certificate.issued_at) }] : []),
      ]),
    },
    {
      id: "rings", title: "Rings", value: `${passed}/${result.rings.length} passed${flagged ? ` · ${flagged} flagged` : ""}`,
      state: !ringsOk ? "fail" : flagged ? "warn" : "pass",
      details: result.rings.map((r) => ({
        label: r.name, value: `${r.passed === true ? "passed" : r.passed === false ? "blocked" : "not reached"}: ${r.detail}`,
      })),
    },
    {
      id: "engine", title: "Engine", value: engineLabel(result), state: "pass",
      details: [{ label: "Why", value: engineTitle(result) }, { label: "SQL", value: result.sql ?? "", mono: true, copy: true }],
    },
    {
      id: "audit", title: "Audit",
      value: result.audit_seq !== null && result.audit_seq !== undefined
        ? `#${result.audit_seq} · ${result.chain_intact ? "chain intact" : result.chain_intact === false ? "chain broken" : "not checked"}`
        : "no entry",
      state: result.chain_intact ? "pass" : "fail",
      details: [
        { label: "Entry", value: result.audit_seq !== null && result.audit_seq !== undefined ? `#${result.audit_seq}` : "none" },
        { label: "Chain", value: result.chain_intact ? "intact (hash-based verification, checked now)" : result.chain_intact === false ? `broken at #${result.first_broken_seq}` : "not checked" },
        { label: "Run at", value: localTime(result.executed_at ?? "") },
      ],
    },
  ];
}

export function buildReport(result: SeanceResult, plan: ChartPlan): Report {
  const stats = result.column_stats ?? [];
  const m = mainMetric(result, plan);
  const charted = plan.kind !== "none" && plan.kind !== "note";
  const bars: BarLine[] =
    plan.kind === "bar" || plan.kind === "donut" || plan.kind === "line"
      ? plan.marks.map((mk) => ({ label: mk.label, value: mk.value, raw: mk.raw }))
      : plan.kind === "stat" ? [{ label: plan.y, value: plan.mark.value, raw: plan.mark.raw }] : [];
  return {
    summary: summarise(result, m),
    tiles: tiles(result, m),
    rowCount: result.row_count,
    truncated: result.truncated,
    stats,
    excluded: { redacted: result.redacted_cells ?? 0, flagged: result.flagged_cells.length, empty: stats.reduce((n, s) => n + s.nulls, 0) },
    chartCaption: charted ? plan.caption : null,
    bars,
    chain: chain(result),
    sql: result.sql ?? "",
    executedAt: result.executed_at ?? "",
  };
}

/** Compact value with the exact one for the hover title. */
export const statCell = (v: string | null) => (v === null ? { short: "—", exact: "no values" } : { short: compact(Number(v)), exact: v });

export function excludedNote(r: Report): string | null {
  const parts = [
    r.excluded.redacted ? plural(r.excluded.redacted, "redacted cell") : null,
    r.excluded.flagged ? plural(r.excluded.flagged, "flagged cell") : null,
    r.excluded.empty ? plural(r.excluded.empty, "empty numeric cell") : null,
  ].filter(Boolean);
  return parts.length ? `Left out of the stats: ${parts.join(", ")}.` : null;
}

const STATE_MARK: Record<ChainState, string> = { pass: "✓", fail: "✕", warn: "!" };

/** A text bar list: one line per mark, bar length proportional to the largest. */
export function barList(bars: BarLine[], width = 24): string[] {
  const max = Math.max(...bars.map((b) => Math.abs(b.value)), 0);
  const pad = Math.max(...bars.map((b) => b.label.length), 0);
  return bars.map((b) => {
    const n = max > 0 ? Math.max(1, Math.round((Math.abs(b.value) / max) * width)) : 0;
    return `${b.label.padEnd(pad)}  ${"█".repeat(n)} ${b.raw}`;
  });
}

/** The Report as Markdown: the same content as the view, exact numbers throughout. */
export function toMarkdown(r: Report, question?: string): string {
  const lines: string[] = ["# Séance report", ""];
  if (question) lines.push(`**Question:** ${question}`, "");
  lines.push(`## Summary (${SUMMARY_LABEL})`, "", r.summary, "");
  lines.push("## Key numbers", "");
  for (const t of r.tiles) lines.push(`- ${t.label}${t.detail ? ` · ${t.detail}` : ""}: ${t.exact}`);
  if (r.chartCaption) {
    lines.push("", "## Chart", "", r.chartCaption, "", "```text", ...barList(r.bars), "```");
  }
  lines.push("", "## Proof chain", "");
  for (const n of r.chain) {
    lines.push(`- ${STATE_MARK[n.state]} **${n.title}:** ${n.value}`);
    for (const d of n.details) lines.push(`  - ${d.label}: ${d.value.includes("\n") ? d.value.replace(/\n/g, " ") : d.value}`);
  }
  lines.push("", "## All column stats", "");
  if (r.stats.length) {
    lines.push("| Column | Values | Min | Max | Sum | Mean |", "|---|---:|---:|---:|---:|---:|");
    for (const s of r.stats) lines.push(`| ${s.column} | ${s.count} | ${s.min ?? "—"} | ${s.max ?? "—"} | ${s.sum ?? "—"} | ${s.mean ?? "—"} |`);
  } else {
    lines.push("No numeric columns.");
  }
  const note = excludedNote(r);
  if (note) lines.push("", note);
  lines.push("", "## SQL", "", "```sql", r.sql, "```", "", `Run at: ${r.executedAt}`, "");
  return lines.join("\n");
}
