import { useCallback, useEffect, useState } from "react";

export const REVEAL_MS = 2000;

const storageKey = (id: string) => `lazarus:revealed:${id}`;

function prefersReducedMotion(): boolean {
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
    // storage unavailable: the reveal just plays again next time
  }
}

/**
 * Lights spans up in file order over about REVEAL_MS. Shown at once when the
 * user prefers reduced motion or this resurrection was already revealed in the
 * session. `revealed` is the number of spans (in file order) now lit.
 */
export function useReveal(id: string, total: number) {
  const [revealed, setRevealed] = useState(() =>
    total === 0 || prefersReducedMotion() || alreadyRevealed(id) ? total : 0
  );
  const done = revealed >= total;

  useEffect(() => {
    if (done) {
      markRevealed(id);
      return;
    }
    const stepMs = Math.max(16, Math.floor(REVEAL_MS / total));
    const perStep = Math.max(1, Math.ceil(total / (REVEAL_MS / stepMs)));
    const timer = window.setInterval(() => {
      setRevealed((r) => Math.min(total, r + perStep));
    }, stepMs);
    return () => window.clearInterval(timer);
  }, [done, id, total]);

  const skip = useCallback(() => setRevealed(total), [total]);
  // Replays the animation on demand (hidden when reduced motion is preferred).
  const replay = useCallback(() => setRevealed(0), []);
  const canReplay = total > 0 && !prefersReducedMotion();
  return { revealed, done, skip, replay, canReplay };
}
