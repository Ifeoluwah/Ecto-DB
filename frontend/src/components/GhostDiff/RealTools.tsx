import { useEffect, useState } from "react";
import { ApiError, getRealTools, type RealToolClassId, type RealToolResult, type RealTools as RealToolsData } from "../../api";
import { RULE_CARD } from "./NaiveHero";

const CLASS_LABEL: Record<RealToolClassId, string> = {
  encoding: RULE_CARD.encoding.label.toLowerCase(),
  leading_zeros: RULE_CARD.leading_zeros.label.toLowerCase(),
  float: RULE_CARD.float.label.toLowerCase(),
  deleted: RULE_CARD.deleted.label.toLowerCase(),
  other: "other",
};

/** Control characters made visible (GDAL's latin-1 reading turns ’ into U+0092). */
export function visible(v: unknown): string {
  if (v === null || v === undefined) return "NULL";
  return String(v).replace(/[\u0000-\u001f\u007f-\u009f]/g, (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, "0")}`);
}

const n = (x: number) => x.toLocaleString("en-US");

function ToolRow({ t }: { t: RealToolResult }) {
  const nonzero = t.classes.filter((c) => c.count > 0);
  const ex = t.first_example;
  return (
    <li className="space-y-0.5 px-3 py-2" data-testid={`real-tool-${t.tool}`} title={`${t.settings.call} · run ${t.run_at}`}>
      <div className="flex flex-wrap items-baseline gap-x-2 text-sm">
        <span className="font-medium text-bone">{t.name}</span>
        <span className="font-mono text-[11px] text-ash" data-testid="tool-version">
          {t.version ?? "version unknown"}
        </span>
        <span className="mx-1 text-dust" aria-hidden="true">·</span>
        {t.status === "ok" && t.total_altered !== null ? (
          <span
            className={`font-mono tabular-nums ${t.total_altered > 0 ? "text-blood" : "text-ghost"}`}
            data-testid="tool-total"
          >
            {n(t.total_altered)} {t.total_altered === 1 ? "value" : "values"} altered
          </span>
        ) : (
          <span className="font-mono text-blood" data-testid="tool-error">
            tool error: {t.error}
          </span>
        )}
      </div>
      {t.status === "ok" && nonzero.length > 0 && (
        <p className="font-mono text-xs text-ash" data-testid="tool-classes">
          {nonzero.map((c) => `${CLASS_LABEL[c.id]} ${n(c.count)}${c.unit === "records" ? " records" : ""}`).join(" · ")}
        </p>
      )}
      {ex && (
        <p className="truncate font-mono text-xs" data-testid="tool-example">
          <span className="text-dust">
            row {ex.row}
            {ex.column ? ` · ${ex.column.toUpperCase()}` : ""}:{" "}
          </span>
          <span className="text-ghost">{visible(ex.lazarus)}</span>
          <span className="text-dust"> → </span>
          <span className="text-blood">{visible(ex.tool)}</span>
        </p>
      )}
      <p className="font-mono text-[10px] text-dust" data-testid="tool-settings">
        {t.settings_label}
      </p>
    </li>
  );
}

type State = { kind: "loading" } | { kind: "error"; message: string } | { kind: "ready"; data: RealToolsData };

export function RealTools({ id }: { id: string }) {
  const [state, setState] = useState<State>({ kind: "loading" });

  useEffect(() => {
    let cancelled = false;
    setState({ kind: "loading" });
    getRealTools(id)
      .then((data) => !cancelled && setState({ kind: "ready", data }))
      .catch((err) => {
        if (cancelled) return;
        setState({
          kind: "error",
          message: err instanceof ApiError ? `HTTP ${err.status}: ${err.detail}` : "Could not reach the Lazarus DB API.",
        });
      });
    return () => {
      cancelled = true;
    };
  }, [id]);

  return (
    <section aria-labelledby="real-tools-heading" className="panel p-4" data-testid="real-tools">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="real-tools-heading" className="label-caps">
          Real tools, default settings
        </h2>
        {state.kind === "ready" && (
          <p className="text-xs text-ash" title={state.data.method}>
            compared with Lazarus cell by cell · {n(state.data.records)} records × {state.data.fields} fields
          </p>
        )}
      </div>
      {state.kind === "loading" && (
        <p className="text-sm text-ash" role="status">
          Running GDAL and pandas on the stored .dbf…
        </p>
      )}
      {state.kind === "error" && (
        <p className="text-sm text-blood" role="alert">
          Could not run the real-tool comparison. {state.message}
        </p>
      )}
      {state.kind === "ready" && (
        <ul className="divide-y divide-white/5 rounded-md border border-white/5">
          {state.data.tools.map((t) => (
            <ToolRow key={t.tool} t={t} />
          ))}
        </ul>
      )}
    </section>
  );
}
