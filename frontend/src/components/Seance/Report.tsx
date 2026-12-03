import type { ChartPlan } from "../../lib/chart";
import { excludedNote, statCell, SUMMARY_LABEL, toMarkdown, type Report as ReportData } from "../../lib/report";
import { CopyButton } from "../CopyButton";
import { Chart } from "./Chart";

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="text-[11px] font-medium uppercase tracking-wider text-zinc-400">{title}</h3>
      {children}
    </section>
  );
}

function Row({ label, children, testId }: { label: string; children: React.ReactNode; testId?: string }) {
  return (
    <div className="flex min-h-8 items-baseline justify-between gap-4 border-t border-white/5 py-1.5 first:border-t-0">
      <dt className="shrink-0 text-xs text-zinc-400">{label}</dt>
      <dd className="min-w-0 text-right font-mono text-xs tabular-nums text-zinc-100" data-testid={testId}>
        {children}
      </dd>
    </div>
  );
}

/** Report view: summary of results, exact stats, the chart if one applies, provenance, Markdown download. */
export function Report({ report, plan, question }: { report: ReportData; plan: ChartPlan; question?: string }) {
  const note = excludedNote(report);
  const download = () => {
    const blob = new Blob([toMarkdown(report, question)], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `seance-report${report.audit.match(/#(\d+)/) ? `-${report.audit.match(/#(\d+)/)![1]}` : ""}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <div className="space-y-5" data-testid="seance-report">
      <div className="flex justify-end">
        <button
          type="button"
          onClick={download}
          className="rounded-md border border-white/10 px-2.5 py-1 text-xs text-zinc-300 hover:border-white/20 hover:text-bone"
        >
          Download report (.md)
        </button>
      </div>

      <Section title={`Summary · ${SUMMARY_LABEL}`}>
        <p className="text-sm text-zinc-100" data-testid="report-summary">
          {report.summary}
        </p>
      </Section>

      <Section title="Key stats">
        <dl className="well px-3">
          <Row label="Rows" testId="report-rows">
            {report.rowCount.toLocaleString("en-US")}
            {report.truncated ? " (first 200, Ring 2 limit)" : ""}
          </Row>
        </dl>
        {report.stats.length > 0 && (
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
        )}
        {note && (
          <p className="text-xs text-amber" data-testid="report-excluded">
            {note}
          </p>
        )}
      </Section>

      {plan.kind !== "none" && plan.kind !== "note" && (
        <Section title="Chart">
          <Chart plan={plan} />
        </Section>
      )}

      <Section title="Provenance">
        <dl className="well px-3" data-testid="report-provenance">
          {report.sources.map((s) => (
            <div key={s.label}>
              <Row label="Source" testId="prov-source">{s.label}</Row>
              <Row label="SHA-256" testId="prov-sha">
                <span title={s.sha ?? undefined}>{s.shortSha ?? "unknown"}…</span>
                {s.sha && <CopyButton text={s.sha} label="Copy SHA-256" className="ml-2" />}
              </Row>
              <Row label="Certificate" testId="prov-certificate">
                <span className={s.verified ? "text-emerald-300" : "text-rose-300"}>{s.certificate}</span>
              </Row>
            </div>
          ))}
          <Row label="Rings" testId="prov-rings">
            {report.rings.join(" · ")}
          </Row>
          <Row label="Engine" testId="prov-engine">
            <span title={report.engineReason}>{report.engine}</span>
          </Row>
          <Row label="Audit" testId="prov-audit">{report.audit}</Row>
          <Row label="Run at" testId="prov-time">{report.executedAt}</Row>
        </dl>
        <pre className="well overflow-x-auto whitespace-pre-wrap break-words p-3 font-mono text-[12px] text-zinc-100" data-testid="prov-sql">
          {report.sql}
        </pre>
      </Section>
    </div>
  );
}
