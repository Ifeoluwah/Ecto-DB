import { useId, useState } from "react";
import type { CheckResult } from "../api";

const ORDER: CheckResult["id"][] = ["record_count", "checksum", "round_trip"];
const NAME: Record<CheckResult["id"], string> = {
  record_count: "record count",
  checksum: "checksum",
  round_trip: "round trip",
};

const show = (v: unknown) => (v === null || v === undefined ? "NULL" : String(v));

export function failureLine(c: CheckResult): string | null {
  const f = c.failure;
  if (!f || f.row === null) return null; // e.g. record count: the evidence line says it
  return `row ${f.row} · ${f.column} · ${show(f.expected)} ≠ ${show(f.actual)}`;
}

function resultText(c: CheckResult | undefined): string {
  if (!c) return "not re-checked yet";
  return `${c.passed ? "passed" : "failed"}: ${c.evidence}`;
}

type DotsProps = { checks: CheckResult[] | null; open: boolean; onToggle: () => void; panelId: string };

/** Three status dots (record count, checksum, round trip) in one button with aria-expanded. */
export function CheckDotsButton({ checks, open, onToggle, panelId }: DotsProps) {
  const [hovered, setHovered] = useState<CheckResult["id"] | null>(null);
  const byId = new Map((checks ?? []).map((c) => [c.id, c]));
  const passed = (checks ?? []).filter((c) => c.passed).length;
  return (
    <div className="relative" data-testid="check-dots">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={
          checks
            ? `Verification checks: ${passed} of ${checks.length} passed. ${open ? "Hide" : "Show"} details`
            : `Verification checks not re-checked yet. ${open ? "Hide" : "Show"} details`
        }
        onClick={onToggle}
        className="flex items-center gap-1.5 rounded-full border border-edge px-2 py-1 hover:border-ghost/60"
      >
        {ORDER.map((id, i) => {
          const c = byId.get(id);
          const tone = !c
            ? "bg-dust"
            : c.passed
              ? "bg-ghost shadow-[0_0_6px_rgba(124,242,176,0.7)]"
              : "bg-blood shadow-[0_0_6px_rgba(255,107,107,0.7)]";
          return (
            <span
              key={id}
              data-testid={`dot-${id}`}
              data-state={!c ? "unknown" : c.passed ? "pass" : "fail"}
              title={`${NAME[id]}: ${resultText(c)}`}
              onMouseEnter={() => setHovered(id)}
              onMouseLeave={() => setHovered(null)}
              // On completion the dots turn green or red one after another.
              style={{ transitionDelay: `ms` }}
              className={`inline-block h-2.5 w-2.5 rounded-full transition-colors duration-200 ${tone}`}
            />
          );
        })}
      </button>
      {hovered && (
        <span
          role="tooltip"
          data-testid="dot-tooltip"
          className="pointer-events-none absolute right-0 top-full z-20 mt-1 whitespace-nowrap rounded border border-edge bg-crypt px-2 py-1 font-mono text-xs text-bone"
        >
          {NAME[hovered]}: {resultText(byId.get(hovered))}
        </span>
      )}
    </div>
  );
}

/** Thin panel, one monospace line per check; animates open (instant with reduced motion). */
export function CheckPanel({ checks, open, id }: { checks: CheckResult[] | null; open: boolean; id: string }) {
  const byId = new Map((checks ?? []).map((c) => [c.id, c]));
  return (
    <div
      id={id}
      data-testid="check-panel"
      data-open={open ? "true" : "false"}
      aria-hidden={!open}
      className={`grid w-full transition-[grid-template-rows,opacity] duration-300 ease-out ${open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"}`}
    >
      <div className="min-h-0 overflow-hidden">
        <ul className="mt-2 space-y-1 rounded-md border border-edge bg-crypt px-3 py-2 text-left font-mono text-xs">
          {ORDER.map((cid) => {
            const c = byId.get(cid);
            const fail = c ? failureLine(c) : null;
            return (
              <li key={cid} data-testid={`check-line-${cid}`} className="flex items-baseline gap-3">
                <span className={!c ? "text-dust" : c.passed ? "text-ghost" : "text-blood"}>{!c ? "·" : c.passed ? "✓" : "✕"}</span>
                <span className="w-24 shrink-0 text-ash">{NAME[cid]}</span>
                <span className={`min-w-0 break-words ${c && !c.passed ? "text-blood" : "text-bone"}`}>
                  {c ? (fail ?? c.evidence) : "not re-checked (source file not stored)"}
                </span>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}

/** Dots and panel together, collapsed by default. */
export function CheckDots({ checks }: { checks: CheckResult[] | null }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="flex w-full flex-col items-end">
      <CheckDotsButton checks={checks} open={open} onToggle={() => setOpen((o) => !o)} panelId={id} />
      <CheckPanel checks={checks} open={open} id={id} />
    </div>
  );
}