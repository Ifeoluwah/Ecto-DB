import { useState, type ReactNode } from "react";
import type { Findings as FindingsData } from "../../lib/findings";
import { Badge } from "../Badge";

const n = (x: number) => x.toLocaleString("en-US");

type View = (offset: number, length: number) => void;

function ViewInHex({ offset, length, onView, label }: { offset: number; length: number; onView: View; label: string }) {
  return (
    <button
      type="button"
      onClick={() => onView(offset, length)}
      aria-label={`View in hex: ${label}`}
      title={`Offset ${n(offset)}, ${n(length)} bytes`}
      className="shrink-0 rounded border border-white/10 px-1.5 py-px text-[11px] text-zinc-300 hover:border-emerald-400/40 hover:text-emerald-200"
    >
      View in hex
    </button>
  );
}

function Item({ title, testId, badge, children }: { title: string; testId: string; badge?: ReactNode; children: ReactNode }) {
  return (
    <li data-testid={testId} className="border-t border-white/5 px-3 py-1.5">
      <div className="flex items-center gap-2">
        <span className="text-xs text-zinc-400">{title}</span>
        {badge}
      </div>
      <div className="mt-0.5 space-y-0.5">{children}</div>
    </li>
  );
}

function Line({ children, view }: { children: ReactNode; view?: ReactNode }) {
  return (
    <div className="flex min-h-6 items-center justify-between gap-2 text-[13px] text-zinc-100">
      <span className="min-w-0 truncate">{children}</span>
      {view}
    </div>
  );
}

/** What the parser and the injection scanner found in this file, each one click from its bytes. */
export function FindingsCard({ state, onView }: { state: { kind: "loading" } | { kind: "error"; message: string } | { kind: "ready"; findings: FindingsData }; onView: View }) {
  const [allFlagged, setAllFlagged] = useState(false);
  return (
    <section aria-labelledby="findings-heading" className="panel overflow-hidden" data-testid="findings">
      <div className="flex items-center justify-between px-3 py-2">
        <h2 id="findings-heading" className="text-[11px] font-medium uppercase tracking-wider text-zinc-400">
          Findings
        </h2>
        <span className="text-[11px] text-zinc-400">from the parser and the injection scanner</span>
      </div>
      {state.kind === "loading" && <p className="border-t border-white/5 px-3 py-2 text-xs text-zinc-400">Reading the stored file…</p>}
      {state.kind === "error" && (
        <p className="border-t border-white/5 px-3 py-2 text-xs text-zinc-400" data-testid="findings-error">
          Findings unavailable: {state.message}
        </p>
      )}
      {state.kind === "ready" && state.findings.none && (
        <p className="border-t border-white/5 px-3 py-2 text-[13px] text-zinc-100" data-testid="findings-none">
          No findings
        </p>
      )}
      {state.kind === "ready" && !state.findings.none && (
        <ul>
          {state.findings.deleted && (
            <Item title="Deleted records" testId="finding-deleted">
              <Line view={<ViewInHex offset={state.findings.deleted.offset} length={state.findings.deleted.length} onView={onView} label="first deleted record" />}>
                <span className="font-mono tabular-nums">{n(state.findings.deleted.count)}</span> {state.findings.deleted.count === 1 ? "record" : "records"} · kept and flagged · row
                {state.findings.deleted.first_rows.length === 1 ? " " : "s "}
                <span className="font-mono tabular-nums">
                  {state.findings.deleted.first_rows.map(n).join(", ")}
                  {state.findings.deleted.count > state.findings.deleted.first_rows.length ? ", …" : ""}
                </span>
              </Line>
            </Item>
          )}
          {state.findings.flagged.length > 0 && (
            <Item
              title="Text flagged as possible instructions"
              testId="finding-flagged"
              badge={
                <Badge tone="inferred" title="Matched the prompt-injection patterns; the value is stored unchanged and never followed">
                  flagged · treated as untrusted data
                </Badge>
              }
            >
              {(allFlagged ? state.findings.flagged : state.findings.flagged.slice(0, 3)).map((f) => (
                <Line key={`${f.row}:${f.column}`} view={<ViewInHex offset={f.offset} length={f.length} onView={onView} label={`row ${f.row} ${f.column}`} />}>
                  <span className="font-mono tabular-nums text-zinc-400">row {n(f.row)}</span> · <span className="font-mono">{f.column}</span> ·{" "}
                  <span className="font-mono text-zinc-300" title={f.reasons.join("; ")} data-testid="flagged-snippet">
                    “{f.snippet}”
                  </span>
                </Line>
              ))}
              {state.findings.flagged_total > 3 && (
                <button type="button" onClick={() => setAllFlagged((o) => !o)} className="text-[11px] text-zinc-400 hover:text-zinc-100" aria-expanded={allFlagged}>
                  {allFlagged
                    ? "Show fewer"
                    : `${n(state.findings.flagged_total - 3)} more`}
                  {allFlagged && state.findings.flagged_total > state.findings.flagged.length
                    ? ` (first ${n(state.findings.flagged.length)} of ${n(state.findings.flagged_total)} listed)`
                    : ""}
                </button>
              )}
            </Item>
          )}
          {state.findings.trailing && (
            <Item title="Trailing bytes after the end marker" testId="finding-trailing">
              <Line view={<ViewInHex offset={state.findings.trailing.offset} length={Math.min(state.findings.trailing.count, 256)} onView={onView} label="trailing bytes" />}>
                <span className="font-mono tabular-nums">{n(state.findings.trailing.count)}</span> {state.findings.trailing.count === 1 ? "byte" : "bytes"} at offset{" "}
                <span className="font-mono tabular-nums">{n(state.findings.trailing.offset)}</span> · ignored by the parser
              </Line>
            </Item>
          )}
          {state.findings.leading_zeros.length > 0 && (
            <Item title="Leading zeros kept" testId="finding-leading-zeros">
              {state.findings.leading_zeros.map((z) => (
                <Line key={z.column} view={<ViewInHex offset={z.offset} length={z.length} onView={onView} label={`${z.column} example`} />}>
                  <span className="font-mono">{z.column}</span> · <span className="font-mono tabular-nums">{n(z.count)}</span> {z.count === 1 ? "value" : "values"} · e.g.{" "}
                  <span className="font-mono">{z.examples.map((e) => e.value).join(", ")}</span>
                </Line>
              ))}
            </Item>
          )}
        </ul>
      )}
    </section>
  );
}
