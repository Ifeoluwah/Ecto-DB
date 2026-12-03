import { useCallback, useEffect, useState } from "react";
import { ApiError, getProof, type Proof } from "../api";

export const VERIFY_TIMEOUT_MS = 30_000;

export type ProofState =
  | { kind: "loading" }
  | { kind: "ready"; proof: Proof }
  | { kind: "unavailable"; message: string } // 409: the source file is not stored, so it cannot be re-checked
  | { kind: "error"; message: string }; // failed or timed out: offer Retry

/**
 * Loads the re-checked verification (GET /proof) for a resurrection. The
 * backend runs all three checks in one request and reports no per-check
 * progress, so callers show one honest "verifying…" line while this is
 * loading. Times out after 30 s.
 */
export function useProof(id: string | null) {
  const [state, setState] = useState<ProofState>({ kind: "loading" });
  const [elapsedMs, setElapsedMs] = useState(0);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!id) return;
    let settled = false;
    const started = Date.now();
    const controller = new AbortController();
    setState({ kind: "loading" });
    setElapsedMs(0);
    const tick = window.setInterval(() => setElapsedMs(Date.now() - started), 100);
    const timeout = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      controller.abort();
      setState({ kind: "error", message: "verification did not complete (timed out after 30 s)" });
    }, VERIFY_TIMEOUT_MS);
    getProof(id, controller.signal)
      .then((proof) => {
        if (settled) return;
        settled = true;
        setState({ kind: "ready", proof });
      })
      .catch((err: unknown) => {
        if (settled) return;
        settled = true;
        if (err instanceof ApiError && err.status === 409) setState({ kind: "unavailable", message: err.detail });
        else setState({ kind: "error", message: "verification did not complete" });
      })
      .finally(() => {
        window.clearInterval(tick);
        window.clearTimeout(timeout);
        setElapsedMs(Date.now() - started);
      });
    return () => {
      settled = true;
      controller.abort();
      window.clearInterval(tick);
      window.clearTimeout(timeout);
    };
  }, [id, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { state, elapsedMs, retry };
}
