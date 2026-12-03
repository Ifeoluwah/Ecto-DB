import type { AuditTrail } from "../../api";

/** The last few query_audit_log rows and the hash-chain check. */
export function AuditStrip({ trail, error }: { trail: AuditTrail | null; error: string | null }) {
  return (
    <section aria-labelledby="audit-heading" className="panel p-4" data-testid="audit-strip">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 id="audit-heading" className="label-caps">
          Audit trail
        </h2>
        {trail && (
          <span
            data-testid="chain-status"
            title={trail.note}
            className={`text-xs font-medium ${trail.chain_intact ? "text-ghost" : "text-blood"}`}
          >
            {trail.chain_intact ? "hash chain intact ✓" : `hash chain broken at seq ${trail.first_broken_seq}`}
          </span>
        )}
      </div>
      {error && <p className="text-sm text-ash">Audit trail unavailable: {error}</p>}
      {trail && (
        <ol className="flex flex-wrap gap-2">
          {trail.entries.map((e) => (
            <li
              key={e.seq}
              data-testid="audit-entry"
              data-status={e.status}
              title={e.sql_snippet}
              className="min-w-0 max-w-[18rem] rounded-md border border-edge px-2.5 py-1.5 text-xs"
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
    </section>
  );
}
