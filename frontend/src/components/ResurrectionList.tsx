import { useEffect, useState } from "react";
import { listResurrections, type ResurrectionSummary } from "../api";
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

export function ResurrectionList({
  refreshKey,
  activeId,
}: {
  refreshKey: number;
  activeId: string | null;
}) {
  const [entries, setEntries] = useState<SourceEntry[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [shown, setShown] = useState(PAGE_SIZE);
  const [showTests, setShowTests] = useState(false);

  const visible = (entries ?? []).filter((e) => showTests || !e.latest.is_test_run);

  useEffect(() => {
    let cancelled = false;
    listResurrections()
      .then((r) => {
        if (!cancelled) {
          setEntries(latestPerSource(r));
          setFailed(false);
        }
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [refreshKey]);

  return (
    <section aria-labelledby="past-heading" className="panel p-3">
      <h2 id="past-heading" className="label-caps mb-2">
        Past resurrections
      </h2>
      {failed && <p className="text-sm text-blood">Could not load past resurrections.</p>}
      {!failed && entries === null && <p className="text-sm text-dust">Loading…</p>}
      {entries !== null && entries.some((e) => e.latest.is_test_run) && (
        <button
          type="button"
          aria-pressed={showTests}
          onClick={() => setShowTests((s) => !s)}
          className="mb-2 text-xs text-ash hover:text-bone"
          data-testid="show-test-runs"
        >
          {showTests ? "Hide test runs" : "Show test runs"} ({entries.filter((e) => e.latest.is_test_run).length})
        </button>
      )}
      {entries !== null && entries.length === 0 && (
        <p className="text-sm text-dust">None yet. Upload a .dbf file to begin.</p>
      )}
      {entries !== null && visible.length > 0 && (
        <>
          <ul className="space-y-1">
            {visible.slice(0, shown).map(({ latest: r, uploads }) => {
              const active = r.id === activeId;
              return (
                <li key={r.source_sha256}>
                  <a
                    href={xrayHref(r.id)}
                    aria-current={active ? "true" : undefined}
                    title={`${r.source_filename} · SHA-256 ${r.source_sha256}`}
                    className={`block rounded-md border px-2.5 py-1.5 ${
                      active ? "border-ghost/50 bg-crypt" : "border-transparent hover:border-edge"
                    }`}
                  >
                    <span className="block truncate font-mono text-sm text-bone">{r.source_filename}</span>
                    <span className="block truncate text-xs text-ash">
                      {r.encoding}
                      {uploads > 1 ? ` · latest of ${uploads} uploads` : ""}
                    </span>
                    <span className="block text-xs text-dust">
                      <time dateTime={r.created_at}>{new Date(r.created_at).toLocaleString()}</time>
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
              className="mt-2 text-sm text-ghost hover:underline"
            >
              Show more ({visible.length - shown} older)
            </button>
          )}
        </>
      )}
    </section>
  );
}
