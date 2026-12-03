import { useState } from "react";
import type { AuditTrail } from "../../api";

/**
 * The audit trail as a one-line footer: this query's query_audit_log seq (or
 * the latest), the hash-chain check, and the last few rows behind History.
 */
export function AuditStrip({
  trail,
  error,
  seq,
}: {
  trail: AuditTrail | null;
  error: string | null;
  seq: number | null;
}) {
  const [open, setOpen] = useState(false);
  const shownSeq = seq ?? trail?.entries[0]?.seq ?? null;
  return (
    <footer aria-label="Audit trail" className="panel px-3 py-2 text-xs" data-testid="audit-strip">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {error && <span className="text-ash">Audit trail unavailable: {error}</span>}
        {trail && (
          <>
            <span className="text-ash" data-testid="audit-seq" title={seq !== null ? "This query's audit row" : "Latest audit row"}>
              Audit {shownSeq !== null ? `#${shownSeq}` : "(empty)"}
            </span>
            <span className="text-dust" aria-hidden="true">
              ·
            </span>
            <span
              data-testid="chain-status"
              title={trail.note}
              className={`font-medium ${trail.chain_intact ? "text-ghost" : "text-blood"}`}
            >
              {trail.chain_intact ? "chain intact ✓" : `chain broken at #${trail.first_broken_seq}`}
            </span>
            <span className="text-dust" aria-hidden="true">
              ·
            </span>
            <button
              type="button"
              aria-expanded={open}
              aria-controls="audit-history"
              onClick={() => setOpen((o) => !o)}
              className="text-ash hover:text-bone"
            >
              History {open ? "▴" : "▾"}
            </button>
          </>
        )}
      </div>
      {trail && open && (
        <ol id="audit-history" className="mt-2 flex flex-wrap gap-2">
          {trail.entries.map((e) => (
            <li
              key={e.seq}
              data-testid="audit-entry"
              data-status={e.status}
              title={e.sql_snippet}
              className="min-w-0 max-w-[18rem] rounded-md border border-edge px-2.5 py-1.5"
            >
              <span className={`font-medium ${e.status === "allowed" ? "text-ghost" : "text-blood"}`}>{e.status}</span>
              <span className="text-ash">
                {" "}
                · #{e.seq} · {e.source}
                {e.duration_ms !== null ? ` · ${e.duration_ms} ms` : ""}
                {e.row_count !== null ? ` · ${e.row_count} rows` : ""}
              </span>
              <span className="mt-0.5 block truncate font-mono text-bone">{e.sql_snippet || "(empty)"}</span>
            </li>
          ))}
        </ol>
      )}
    </footer>
  );
}
