import { useEffect, useMemo, useState } from "react";
import type { SeanceResult } from "../../api";
import { revealedStates, RING_STEP_MS, ringStates, STATE_LABEL, stepsToFinal, type RingState } from "../../lib/seance";
import { prefersReducedMotion } from "../xray/useRitual";

const GHOST = "#7CF2B0";
const BLOOD = "#FF6B6B";
const EDGE = "#2C3A33";
const RADII = [88, 64, 40]; // Ring 1 outermost, Ring 3 innermost

const RING_TITLES = [
  "Ring 1: sqlglot SELECT-only",
  "Ring 2: lazarus_readonly + timeout + LIMIT",
  "Ring 3: injection scan of result cells",
];

/** A jagged crack across a ring, at the top-right of the circle. */
function crackPath(r: number): string {
  const pts = [
    [r * 0.55, -r * 0.92],
    [r * 0.66, -r * 0.7],
    [r * 0.6, -r * 0.62],
    [r * 0.78, -r * 0.5],
    [r * 0.72, -r * 0.42],
    [r * 0.88, -r * 0.3],
  ];
  return "M " + pts.map(([x, y]) => `${(100 + x).toFixed(1)} ${(100 + y).toFixed(1)}`).join(" L ");
}

function ringStyle(state: RingState) {
  switch (state) {
    case "passed":
      return { stroke: GHOST, strokeOpacity: 1, strokeWidth: 3, strokeDasharray: undefined, filter: "url(#ring-glow)" };
    case "blocked":
      return { stroke: BLOOD, strokeOpacity: 1, strokeWidth: 3, strokeDasharray: "14 5 3 6", filter: "url(#ring-glow)" };
    case "skipped":
      return { stroke: EDGE, strokeOpacity: 1, strokeWidth: 1.5, strokeDasharray: "2 6", filter: undefined };
    default:
      return { stroke: EDGE, strokeOpacity: 1, strokeWidth: 2, strokeDasharray: undefined, filter: undefined };
  }
}

/**
 * The three guardrails as concentric rings. After a result arrives they
 * light in order (Ring 1 first), green as each passes; the ring that blocked
 * cracks red with its reason underneath. Reduced motion: final state at once.
 */
export function Rings({ result, running }: { result: SeanceResult | null; running: boolean }) {
  const states = useMemo(() => ringStates(result), [result]);
  const final = stepsToFinal(states);
  const [step, setStep] = useState(() => (prefersReducedMotion() ? final : 0));

  useEffect(() => {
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

  return (
    <section aria-labelledby="rings-heading" className="panel p-4" data-testid="rings" data-settled={settled ? "true" : "false"}>
      <h2 id="rings-heading" className="label-caps mb-3">
        Three rings
      </h2>
      <svg viewBox="0 0 200 200" aria-hidden="true" className={`mx-auto block h-[220px] w-[220px] ${running ? "seance-pulse" : ""}`}>
        <defs>
          <filter id="ring-glow" x="-20%" y="-20%" width="140%" height="140%">
            <feGaussianBlur stdDeviation="2.2" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>
        {RADII.map((r, i) => {
          const st = shown[i];
          const s = ringStyle(st);
          return (
            <g key={r} data-ring={i + 1} data-state={st} className={st === "blocked" ? "ring-crack" : undefined}>
              <circle
                cx="100"
                cy="100"
                r={r}
                fill="none"
                stroke={s.stroke}
                strokeOpacity={s.strokeOpacity}
                strokeWidth={s.strokeWidth}
                strokeDasharray={s.strokeDasharray}
                filter={s.filter}
                style={{ transition: "stroke 200ms ease-out, stroke-width 200ms ease-out" }}
              />
              {st === "blocked" && (
                <path d={crackPath(r)} fill="none" stroke={BLOOD} strokeWidth="2" strokeLinejoin="bevel" />
              )}
            </g>
          );
        })}
        <circle cx="100" cy="100" r="6" fill={result && !result.blocked && settled ? GHOST : EDGE} />
      </svg>
      <ol className="mt-3 space-y-2" aria-live="polite">
        {RING_TITLES.map((title, i) => {
          const st = shown[i];
          const ring = result?.rings.find((r) => r.ring === i + 1);
          const tone = st === "passed" ? "text-ghost" : st === "blocked" ? "text-blood" : "text-ash";
          return (
            <li key={title} data-testid={`ring-${i + 1}`} data-state={st} className="rounded-md border border-edge px-3 py-2">
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-sm text-bone">{ring?.name ?? title}</span>
                <span className={`shrink-0 text-xs font-medium uppercase tracking-wider ${tone}`}>
                  {st === "passed" ? "✓ " : st === "blocked" ? "✕ " : ""}
                  {STATE_LABEL[st]}
                </span>
              </div>
              {ring && st !== "idle" && (
                <p className={`mt-1 text-xs ${st === "blocked" ? "text-blood" : "text-ash"}`} data-testid={`ring-${i + 1}-detail`}>
                  {ring.detail}
                </p>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
