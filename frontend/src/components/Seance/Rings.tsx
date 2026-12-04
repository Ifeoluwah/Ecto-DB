import { useEffect, useMemo, useState } from "react";
import type { SeanceResult } from "../../api";
import { revealedStates, RING_STEP_MS, ringStates, STATE_LABEL, stepsToFinal, type RingState } from "../../lib/seance";
import { prefersReducedMotion } from "../xray/useRitual";
import { SqlBlock } from "./SqlBlock";

const GHOST = "#7CF2B0";
const BLOOD = "#FF6B6B";
const EDGE = "#3F3F46"; // zinc-700
const RADII = [16, 11, 6]; // Ring 1 outermost, Ring 3 innermost (36px icon)

export const PILL_LABELS = ["Ring 1 SQL check", "Ring 2 read-only", "Ring 3 injection scan"];

function stroke(state: RingState): { color: string; width: number; dash?: string } {
  if (state === "passed") return { color: GHOST, width: 2 };
  if (state === "blocked") return { color: BLOOD, width: 2, dash: "5 2 1 2" };
  if (state === "skipped") return { color: EDGE, width: 1, dash: "1 2.5" };
  return { color: EDGE, width: 1.5 };
}

const PILL_TONE: Record<RingState, string> = {
  idle: "border-edge text-ash",
  passed: "border-ghost/50 bg-ghost/10 text-ghost",
  blocked: "border-blood/70 bg-blood/10 text-blood",
  skipped: "border-dashed border-edge text-dust",
};

/** The 36px concentric-rings icon, coloured from the revealed states. */
function RingsIcon({ shown, running, ok }: { shown: RingState[]; running: boolean; ok: boolean }) {
  return (
    <svg viewBox="0 0 36 36" aria-hidden="true" className={`h-9 w-9 shrink-0 ${running ? "seance-pulse" : ""}`}>
      {RADII.map((r, i) => {
        const s = stroke(shown[i]);
        return (
          <g key={r} data-ring={i + 1} data-state={shown[i]} className={shown[i] === "blocked" ? "ring-crack" : undefined}>
            <circle
              cx="18"
              cy="18"
              r={r}
              fill="none"
              stroke={s.color}
              strokeWidth={s.width}
              strokeDasharray={s.dash}
              style={{ transition: "stroke 200ms ease-out" }}
            />
            {shown[i] === "blocked" && (
              <path
                d={`M ${18 + r * 0.5} ${18 - r * 0.95} L ${18 + r * 0.7} ${18 - r * 0.6} L ${18 + r * 0.6} ${18 - r * 0.45} L ${18 + r * 0.9} ${18 - r * 0.3}`}
                fill="none"
                stroke={BLOOD}
                strokeWidth="1.2"
              />
            )}
          </g>
        );
      })}
      <circle cx="18" cy="18" r="1.8" fill={ok ? GHOST : EDGE} />
    </svg>
  );
}

/**
 * The three guardrails as a compact strip: a rings icon plus one pill per
 * ring. After a result arrives the pills light in order as each ring actually
 * passed (from the result, never assumed). A block cracks the failing pill and
 * opens its explanation and the blocked SQL; a clean pass stays collapsed
 * until clicked. Reduced motion: final state at once.
 */
export function Rings({ result, running }: { result: SeanceResult | null; running: boolean }) {
  const states = useMemo(() => ringStates(result), [result]);
  const final = stepsToFinal(states);
  const [step, setStep] = useState(() => (prefersReducedMotion() ? final : 0));
  const [open, setOpen] = useState<boolean | null>(null); // null: follow the default

  useEffect(() => {
    setOpen(null);
    if (!result || prefersReducedMotion()) {
      setStep(final);
      return;
    }
    setStep(0);
    let n = 0;
    const timer = window.setInterval(() => {
      n += 1;
      setStep(n);
      if (n >= final) window.clearInterval(timer);
    }, RING_STEP_MS);
    return () => window.clearInterval(timer);
  }, [result, final]);

  const shown = result ? revealedStates(states, step) : states;
  const settled = !result || step >= final;
  const blocked = !!result?.blocked;
  // Ring 3 flags without blocking: the result runs, but it still needs the user's attention.
  const flagged = !blocked && (result?.flagged_cells.length ?? 0) > 0;
  const expanded = open ?? ((blocked || flagged) && settled);
  const canExpand = !!result && settled;
  const ok = !!result && !result.blocked && result.answer_kind !== "schema" && settled;

  return (
    <section
      aria-label="Three rings"
      className="panel px-3 py-2"
      data-testid="rings"
      data-settled={settled ? "true" : "false"}
      data-expanded={expanded ? "true" : "false"}
      data-flagged={flagged ? "true" : "false"}
    >
      <div className="flex flex-wrap items-center gap-2">
        <RingsIcon shown={shown} running={running} ok={ok} />
        <ol className="flex flex-wrap items-center gap-1.5" aria-live="polite">
          {PILL_LABELS.map((label, i) => {
            const st = shown[i];
            return (
              <li
                key={label}
                data-testid={`ring-${i + 1}`}
                data-state={st}
                title={`${label}: ${STATE_LABEL[st]}`}
                className={`rounded-full border px-2.5 py-0.5 text-xs transition-colors duration-200 ${
                  i === 2 && flagged && st === "passed" ? "border-amber/40 bg-amber/10 text-amber" : PILL_TONE[st]
                } ${
                  st === "blocked" ? "ring-crack" : ""
                }`}
              >
                {st === "passed" ? "✓ " : st === "blocked" ? "✕ " : ""}
                {label}
                <span className="sr-only">: {STATE_LABEL[st]}</span>
              </li>
            );
          })}
        </ol>
        {canExpand && (
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls="ring-details"
            onClick={() => setOpen(!expanded)}
            className="ml-auto text-xs text-ash hover:text-bone"
          >
            Ring details {expanded ? "▴" : "▾"}
          </button>
        )}
      </div>
      {canExpand && expanded && result && (
        <div id="ring-details" data-testid="ring-details" className="mt-2 space-y-2 border-t border-edge pt-2">
          <ul className="space-y-1">
            {result.rings.map((r) => {
              const st = states[r.ring - 1];
              return (
                <li key={r.ring} className="text-xs">
                  <span className="text-bone">{r.name}</span>
                  <span className="text-dust"> · </span>
                  <span
                    data-testid={`ring-${r.ring}-detail`}
                    className={st === "blocked" ? "text-blood" : st === "passed" ? "text-ash" : "text-dust"}
                  >
                    {r.detail}
                  </span>
                </li>
              );
            })}
          </ul>
          {/* A flagged result shows its SQL once, in the result's SQL view below; a blocked one has no view switch. */}
          {blocked && result.sql && <SqlBlock sql={result.sql} label="Blocked SQL" />}
        </div>
      )}
    </section>
  );
}
