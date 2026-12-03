import { useState } from "react";
import type { ResurrectionSummary } from "../api";
import { relativeTime } from "../lib/time";
import { xrayHref } from "../router";

export const PAGE_SIZE = 25;

export type SourceEntry = { latest: ResurrectionSummary; uploads: number };

/** One entry per source file (by SHA-256), keeping the most recent upload. */
export function latestPerSource(rows: ResurrectionSummary[]): SourceEntry[] {
  const sorted = [...rows].sort((a, b) => b.created_at.localeCompare(a.created_at));
  const bySha = new Map<string, SourceEntry>();
  for (const r of sorted) {
    const entry = bySha.get(r.source_sha256);
    if (entry) entry.uploads += 1;
    else bySha.set(r.source_sha256, { latest: r, uploads: 1 });
  }
  return [...bySha.values()];
}

/**
 * The History list (inside the drawer): one compact row per source file, the
 * latest upload linked. Test-suite runs are hidden behind a toggle, never deleted.
 */
export function ResurrectionList({
  entries,
  failed,
  activeId,
  onPick,
}: {
  entries: SourceEntry[] | null; // null while loading
  failed: boolean;
  activeId: string | null; // the current resurrection
  onPick?: () => void;
}) {
  const [shown, setShown] = useState(PAGE_SIZE);
  const [showTests, setShowTests] = useState(false);
  const visible = (entries ?? []).filter((e) => showTests || !e.latest.is_test_run);
  const tests = (entries ?? []).filter((e) => e.latest.is_test_run).length;

  return (
    <div className="space-y-2">
      {failed && <p className="px-3 text-sm text-blood">Could not load past resurrections.</p>}
      {!failed && entries === null && <p className="px-3 text-sm text-zinc-400">Loading…</p>}
      {entries !== null && tests > 0 && (
        <button
          type="button"
          aria-pressed={showTests}
          onClick={() => setShowTests((s) => !s)}
          className="mx-3 text-xs text-zinc-400 hover:text-bone"
          data-testid="show-test-runs"
        >
          {showTests ? "Hide test runs" : "Show test runs"} ({tests})
        </button>
      )}
      {entries !== null && entries.length === 0 && (
        <p className="px-3 text-sm text-zinc-400">None yet. Upload a .dbf file to begin.</p>
      )}
      {entries !== null && visible.length > 0 && (
        <>
          <ul className="divide-y divide-white/5">
            {visible.slice(0, shown).map(({ latest: r, uploads }) => {
              const active = r.id === activeId;
              return (
                <li key={r.source_sha256}>
                  <a
                    href={xrayHref(r.id)}
                    onClick={onPick}
                    aria-current={active ? "true" : undefined}
                    title={`${r.source_filename} · SHA-256 ${r.source_sha256}`}
                    data-testid="history-row"
                    className={`block px-3 py-2 ${
                      active ? "bg-emerald-500/[0.06] shadow-[inset_2px_0_0_0_rgba(110,231,183,0.9)]" : "hover:bg-white/[0.03]"
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="min-w-0 flex-1 truncate font-mono text-sm text-zinc-100">{r.source_filename}</span>
                      <span className="shrink-0 rounded border border-white/10 bg-white/5 px-1.5 font-mono text-[10px] uppercase leading-4 text-zinc-300" data-testid="history-encoding">
                        {r.encoding}
                      </span>
                      {uploads > 1 && (
                        <span className="shrink-0 font-mono text-[11px] tabular-nums text-zinc-400" data-testid="history-uploads" title={`latest of ${uploads} uploads`}>
                          {uploads}×
                        </span>
                      )}
                    </span>
                    <span className="mt-0.5 block text-xs text-zinc-400">
                      <time dateTime={r.created_at} data-testid="history-time">{relativeTime(r.created_at)}</time>
                    </span>
                  </a>
                </li>
              );
            })}
          </ul>
          {visible.length > shown && (
            <button
              type="button"
              onClick={() => setShown((n) => n + PAGE_SIZE)}
              className="mx-3 text-sm text-ghost hover:underline"
            >
              Show more ({visible.length - shown} older)
            </button>
          )}
        </>
      )}
    </div>
  );
}
