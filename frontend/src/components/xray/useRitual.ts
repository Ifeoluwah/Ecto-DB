import { useCallback, useEffect, useState } from "react";
import { RITUAL } from "../../lib/ritual";

const storageKey = (id: string) => `lazarus:revealed:${id}`;

export function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function alreadyRevealed(id: string): boolean {
  try {
    return sessionStorage.getItem(storageKey(id)) === "1";
  } catch {
    return false;
  }
}

function markRevealed(id: string): void {
  try {
    sessionStorage.setItem(storageKey(id), "1");
  } catch {
    // storage unavailable: the ritual just plays again next time
  }
}

/** Play the ritual again on the next open (after an upload or a demo run). */
export function forgetReveal(id: string): void {
  try {
    sessionStorage.removeItem(storageKey(id));
  } catch {
    // ignore
  }
}

/**
 * Ritual clock. `t` runs from 0 to RITUAL.total ms on requestAnimationFrame.
 * It starts at the final state when the user prefers reduced motion or this
 * resurrection already played in the session.
 */
export function useRitual(id: string) {
  const [run, setRun] = useState<{ start: number } | null>(() =>
    prefersReducedMotion() || alreadyRevealed(id) ? null : { start: Date.now() }
  );
  const [t, setT] = useState(() => (run ? 0 : RITUAL.total));
  const [runId, setRunId] = useState(0);
  const done = t >= RITUAL.total;

  useEffect(() => {
    if (!run) {
      markRevealed(id);
      return;
    }
    let frame = 0;
    const tick = () => {
      const elapsed = Math.min(RITUAL.total, Date.now() - run.start);
      setT(elapsed);
      if (elapsed < RITUAL.total) frame = requestAnimationFrame(tick);
      else setRun(null);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [run, id]);

  const skip = useCallback(() => {
    setRun(null);
    setT(RITUAL.total);
  }, []);
  // Replay on demand (not offered when reduced motion is preferred).
  const replay = useCallback(() => {
    setT(0);
    setRunId((n) => n + 1);
    setRun({ start: Date.now() });
  }, []);
  const canReplay = !prefersReducedMotion();
  return { t, done, animating: run !== null, runId, skip, replay, canReplay };
}
