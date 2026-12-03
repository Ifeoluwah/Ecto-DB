import { useEffect, useState } from "react";
import type { ProofState } from "../lib/useProof";
import { prefersReducedMotion } from "./xray/useRitual";

/** Three grey dots pulsing in turn while verification is pending. */
export function PendingDots() {
  return (
    <span
      role="img"
      aria-label="Verification checks pending"
      data-testid="check-dots-pending"
      className="flex items-center gap-1.5 rounded-full border border-edge px-2 py-1"
    >
      {["record_count", "checksum", "round_trip"].map((id, i) => (
        <span
          key={id}
          data-testid={`dot-${id}`}
          data-state="pending"
          className="dot-pulse inline-block h-2.5 w-2.5 rounded-full bg-dust"
          style={{ animationDelay: `${i * 180}ms` }}
        />
      ))}
    </span>
  );
}

/**
 * The verifying state. The backend runs the three checks in one request and
 * reports no per-check progress, so this names no stage: one honest line with
 * the real workload (records × fields) and the elapsed time.
 */
export function VerifyingLine({ records, fields, elapsedMs }: { records: number | null; fields: number; elapsedMs: number }) {
  const workload =
    records !== null && Number.isFinite(records)
      ? ` ${records.toLocaleString("en-US")} record${records === 1 ? "" : "s"} × ${fields.toLocaleString("en-US")} field${fields === 1 ? "" : "s"}`
      : "";
  return (
    <p className="flex items-center gap-3 font-mono text-xs" data-testid="verify-status" aria-live="polite">
      <span className="text-ash">verifying{workload}…</span>
      <span className="text-dust tabular-nums" data-testid="verify-elapsed" aria-hidden="true">
        {(elapsedMs / 1000).toFixed(1)} s
      </span>
    </p>
  );
}

export function VerifyError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <p className="flex items-center gap-3 text-xs" data-testid="verify-error" role="alert">
      <span className="text-blood">{message}</span>
      <button
        type="button"
        onClick={onRetry}
        className="rounded border border-edge px-2 py-0.5 text-bone hover:border-ghost/60"
      >
        Retry
      </button>
    </p>
  );
}

/**
 * True once the dots have had a moment to turn green or red, so the stamp
 * lands after them. Immediate with reduced motion.
 */
export function useLanded(state: ProofState): boolean {
  const done = state.kind === "ready" || state.kind === "unavailable";
  const [landed, setLanded] = useState(done);
  useEffect(() => {
    if (!done) {
      setLanded(false);
      return;
    }
    if (prefersReducedMotion()) {
      setLanded(true);
      return;
    }
    const t = window.setTimeout(() => setLanded(true), 320);
    return () => window.clearTimeout(t);
  }, [done]);
  return landed;
}
