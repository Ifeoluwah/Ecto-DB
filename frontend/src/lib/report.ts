// The Séance Report (pure, tested): a summary of results, key stats, provenance
// and the same content as Markdown. Built only from the returned rows, the
// backend's exact stats and the real resurrection/certificate/audit records.
// No outside knowledge, and no model-written numbers.
import type { ColumnStat, SeanceResult, TableProvenance } from "../api";
import type { ChartPlan } from "./chart";
import { compact } from "./chart";
import { engineLabel, engineTitle } from "./engine";

export const SUMMARY_LABEL = "summary of results";

export type Report = {
  summary: string;
  rowCount: number;
  truncated: boolean;
  stats: ColumnStat[];
  excluded: { redacted: number; flagged: number; empty: number };
  chartCaption: string | null;
  sources: { label: string; sha: string | null; shortSha: string | null; certificate: string; verified: boolean }[];
  rings: string[];
  engine: string;
  engineReason: string;
  audit: string;
  sql: string;
  executedAt: string;
};

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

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

/** One or two sentences, from the rows, the plan's marks and the table metadata only. */
export function summarise(result: SeanceResult, plan: ChartPlan): string {
  const files = (result.provenance ?? []).map((p) => p.source_filename ?? p.table);
  const from = files.length ? ` from ${files.join(" and ")}` : "";
  const rows = result.truncated
    ? `The first ${plural(result.row_count, "row")}${from} (Ring 2 limit).`
    : `${plural(result.row_count, "row")}${from}.`;
  if ((plan.kind === "bar" || plan.kind === "donut") && plan.marks.length > 1) {
    const hi = plan.marks[0];
    const lo = plan.marks[plan.marks.length - 1];
    return `${rows} Highest ${plan.y}: ${hi.raw} (${plan.x} ${hi.label}); lowest shown: ${lo.raw} (${plan.x} ${lo.label}).`;
  }
  if (plan.kind === "line" && plan.marks.length > 1) {
    const a = plan.marks[0];
    const b = plan.marks[plan.marks.length - 1];
    return `${rows} ${plan.y} goes from ${a.raw} (${a.label}) to ${b.raw} (${b.label}).`;
  }
  if (plan.kind === "stat") return `${rows} ${plan.y}: ${plan.mark.raw}.`;
  const first = (result.column_stats ?? []).find((s) => s.count > 0);
  if (first) return `${rows} ${first.column} ranges from ${first.min} to ${first.max} across ${plural(first.count, "value")}.`;
  return rows;
}

export function buildReport(result: SeanceResult, plan: ChartPlan): Report {
  const stats = result.column_stats ?? [];
  const flagged = result.flagged_cells.length;
  const empty = stats.reduce((n, s) => n + s.nulls, 0);
  const chartCaption = plan.kind !== "none" && plan.kind !== "note" ? plan.caption : null;
  return {
    summary: summarise(result, plan),
    rowCount: result.row_count,
    truncated: result.truncated,
    stats,
    excluded: { redacted: result.redacted_cells ?? 0, flagged, empty },
    chartCaption,
    sources: (result.provenance ?? []).map((p) => ({
      label: p.source_filename ? `${p.source_filename} → ${p.table}` : p.table,
      sha: p.source_sha256,
      shortSha: p.source_sha256 ? p.source_sha256.slice(0, 12) : null,
      certificate: certificateText(p),
      verified: p.certificate?.verified ?? false,
    })),
    rings: result.rings.map((r) => `${r.name}: ${r.passed === true ? "passed" : r.passed === false ? "blocked" : "not reached"}`),
    engine: engineLabel(result),
    engineReason: engineTitle(result),
    audit:
      result.audit_seq !== null && result.audit_seq !== undefined
        ? `audit #${result.audit_seq} · ${
            result.chain_intact === false ? `chain broken at #${result.first_broken_seq}` : result.chain_intact ? "chain intact ✓" : "chain not checked"
          }`
        : "no audit entry",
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

/** The Report as Markdown: the same values as the view, exact numbers throughout. */
export function toMarkdown(r: Report, question?: string): string {
  const lines: string[] = ["# Séance report", ""];
  if (question) lines.push(`**Question:** ${question}`, "");
  lines.push(`## Summary (${SUMMARY_LABEL})`, "", r.summary, "");
  lines.push("## Key stats", "", `- Rows: ${r.rowCount.toLocaleString("en-US")}${r.truncated ? " (first 200, Ring 2 limit)" : ""}`);
  if (r.stats.length) {
    lines.push("", "| Column | Values | Min | Max | Sum | Mean |", "|---|---:|---:|---:|---:|---:|");
    for (const s of r.stats) lines.push(`| ${s.column} | ${s.count} | ${s.min ?? "—"} | ${s.max ?? "—"} | ${s.sum ?? "—"} | ${s.mean ?? "—"} |`);
  }
  const note = excludedNote(r);
  if (note) lines.push("", note);
  if (r.chartCaption) lines.push("", "## Chart", "", r.chartCaption);
  lines.push("", "## Provenance", "");
  for (const s of r.sources) lines.push(`- Source: ${s.label} · SHA-256 ${s.sha ?? "unknown"} · ${s.certificate}`);
  for (const ring of r.rings) lines.push(`- ${ring}`);
  lines.push(`- Engine: ${r.engine} (${r.engineReason})`, `- ${r.audit}`, `- Run at: ${r.executedAt}`, "", "```sql", r.sql, "```", "");
  return lines.join("\n");
}
