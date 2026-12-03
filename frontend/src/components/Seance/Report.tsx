import { Fragment, useState, type ReactNode } from "react";
import type { ChartPlan } from "../../lib/chart";
import {
  excludedNote,
  statCell,
  SUMMARY_LABEL,
  toMarkdown,
  type ChainNode,
  type ChainState,
  type Report as ReportData,
} from "../../lib/report";
import { CopyButton } from "../CopyButton";
import { Chart } from "./Chart";

function Section({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="space-y-2">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-[11px] font-medium uppercase tracking-wider text-zinc-400">{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

/** Stat tiles: compact values, exact on hover. */
function Tiles({ tiles }: { tiles: ReportData["tiles"] }) {
  return (
    <div className={`grid gap-2 ${tiles.length >= 4 ? "sm:grid-cols-4" : tiles.length === 3 ? "sm:grid-cols-3" : "sm:grid-cols-2"}`} data-testid="report-tiles">
      {tiles.map((t) => (
        <div key={t.id} className="well min-w-0 px-3 py-2.5" data-testid={`tile-${t.id}`} title={t.exact}>
          <p className="truncate text-xs text-zinc-400">
            {t.label}
            {t.detail && (
              <>
                {" · "}
                <span className="text-zinc-300" data-testid={`tile-${t.id}-label`}>{t.detail}</span>
              </>
            )}
          </p>
          <p className="mt-0.5 truncate font-mono text-xl tabular-nums text-zinc-100" data-testid={`tile-${t.id}-value`} data-exact={t.exact}>
            {t.value}
          </p>
        </div>
      ))}
    </div>
  );
}

const MARK: Record<ChainState, { glyph: string; tone: string; ring: string }> = {
  pass: { glyph: "✓", tone: "text-emerald-300", ring: "border-emerald-500/30 bg-emerald-500/10" },
  fail: { glyph: "✕", tone: "text-rose-300", ring: "border-rose-500/30 bg-rose-500/10" },
  warn: { glyph: "!", tone: "text-amber", ring: "border-amber/30 bg-amber/10" },
};

/** The proof chain: connected nodes, each expanding to its full details. Stacks on narrow screens. */
function ProofChain({ nodes }: { nodes: ChainNode[] }) {
  const [open, setOpen] = useState<ChainNode["id"] | null>(null);
  const current = nodes.find((n) => n.id === open) ?? null;
  return (
    <div className="space-y-2" data-testid="proof-chain">
      <ol className="flex flex-col gap-1 sm:flex-row sm:items-stretch sm:gap-0">
        {nodes.map((n, i) => {
          const m = MARK[n.state];
          const selected = n.id === open;
          return (
            <Fragment key={n.id}>
              {i > 0 && (
                <li aria-hidden="true" className="flex shrink-0 items-center justify-center text-zinc-600 sm:w-5">
                  <span className="h-3 w-px bg-white/10 sm:h-px sm:w-full" />
                </li>
              )}
              <li className="min-w-0 sm:flex-1">
                <button
                  type="button"
                  aria-expanded={selected}
                  aria-controls="proof-chain-details"
                  onClick={() => setOpen(selected ? null : n.id)}
                  data-testid={`chain-${n.id}`}
                  data-state={n.state}
                  className={`flex h-full w-full min-w-0 items-center gap-2 rounded-md border px-2.5 py-2 text-left ${
                    selected ? "border-white/15 bg-white/[0.06] shadow-[inset_2px_0_0_0_rgba(110,231,183,0.8)]" : "border-white/[0.06] bg-well hover:bg-white/[0.03]"
                  }`}
                >
                  <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border text-[11px] ${m.ring} ${m.tone}`} aria-label={n.state}>
                    {m.glyph}
                  </span>
                  <span className="min-w-0">
                    <span className="block text-[11px] uppercase tracking-wider text-zinc-400">{n.title}</span>
                    <span className="block truncate font-mono text-xs tabular-nums text-zinc-100" title={n.value}>
                      {n.value}
                    </span>
                  </span>
                </button>
              </li>
            </Fragment>
          );
        })}
      </ol>
      {current && (
        <dl id="proof-chain-details" className="well px-3" data-testid="chain-details" data-node={current.id}>
          {current.details.map((d, i) => (
            <div key={`${d.label}-${i}`} className="flex min-h-8 items-baseline justify-between gap-4 border-t border-white/5 py-1.5 first:border-t-0">
              <dt className="shrink-0 text-xs text-zinc-400">{d.label}</dt>
              <dd className={`flex min-w-0 items-baseline gap-2 text-right text-xs text-zinc-100 ${d.mono ? "font-mono tabular-nums" : ""}`}>
                <span className="min-w-0 whitespace-pre-wrap break-all">{d.value}</span>
                {d.copy && d.value && <CopyButton text={d.value} label={`Copy ${d.label}`} className="shrink-0" />}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

/** Report view: a one-page brief from the returned rows and the real records. */
export function Report({ report, plan, question }: { report: ReportData; plan: ChartPlan; question?: string }) {
  const [statsOpen, setStatsOpen] = useState(false);
  const note = excludedNote(report);
  const download = () => {
    const blob = new Blob([toMarkdown(report, question)], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const seq = report.chain.find((n) => n.id === "audit")?.value.match(/#(\d+)/)?.[1];
    a.href = url;
    a.download = `seance-report${seq ? `-${seq}` : ""}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <div className="space-y-5" data-testid="seance-report">
      <Tiles tiles={report.tiles} />

      <Section
        title={SUMMARY_LABEL.charAt(0).toUpperCase() + SUMMARY_LABEL.slice(1)}
        aside={
          <button
            type="button"
            onClick={download}
            className="rounded-md border border-white/10 px-2.5 py-1 text-xs text-zinc-300 hover:border-white/20 hover:text-bone"
          >
            Download report (.md)
          </button>
        }
      >
        <p className="text-sm text-zinc-100" data-testid="report-summary">
          {report.summary}
        </p>
      </Section>

      {plan.kind !== "none" && plan.kind !== "note" && (
        <Section title="Chart">
          <Chart plan={plan} />
        </Section>
      )}

      <section>
        <button
          type="button"
          aria-expanded={statsOpen}
          aria-controls="report-all-stats"
          onClick={() => setStatsOpen((o) => !o)}
          className="text-[11px] font-medium uppercase tracking-wider text-zinc-400 hover:text-bone"
        >
          All column stats {statsOpen ? "▴" : "▾"}
        </button>
        {statsOpen && (
          <div id="report-all-stats" className="mt-2 space-y-2">
            {report.stats.length > 0 ? (
              <div className="well overflow-x-auto">
                <table className="w-full border-collapse text-xs" data-testid="report-stats">
                  <thead>
                    <tr className="text-left text-[11px] uppercase tracking-wider text-zinc-400">
                      {["Column", "Values", "Min", "Max", "Sum", "Mean"].map((h, i) => (
                        <th key={h} scope="col" className={`px-3 py-1.5 font-medium ${i ? "text-right" : ""}`}>
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {report.stats.map((s) => (
                      <tr key={s.column} className="h-8 border-t border-white/5" data-testid={`stat-${s.column}`}>
                        <td className="px-3 font-mono text-zinc-100">{s.column}</td>
                        <td className="px-3 text-right font-mono tabular-nums text-zinc-100">{s.count.toLocaleString("en-US")}</td>
                        {(["min", "max", "sum", "mean"] as const).map((k) => {
                          const c = statCell(s[k]);
                          return (
                            <td key={k} className="px-3 text-right font-mono tabular-nums text-zinc-100" title={c.exact} data-testid={`stat-${s.column}-${k}`} data-exact={s[k] ?? ""}>
                              {c.short}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-xs text-zinc-400">No numeric columns in these rows.</p>
            )}
          </div>
        )}
        {note && (
          <p className="mt-2 text-xs text-amber" data-testid="report-excluded">
            {note}
          </p>
        )}
      </section>

      <Section title="Proof chain">
        <ProofChain nodes={report.chain} />
      </Section>
    </div>
  );
}
