import type { RealToolClassId, RealToolResult, RealTools as RealToolsData } from "../../api";
import { Badge } from "../Badge";

/** Short labels for the backend's difference classes (verifier/realtools.py CLASSES). */
export const CLASS_LABEL: Record<RealToolClassId, string> = {
  encoding: "encoding garbled",
  leading_zeros: "leading zeros lost",
  float: "precision drift",
  deleted: "deleted rows dropped",
  other: "other",
};

export const encodingLabel = (e: string) => (e.toLowerCase().replace(/[-_]/g, "") === "utf8" ? "UTF-8" : e);

/** Control characters made visible (GDAL's latin-1 reading turns ’ into U+0092). */
export function visible(v: unknown): string {
  if (v === null || v === undefined) return "NULL";
  return String(v).replace(/[\u0000-\u001f\u007f-\u009f]/g, (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, "0")}`);
}

const n = (x: number) => x.toLocaleString("en-US");

function ToolRow({ t, worst }: { t: RealToolResult; worst: boolean }) {
  const nonzero = t.classes.filter((c) => c.count > 0);
  return (
    <li
      className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 px-3 py-1.5 text-sm"
      data-testid={`real-tool-${t.tool}`}
      data-worst={worst ? "true" : "false"}
      title={`${t.settings.call} · ${t.settings_label} · run ${t.run_at}`}
    >
      <span className="font-medium text-bone">{t.name}</span>
      <span className="font-mono text-[11px] text-ash" data-testid="tool-version">
        {t.version ?? "version unknown"}
      </span>
      <span className="text-dust" aria-hidden="true">
        ·
      </span>
      {t.status === "ok" && t.total_altered !== null ? (
        <>
          <span className={`font-mono tabular-nums ${t.total_altered > 0 ? "text-blood" : "text-ghost"}`} data-testid="tool-total">
            {n(t.total_altered)} altered
          </span>
          {nonzero.length > 0 && (
            <span className="font-mono text-xs text-ash" data-testid="tool-classes">
              ({nonzero.map((c) => `${CLASS_LABEL[c.id]} ${n(c.count)}${c.unit === "records" ? " records" : ""}`).join(" · ")})
            </span>
          )}
        </>
      ) : (
        <span className="font-mono text-xs text-blood" data-testid="tool-error">
          tool error: {t.error}
        </span>
      )}
    </li>
  );
}

/**
 * The Ghost Diff hero: what standard tools did to this file with default
 * settings. The headline, subline and proof sample come from the backend's
 * real-tool results; nothing here is a fixed number.
 */
export function RealToolsHero({ data }: { data: RealToolsData }) {
  const ex = data.proof?.example;
  return (
    <section aria-labelledby="real-tools-heading" className="panel space-y-3 p-5" data-testid="real-tools">
      <Badge tone="neutral" title={data.method}>
        {data.label}
      </Badge>
      <div>
        <h2 id="real-tools-heading" className="text-2xl font-bold leading-snug text-bone" data-testid="real-headline">
          {data.headline}
        </h2>
        <p className="mt-1 text-sm text-ash" data-testid="real-subline">
          {data.subline}
        </p>
      </div>
      <ul className="divide-y divide-white/5 rounded-md border border-white/5" aria-label="Tools">
        {data.tools.map((t) => (
          <ToolRow key={t.tool} t={t} worst={t.tool === data.worst_tool} />
        ))}
      </ul>
      {data.proof && ex && (
        <div className="flex overflow-hidden rounded-md border border-white/5 text-sm" data-testid="proof-bar">
          <div className="crt min-w-0 flex-1 bg-crypt px-3 py-2">
            <p className="text-[11px] uppercase tracking-wider text-zinc-400" data-testid="tool-side">
              {data.proof.name} default
            </p>
            <p className="truncate font-mono text-blood" data-testid="tool-value" title={visible(ex.tool)}>
              {visible(ex.tool)}
            </p>
          </div>
          <div aria-hidden="true" className="w-px bg-white/10" />
          <div className="min-w-0 flex-1 px-3 py-2">
            <p className="text-[11px] uppercase tracking-wider text-zinc-400" data-testid="lazarus-side">
              Lazarus ({encodingLabel(data.lazarus_encoding)} · row {ex.row}
              {ex.column ? ` · ${ex.column.toUpperCase()}` : ""})
            </p>
            <p className="truncate font-mono text-ghost" data-testid="lazarus-value" title={visible(ex.lazarus)}>
              {visible(ex.lazarus)}
            </p>
          </div>
        </div>
      )}
      <p className="text-[11px] text-dust">
        {data.records.toLocaleString("en-US")} records × {data.fields} fields compared with Lazarus cell by cell.
      </p>
    </section>
  );
}
