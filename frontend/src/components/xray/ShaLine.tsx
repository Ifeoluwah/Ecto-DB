import { useEffect, useState } from "react";
import { scramble } from "../../lib/ritual";

type CopyState = "idle" | "copied" | "failed";

/**
 * Source SHA-256 with a copy button. During the ritual (`resolve` < 1) the
 * real hash stays in the DOM, transparent, so it keeps its width and remains
 * readable to assistive tech; an aria-hidden overlay shows it resolving out of
 * random hex characters, left to right.
 */
export function ShaLine({ sha, resolve = 1 }: { sha: string; resolve?: number }) {
  const [copy, setCopy] = useState<CopyState>("idle");

  useEffect(() => {
    if (copy === "idle") return;
    const t = window.setTimeout(() => setCopy("idle"), 2000);
    return () => window.clearTimeout(t);
  }, [copy]);

  const onCopy = async () => {
    try {
      if (!navigator.clipboard) throw new Error("clipboard unavailable");
      await navigator.clipboard.writeText(sha);
      setCopy("copied");
    } catch {
      setCopy("failed");
    }
  };

  const resolving = resolve < 1;
  const overlay = resolve <= 0 ? "·".repeat(sha.length) : scramble(sha, resolve);

  return (
    <p className="mt-1 flex min-w-0 items-center gap-2 text-xs">
      <span className="shrink-0 text-ash">Source SHA-256</span>
      <span className="relative min-w-0 truncate">
        <span
          data-testid="sha256"
          data-resolved={resolving ? "false" : "true"}
          className="font-mono text-bone"
          title={sha}
          style={resolving ? { color: "transparent" } : undefined}
        >
          {sha}
        </span>
        {resolving && (
          <span
            aria-hidden="true"
            data-testid="sha256-scramble"
            className={`absolute inset-0 truncate font-mono ${resolve <= 0 ? "text-dust" : "text-ghost"}`}
          >
            {overlay}
          </span>
        )}
      </span>
      <button
        type="button"
        onClick={onCopy}
        aria-label="Copy SHA-256"
        className="shrink-0 rounded border border-edge px-1.5 py-0.5 text-ash hover:border-ghost/60 hover:text-bone"
      >
        {copy === "copied" ? "Copied" : copy === "failed" ? "Copy failed" : "Copy"}
      </button>
      <span aria-live="polite" className="sr-only">
        {copy === "copied" ? "SHA-256 copied" : copy === "failed" ? "Could not copy" : ""}
      </span>
    </p>
  );
}
