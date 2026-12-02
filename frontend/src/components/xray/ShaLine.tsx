import { useEffect, useState } from "react";

type CopyState = "idle" | "copied" | "failed";

export function ShaLine({ sha }: { sha: string }) {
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

  return (
    <p className="mt-1 flex min-w-0 items-center gap-2 text-xs">
      <span className="shrink-0 text-ash">Source SHA-256</span>
      <span data-testid="sha256" className="truncate font-mono text-bone" title={sha}>
        {sha}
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
