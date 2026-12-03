// Ring display states for the Séance Console (pure, tested).
import type { SeanceResult } from "../api";

export type RingState = "idle" | "passed" | "blocked" | "skipped";

/** Ms between rings lighting up, outermost (Ring 1) first. */
export const RING_STEP_MS = 450;

/** Final state of each ring (index 0 = Ring 1) for a result. */
export function ringStates(result: SeanceResult | null): RingState[] {
  if (!result) return ["idle", "idle", "idle"];
  return [1, 2, 3].map((n) => {
    const ring = result.rings.find((r) => r.ring === n);
    if (!ring || ring.passed === null) return "skipped";
    return ring.passed ? "passed" : "blocked";
  });
}

/**
 * States as shown after `step` reveal steps. Rings light in order; once the
 * blocking ring has cracked, the rings it stopped show as not reached.
 */
export function revealedStates(states: RingState[], step: number): RingState[] {
  // No ring ran (a meta-question answered from schema): say so at once, never "waiting".
  if (states.every((s) => s === "skipped")) return states;
  const blockedAt = states.indexOf("blocked");
  return states.map((s, i) => {
    if (i < step) return s;
    if (s === "skipped" && blockedAt >= 0 && blockedAt < step) return s;
    return "idle";
  });
}

export const STATE_LABEL: Record<RingState, string> = {
  idle: "waiting",
  passed: "passed",
  blocked: "blocked",
  skipped: "not reached",
};

/** Steps needed to show the final state: up to and including the blocking ring. */
export function stepsToFinal(states: RingState[]): number {
  const blockedAt = states.indexOf("blocked");
  return blockedAt >= 0 ? blockedAt + 1 : states.filter((s) => s !== "skipped").length;
}
