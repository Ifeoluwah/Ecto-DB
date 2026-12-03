import { useState } from "react";
import type { GhostRecord } from "../../api";

/** Raw padding made visible: spaces as a middle dot, NULs as a placeholder. */
export function showPadding(s: string): string {
  return s.replace(/ /g, "·").replace(/\x00/g, "␀");
}

function typedText(v: unknown, isNull: boolean): string {
  if (isNull) return "NULL";
  if (typeof v === "boolean") return v ? "true" : "false";
  return String(v);
}

/**
 * One record as a before/after slider: the raw source layer (CRT style) is
 * drawn over the typed Postgres layer and clipped at the slider position.
 * Both layers share one grid, so each field lines up across the divide.
 */
export function RecordSlider({ record }: { record: GhostRecord }) {
  const [split, setSplit] = useState(50);
  const rows = record.fields;

  const grid = (side: "raw" | "typed") => (
    <div className="grid grid-cols-[9rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 p-3">
      <span className="text-xs uppercase tracking-wider text-ash">
        {side === "raw" ? "Raw DBF bytes" : "Postgres value"}
      </span>
      <span className="text-xs text-ash">
        {side === "raw" ? `deletion flag "${record.deletion_flag}"` : record.deleted ? "_lazarus_deleted = true" : "_lazarus_deleted = false"}
      </span>
      {rows.map((f) => (
        <div key={f.field} className="contents">
          <span className="truncate font-mono text-xs text-ash" title={f.field}>
            {f.field}
            <span className="text-dust"> {side === "raw" ? f.type : f.pg_type}</span>
          </span>
          {side === "raw" ? (
            <span className="min-w-0 truncate whitespace-pre font-mono text-[13px] text-ghost" data-testid="raw-value" title={f.raw_hex ?? "raw bytes withheld (PII)"}>
              {showPadding(f.raw_text)}
            </span>
          ) : (
            <span
              className={`min-w-0 truncate font-mono text-[13px] ${f.typed_is_null ? "text-dust" : "text-bone"}`}
              data-testid="typed-value"
            >
              {typedText(f.typed, f.typed_is_null)}
            </span>
          )}
        </div>
      ))}
    </div>
  );

  return (
    <div className="space-y-3" data-testid={`record-${record.row}`}>
      <div className="relative overflow-hidden rounded-md border border-edge">
        <div className="bg-panel">{grid("typed")}</div>
        <div
          aria-hidden={split === 0 ? "true" : undefined}
          data-testid="raw-layer"
          className="crt absolute inset-0 bg-crypt"
          style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }}
        >
          {grid("raw")}
        </div>
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 w-px bg-ghost shadow-[0_0_8px_rgba(124,242,176,0.8)]"
          style={{ left: `${split}%` }}
        />
      </div>
      <label className="flex items-center gap-3 text-xs text-ash">
        <span className="shrink-0">Raw</span>
        <input
          type="range"
          min={0}
          max={100}
          value={split}
          onChange={(e) => setSplit(Number(e.target.value))}
          aria-label={`Before/after slider for row ${record.row}`}
          className="w-full accent-[#7CF2B0]"
        />
        <span className="shrink-0">Typed</span>
      </label>
      <ul className="grid gap-1.5 sm:grid-cols-2" aria-label={`Changes in row ${record.row}`}>
        {rows.map((f) => (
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
