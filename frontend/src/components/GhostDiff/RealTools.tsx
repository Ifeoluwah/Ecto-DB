import type { Proof, RealToolClassId, RealToolResult, RealTools as RealToolsData } from "../../api";
import type { ProofState } from "../../lib/useProof";

/** Labels for the backend's difference classes (verifier/realtools.py CLASSES). */
export const CLASS_LABEL: Record<RealToolClassId, string> = {
  encoding: "encoding garbled",
  leading_zeros: "leading zeros lost",
  float: "precision drift",
  deleted: "deleted rows dropped",
  number_format: "numeric text reformatted",
  other: "other",
};

/** Short pill labels: "4,133 encoding", "91 leading zeros". */
const PILL_LABEL: Record<RealToolClassId, [string, string]> = {
  encoding: ["encoding", "encoding"],
  leading_zeros: ["leading zero", "leading zeros"],
  float: ["precision drift", "precision drift"],
  deleted: ["deleted row dropped", "deleted rows dropped"],
  number_format: ["number reformatted", "numbers reformatted"],
  other: ["other", "other"],
};

export const encodingLabel = (e: string) => (e.toLowerCase().replace(/[-_]/g, "") === "utf8" ? "UTF-8" : e);

const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;
const hex = (c: string) => c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0");

/** Plain text for tooltips: control characters as "[86]" (GDAL's latin-1 reading turns ’ into U+0092). */
export function visible(v: unknown): string {
  if (v === null || v === undefined) return "NULL";
  return String(v).replace(CONTROL, (c) => `[${hex(c)}]`);
}

/** A value split into printable text and control characters (by hex code). */
export function valueParts(v: unknown): { text?: string; hex?: string }[] {
  if (v === null || v === undefined) return [{ text: "NULL" }];
  const s = String(v);
  const parts: { text?: string; hex?: string }[] = [];
  let last = 0;
  for (const m of s.matchAll(CONTROL)) {
    if (m.index! > last) parts.push({ text: s.slice(last, m.index) });
    parts.push({ hex: hex(m[0]) });
    last = m.index! + 1;
  }
  if (last < s.length) parts.push({ text: s.slice(last) });
  return parts;
}

/** A value as shown on the page: non-printable characters become small boxed hex chips, e.g. [86]. */
export function Printable({ value }: { value: unknown }) {
  return (
    <>
      {valueParts(value).map((p, i) =>
        p.hex ? (
          <span
            key={i}
            data-testid="hex-chip"
            title={`control character U+00${p.hex}`}
            className="mx-px inline-flex h-[1.1em] items-center rounded-sm border border-current px-0.5 align-middle font-mono text-[0.6em] leading-none opacity-80"
          >
            {p.hex}
          </span>
        ) : (
          <span key={i}>{p.text}</span>
        ),
      )}
    </>
  );
}

const n = (x: number) => x.toLocaleString("en-US");

/** The error type and message from a failed tool's result: "UnicodeDecodeError" + the rest. */
export function splitError(t: Pick<RealToolResult, "error" | "error_type">): { type: string; message: string } {
  const error = t.error ?? "unknown error";
  const type = t.error_type ?? error.split(":")[0];
  const message = error.startsWith(`${type}:`) ? error.slice(type.length + 1).trim() : error;
  return { type, message };
}

/** Exact versions and settings for a tool, for its ⓘ tooltip. */
export function toolDetails(t: RealToolResult): string {
  return [
    t.version ?? "version unknown",
    `call: ${t.settings.call}`,
    `${t.settings_label}${t.settings.cpg_present ? " (with .cpg)" : " (no .cpg)"}`,
    t.encoding_used ? `encoding used: ${t.encoding_used}` : null,
    `run ${t.run_at}`,
  ]
    .filter(Boolean)
    .join("\n");
}

/** Lazarus's own row, from the re-checked verification (never assumed). */
export function lazarusStatus(state: ProofState | null, lazarusAltered: number | null) {
  if (!state || state.kind === "loading") return { tone: "pending" as const, count: "…", detail: "verifying…" };
  if (state.kind !== "ready") return { tone: "pending" as const, count: "Not checked", detail: state.message };
  const proof: Proof = state.proof;
  const failed = (proof.check_results ?? []).filter((c) => !c.passed);
  if (failed.length > 0 || !proof.all_match) {
    const names = failed.map((c) => c.name).join(", ") || "column proof";
    return { tone: "fail" as const, count: "Failed", detail: `verification failed: ${names}` };
  }
  if (lazarusAltered !== 0) return { tone: "pending" as const, count: "Not certified", detail: "no verified certificate yet" };
  return { tone: "pass" as const, count: "0 altered", detail: "verified ✓", title: "checksum + round trip" };
}

function Info({ text, label }: { text: string; label: string }) {
  return (
    <span
      tabIndex={0}
      role="img"
      aria-label={`${label} details: ${text.replace(/\n/g, "; ")}`}
      title={text}
      data-testid="tool-info"
      className="ml-1.5 inline-flex h-4 w-4 cursor-help items-center justify-center rounded-full border border-white/15 text-[10px] text-zinc-400 hover:text-bone"
    >
      i
    </span>
  );
}

/** Bar colours by damage class (palette only). Float64 conversions sit with number format, dropped rows with other. */
export const SEGMENT_TONE: Record<RealToolClassId, string> = {
  encoding: "bg-rose-400",
  leading_zeros: "bg-amber",
  number_format: "bg-amber-300",
  float: "bg-amber-300",
  deleted: "bg-zinc-500",
  other: "bg-zinc-500",
};

const LEGEND: { tone: string; label: string; title: string }[] = [
  { tone: "bg-rose-400", label: "encoding", title: "Text decoded with the wrong code page" },
  { tone: "bg-amber", label: "leading zeros", title: "Digit-only text read as integers" },
  { tone: "bg-amber-300", label: "number format", title: "Numbers reformatted or read as float64" },
  { tone: "bg-zinc-500", label: "other", title: "Other differences, and deleted rows dropped (each costs one value per field)" },
];

/** Values altered per class: a dropped deleted record costs one value per field, as in the tool's total. */
export function segmentsOf(t: RealToolResult, fields: number): { id: RealToolClassId; count: number; values: number }[] {
  return t.classes
    .filter((c) => c.count > 0)
    .map((c) => ({ id: c.id, count: c.count, values: c.id === "deleted" ? c.count * fields : c.count }));
}

function ToolRow({ t, worst, max, fields }: { t: RealToolResult; worst: boolean; max: number; fields: number }) {
  const ok = t.status === "ok" && t.total_altered !== null;
  const share = ok && max > 0 ? (t.total_altered! / max) * 100 : 0;
  const err = ok ? null : splitError(t);
  return (
    <tr className="border-t border-white/5" data-testid={`real-tool-${t.tool}`} data-worst={worst ? "true" : "false"} data-status={t.status}>
      <td className="whitespace-nowrap py-2.5 pl-4 pr-3 align-middle text-sm text-bone">
        {t.name}
        <Info text={toolDetails(t)} label={t.name} />
      </td>
      <td className="py-2.5 pr-3 align-middle">
        <div className="flex flex-wrap gap-1" data-testid="tool-pills">
          {ok
            ? t.classes
                .filter((c) => c.count > 0)
                .map((c) => (
                  <span
                    key={c.id}
                    data-testid={`pill-${c.id}`}
                    title={c.title}
                    className="rounded-full border border-white/10 bg-white/[0.03] px-2 py-0.5 font-mono text-[11px] tabular-nums text-zinc-300"
                  >
                    {n(c.count)} {PILL_LABEL[c.id][c.count === 1 ? 0 : 1]}
                  </span>
                ))
            : err && (
                <span
                  data-testid="tool-error"
                  title={t.error ?? undefined}
                  className="max-w-[28rem] truncate rounded-full border border-blood/40 bg-blood/10 px-2 py-0.5 font-mono text-[11px] text-blood"
                >
                  {err.type}
                </span>
              )}
        </div>
      </td>
      <td className="w-40 py-2.5 pr-3 align-middle">
        {ok ? (
          <div className="h-1.5 w-full rounded-full bg-white/[0.04]">
            {/* One bar per tool, as long as its share of the worst tool, split by damage class. */}
            <div
              data-testid="tool-bar"
              data-share={share.toFixed(2)}
              data-worst={worst ? "true" : "false"}
              className="chart-grow flex h-1.5 overflow-hidden rounded-full"
              style={{ width: `${share}%` }}
            >
              {segmentsOf(t, fields).map((s) => (
                <div
                  key={s.id}
                  data-testid={`segment-${s.id}`}
                  data-values={s.values}
                  title={
                    s.id === "deleted"
                      ? `${n(s.count)} deleted ${s.count === 1 ? "row" : "rows"} dropped (${n(s.values)} values)`
                      : `${n(s.count)} ${PILL_LABEL[s.id][s.count === 1 ? 0 : 1]}`
                  }
                  className={`h-full ${SEGMENT_TONE[s.id]}`}
                  style={{ width: `${(s.values / t.total_altered!) * 100}%` }}
                />
              ))}
            </div>
          </div>
        ) : (
          <div
            data-testid="tool-bar"
            data-share="failed"
            className="flex h-4 items-center justify-center rounded border border-dashed border-blood/60 font-mono text-[10px] uppercase tracking-wider text-blood"
          >
            failed
          </div>
        )}
      </td>
      <td className="whitespace-nowrap py-2.5 pr-4 text-right align-middle font-mono text-sm tabular-nums" data-testid="tool-total">
        {ok ? <span className={t.total_altered! > 0 ? "text-rose-300" : "text-ghost"}>{n(t.total_altered!)} altered</span> : <span className="text-blood">Failed</span>}
      </td>
    </tr>
  );
}

function LazarusRow({ status }: { status: ReturnType<typeof lazarusStatus> }) {
  const tone = status.tone === "pass" ? "text-ghost" : status.tone === "fail" ? "text-blood" : "text-zinc-400";
  return (
    <tr className="border-t border-white/5 bg-emerald-500/[0.06]" data-testid="lazarus-row" data-state={status.tone}>
      <td className="whitespace-nowrap py-2.5 pl-4 pr-3 text-sm font-medium text-bone">Lazarus DB</td>
      <td className={`py-2.5 pr-3 text-xs ${tone}`} data-testid="lazarus-detail" title={"title" in status ? status.title : undefined}>
        {status.detail}
      </td>
      <td className="w-40 py-2.5 pr-3">
        <div className={`h-px w-full ${status.tone === "fail" ? "bg-blood/70" : "bg-emerald-400/70"}`} />
      </td>
      <td className={`whitespace-nowrap py-2.5 pr-4 text-right font-mono text-sm tabular-nums ${tone}`} data-testid="lazarus-count">
        {status.count}
      </td>
    </tr>
  );
}

function SampleDiff({ data }: { data: RealToolsData }) {
  const ex = data.proof?.example;
  if (!data.proof || !ex) return null;
  const tool = data.tools.find((t) => t.tool === data.proof!.tool);
  return (
    <div className="relative grid overflow-hidden rounded-lg border border-white/[0.06] bg-well sm:grid-cols-2" data-testid="proof-bar">
      <div className="min-w-0 bg-rose-500/[0.06] px-4 py-3">
        <p className="flex items-center gap-1.5 text-[11px] uppercase tracking-wider text-zinc-400" data-testid="tool-side">
          <span className="h-1.5 w-1.5 rounded-full bg-rose-400" aria-hidden="true" />
          {data.proof.name}
          {tool?.encoding_used ? ` · ${tool.encoding_used}` : ""}
        </p>
        <p className="mt-1 truncate font-mono text-base text-rose-300" data-testid="tool-value" title={visible(ex.tool)}>
          <Printable value={ex.tool} />
        </p>
      </div>
      <div className="min-w-0 border-t border-white/[0.06] bg-emerald-500/[0.06] px-4 py-3 sm:border-l sm:border-t-0">
        <p className="flex items-center gap-1.5 text-[11px] uppercase tracking-wider text-zinc-400" data-testid="lazarus-side">
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" aria-hidden="true" />
          Lazarus · {encodingLabel(data.lazarus_encoding)} · row {n(ex.row)}
          {ex.column ? ` · ${ex.column.toUpperCase()}` : ""}
        </p>
        <p className="mt-1 truncate font-mono text-base text-ghost" data-testid="lazarus-value" title={visible(ex.lazarus)}>
          <Printable value={ex.lazarus} />
        </p>
      </div>
      <span
        aria-hidden="true"
        className="absolute left-1/2 top-1/2 hidden h-6 w-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-white/10 bg-panel text-xs text-zinc-400 sm:flex"
      >
        →
      </span>
    </div>
  );
}

/**
 * The Ghost Diff hero: what standard tools did to this file with default
 * settings, against Lazarus. Every number, version, error and sample comes
 * from the backend's real-tool results and the re-checked verification.
 */
/** The card eyebrow: "Benchmark · default settings · no .cpg", from the settings the tools actually ran with. */
export function eyebrow(data: RealToolsData): string {
  const ran = data.tools.filter((t) => t.settings);
  const withCpg = ran.length > 0 && ran.every((t) => t.settings.cpg_present);
  return `Benchmark · default settings · ${withCpg ? "with .cpg" : "no .cpg"}`;
}

/** "Standard tools altered N values." from the worst tool that ran (N is the most any one tool altered). */
export function toolsHeadline(data: RealToolsData, fallback: string): string {
  const ran = data.tools.filter((t) => t.status === "ok" && t.total_altered !== null);
  if (ran.length === 0) return fallback; // no tool could read the file: the backend says so
  const worst = Math.max(...ran.map((t) => t.total_altered!));
  return worst === 0 ? "Standard tools read this file correctly." : `Standard tools altered ${n(worst)} ${worst === 1 ? "value" : "values"}.`;
}

const compact = (x: number) => new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(x);

export function RealToolsHero({ data, verification = null }: { data: RealToolsData; verification?: ProofState | null }) {
  const [backendTools, backendLazarus] = data.headline_parts ?? [data.headline, ""];
  const tools = toolsHeadline(data, backendTools);
  const lazarus = data.lazarus_altered === 0 ? "Lazarus: 0." : backendLazarus;
  const cells = data.records * data.fields;
  const max = Math.max(0, ...data.tools.filter((t) => t.status === "ok").map((t) => t.total_altered ?? 0));
  const status = lazarusStatus(verification, data.lazarus_altered);
  return (
    <section aria-labelledby="real-tools-heading" className="panel space-y-4 p-5" data-testid="real-tools">
      <div className="flex items-start justify-between gap-3">
        <p className="label-caps" title={data.method} data-testid="real-eyebrow">
          {eyebrow(data)}
        </p>
        <span
          className="shrink-0 rounded border border-white/10 bg-white/[0.03] px-1.5 py-px font-mono text-[11px] tabular-nums text-zinc-400"
          data-testid="cells-compared"
          title={`${n(cells)} cells: ${n(data.records)} records × ${n(data.fields)} fields, compared with Lazarus cell by cell`}
        >
          {compact(cells)} cells compared
        </span>
      </div>
      <div>
        <h2
          id="real-tools-heading"
          className="text-2xl font-medium leading-snug tracking-tight"
          data-testid="real-headline"
        >
          <span className="text-bone">{tools}</span>{" "}
          <span className={data.lazarus_altered === 0 ? "text-ghost" : "text-zinc-400"} data-testid="real-headline-lazarus">
            {lazarus}
          </span>
        </h2>
      </div>
      <div className="overflow-x-auto rounded-lg border border-white/[0.06] bg-well">
        <table className="w-full border-collapse" aria-label="Tools compared with Lazarus">
          <thead>
            <tr className="text-left text-[11px] uppercase tracking-wider text-zinc-400">
              <th scope="col" className="py-2 pl-4 pr-3 font-medium">Tool</th>
              <th scope="col" className="py-2 pr-3 font-medium">What changed</th>
              <th scope="col" className="py-2 pr-3 font-medium">
                <span className="sr-only">Share of the worst tool</span>
              </th>
              <th scope="col" className="py-2 pr-4 text-right font-medium">
                Values
                <span className="ml-2 inline-flex items-center gap-2 align-middle normal-case tracking-normal" data-testid="bar-legend">
                  {LEGEND.map((l) => (
                    <span key={l.label} title={l.title} className="inline-flex items-center gap-1 text-[10px] text-zinc-400">
                      <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-sm ${l.tone}`} />
                      {l.label}
                    </span>
                  ))}
                </span>
              </th>
            </tr>
          </thead>
          <tbody>
            {data.tools.map((t) => (
              <ToolRow key={t.tool} t={t} worst={t.tool === data.worst_tool && (t.total_altered ?? 0) > 0} max={max} fields={data.fields} />
            ))}
            <LazarusRow status={status} />
          </tbody>
        </table>
      </div>
      <SampleDiff data={data} />
    </section>
  );
}
