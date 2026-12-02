import { useEffect, useState } from "react";
import { listResurrections, type ResurrectionSummary } from "../api";
import { xrayHref } from "../router";

export const PAGE_SIZE = 25;

export function ResurrectionList({
  refreshKey,
  activeId,
}: {
  refreshKey: number;
  activeId: string | null;
}) {
  const [rows, setRows] = useState<ResurrectionSummary[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [shown, setShown] = useState(PAGE_SIZE);

  useEffect(() => {
    let cancelled = false;
    listResurrections()
      .then((r) => {
        if (!cancelled) {
          setRows(r);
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
    <section aria-labelledby="past-heading" className="panel p-4">
      <h2 id="past-heading" className="label-caps mb-3">
        Past resurrections
      </h2>
      {failed && <p className="text-sm text-blood">Could not load past resurrections.</p>}
      {!failed && rows === null && <p className="text-sm text-dust">Loading…</p>}
      {rows !== null && rows.length === 0 && (
        <p className="text-sm text-dust">None yet. Upload a .dbf file to begin.</p>
      )}
      {rows !== null && rows.length > 0 && (
        <>
          <ul className="space-y-1">
            {rows.slice(0, shown).map((r) => {
              const active = r.id === activeId;
              return (
                <li key={r.id}>
                  <a
                    href={xrayHref(r.id)}
                    aria-current={active ? "true" : undefined}
                    className={`block rounded-md border px-3 py-2 ${
                      active ? "border-ghost/50 bg-crypt" : "border-transparent hover:border-edge"
                    }`}
                  >
                    <span className="block truncate font-mono text-sm text-bone">{r.source_filename}</span>
                    <span className="block truncate text-xs text-ash">
                      {r.target_table} · {r.encoding}
                    </span>
                    <span className="block text-xs text-dust">
                      <time dateTime={r.created_at}>{new Date(r.created_at).toLocaleString()}</time>
                    </span>
                  </a>
                </li>
              );
            })}
          </ul>
          {rows.length > shown && (
            <button
              type="button"
              onClick={() => setShown((n) => n + PAGE_SIZE)}
              className="mt-3 text-sm text-ghost hover:underline"
            >
              Show more ({rows.length - shown} older)
            </button>
          )}
        </>
      )}
    </section>
  );
}
