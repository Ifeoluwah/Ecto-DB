import { useEffect, useState } from "react";

/** SQL in a mono block with a Copy button. */
export function SqlBlock({ sql, label }: { sql: string; label?: string }) {
  const [copied, setCopied] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    if (copied === "idle") return;
    const t = window.setTimeout(() => setCopied("idle"), 2000);
    return () => window.clearTimeout(t);
  }, [copied]);
  const copy = async () => {
    try {
      if (!navigator.clipboard) throw new Error("no clipboard");
      await navigator.clipboard.writeText(sql);
      setCopied("copied");
    } catch {
      setCopied("failed");
    }
  };
  return (
    <div className="relative">
      {label && <p className="mb-1 text-[11px] uppercase tracking-wider text-zinc-400">{label}</p>}
      <pre
        data-testid="seance-sql"
        className="overflow-x-auto whitespace-pre-wrap break-words rounded-md border border-edge bg-crypt p-3 pr-20 font-mono text-[13px] text-bone"
      >
        {sql}
      </pre>
      <button
        type="button"
        onClick={copy}
        aria-label="Copy SQL"
        className={`absolute right-2 rounded border border-edge bg-panel px-2 py-0.5 text-xs text-ash hover:border-ghost/60 hover:text-bone ${
          label ? "top-7" : "top-2"
        }`}
      >
        {copied === "copied" ? "Copied" : copied === "failed" ? "Copy failed" : "Copy"}
      </button>
    </div>
  );
}
