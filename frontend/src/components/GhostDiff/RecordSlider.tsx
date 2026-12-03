import { useState } from "react";
import type { GhostField, GhostRecord } from "../../api";

/** Raw padding made visible: spaces as a middle dot, NULs as a placeholder. */
export function showPadding(s: string): string {
  return s.replace(/ /g, "·").replace(/\x00/g, "␀");
}

function typedText(v: unknown, isNull: boolean): string {
  if (isNull) return "NULL";
  if (typeof v === "boolean") return v ? "true" : "false";
  return String(v);
}

function Pane({ side, record }: { side: "raw" | "typed"; record: GhostRecord }) {
  const value = (f: GhostField) =>
    side === "raw" ? (
      <span className="min-w-0 truncate whitespace-pre font-mono text-[13px] text-ghost" data-testid="raw-value" title={f.raw_hex ?? "raw bytes withheld (PII)"}>
        {showPadding(f.raw_text)}
      </span>
    ) : (
      <span className={`min-w-0 truncate font-mono text-[13px] ${f.typed_is_null ? "text-dust" : "text-bone"}`} data-testid="typed-value">
        {typedText(f.typed, f.typed_is_null)}
      </span>
    );
  return (
    <div className="grid min-w-0 grid-cols-[minmax(5rem,8rem)_minmax(0,1fr)] gap-x-3 gap-y-1.5 p-3">
      <span className="text-xs uppercase tracking-wider text-ash">{side === "raw" ? "Raw DBF bytes" : "Postgres value"}</span>
      <span className="truncate text-xs text-ash">
        {side === "raw" ? `deletion flag "${record.deletion_flag}"` : `_lazarus_deleted = ${record.deleted}`}
      </span>
      {record.fields.map((f) => (
        <div key={f.field} className="contents">
          <span className="truncate font-mono text-xs text-ash" title={f.field}>
            {f.field}
            <span className="text-dust"> {side === "raw" ? f.type : f.pg_type}</span>
          </span>
          {value(f)}
        </div>
      ))}
    </div>
  );
}

/**
 * One record as a before/after slider: the raw source pane (CRT style) on the
 * left and the typed Postgres pane (crisp) on the right. The slider moves the
 * divide, so either side can be read in full.
 */
export function RecordSlider({ record }: { record: GhostRecord }) {
  const [split, setSplit] = useState(50);
  return (
    <div className="space-y-3" data-testid={`record-${record.row}`}>
      <div className="flex overflow-hidden rounded-md border border-edge">
        <div data-testid="raw-layer" className="crt shrink-0 overflow-hidden bg-crypt" style={{ width: `${split}%` }}>
          <Pane side="raw" record={record} />
        </div>
        <div aria-hidden="true" className="w-px shrink-0 bg-ghost shadow-[0_0_8px_rgba(124,242,176,0.8)]" />
        <div data-testid="typed-layer" className="min-w-0 flex-1 overflow-hidden bg-panel">
          <Pane side="typed" record={record} />
        </div>
      </div>
      <label className="flex items-center gap-3 text-xs text-ash">
        <span className="shrink-0">Raw</span>
        <input
          type="range"
          min={10}
          max={90}
          value={split}
          onChange={(e) => setSplit(Number(e.target.value))}
          aria-label={`Before/after slider for row ${record.row}`}
          className="w-full accent-[#7CF2B0]"
        />
        <span className="shrink-0">Typed</span>
      </label>
      <ul className="grid gap-1.5 sm:grid-cols-2" aria-label={`Changes in row ${record.row}`}>
        {record.fields.map((f) => (
          <li key={f.field} className="flex flex-wrap items-center gap-1.5 text-xs" data-testid={`chips-${f.field}`}>
            <span className="font-mono text-ash">{f.field}</span>
            {f.chips.length === 0 && <span className="text-dust">unchanged</span>}
            {f.chips.map((c) => (
              <span key={c} className="rounded border border-ghost/40 px-1.5 py-0.5 text-ghost">
                {c}
              </span>
            ))}
            {f.pii_withheld && <span className="rounded border border-amber/60 px-1.5 py-0.5 text-amber">PII withheld</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}
