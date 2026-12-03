import { useState, type ReactNode } from "react";
import { ApiError, reverify, rewriteHistory, type RewriteHistoryResult, type ReverifyResult } from "../../api";

function message(err: unknown): string {
  if (err instanceof ApiError) return `HTTP ${err.status}: ${err.detail}`;
  return "Could not reach the Lazarus DB API.";
}

const show = (v: unknown) => (v === null || v === undefined ? "NULL" : String(v));

/**
 * "Re-verify against source": re-parses the stored source file and compares it
 * with the current table. A mismatch cracks the certificate (via onResult) and
 * names each row and column. Also the optional "Try to rewrite history" demo.
 */
export function Reverify({ id, onResult, aside }: { id: string; onResult: (ok: boolean) => void; aside?: ReactNode }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ReverifyResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rewrite, setRewrite] = useState<RewriteHistoryResult | null>(null);

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await reverify(id);
      setResult(r);
      onResult(r.ok);
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  };

  const tryRewrite = async () => {
    try {
      setRewrite(await rewriteHistory());
    } catch (err) {
      setError(message(err));
    }
  };

  return (
    <div className="space-y-2 border-t border-white/5 pt-3" data-testid="reverify">
      {/* One footer row: the primary action, a muted demo link, and the audit chain at the end. */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2" data-testid="cert-footer">
        <button
          type="button"
          onClick={run}
          disabled={busy}
          title="Re-parse the stored source file and compare it with the table as it is now"
          className="rounded-md bg-ghost px-3 py-1 text-sm font-medium text-crypt disabled:opacity-40"
        >
          {busy ? "Re-verifying…" : "Re-verify"}
        </button>
        <button
          type="button"
          onClick={tryRewrite}
          title="Attempts an UPDATE on an audit row and shows Postgres's refusal"
          className="text-xs text-zinc-400 underline decoration-white/20 underline-offset-2 hover:text-zinc-200"
        >
          Try to rewrite history
        </button>
        {aside && <span className="ml-auto">{aside}</span>}
      </div>

      {error && (
        <p role="alert" className="text-sm text-blood">
          {error}
        </p>
      )}

      <div aria-live="polite">
        {result?.ok && (
          <p data-testid="reverify-ok" className="text-sm text-ghost">
            ✓ Re-verified now: {result.table_rows.toLocaleString("en-US")} rows and{" "}
            {result.compared_cells.toLocaleString("en-US")} values match the stored source file.
          </p>
        )}
        {result && !result.ok && (
          <div data-testid="reverify-failed" className="rounded-md border border-blood bg-crypt p-3 text-sm">
            <p className="font-medium text-blood">
              VERIFICATION FAILED · {result.mismatch_count.toLocaleString("en-US")} value
              {result.mismatch_count === 1 ? "" : "s"} no longer match the source
            </p>
            <ul className="mt-2 space-y-1">
              {result.mismatches.map((m, i) => (
                <li key={i} data-testid="mismatch" className="font-mono text-xs text-bone">
                  {m.column === "*" ? (
                    <>
                      row {m._lazarus_row}: {show(m.actual)}
                    </>
                  ) : (
                    <>
                      row {m._lazarus_row}, column {m.column}: expected <span className="text-ghost">{show(m.expected)}</span>, found{" "}
                      <span className="text-blood">{show(m.actual)}</span>
                    </>
                  )}
                </li>
              ))}
            </ul>
            {result.mismatch_count > result.mismatches.length && (
              <p className="mt-1 text-xs text-ash">Showing the first {result.mismatches.length}.</p>
            )}
          </div>
        )}
        {rewrite && (
          <div data-testid="rewrite-result" className="mt-2 rounded-md border border-edge bg-crypt p-3 text-sm">
            <p className={rewrite.refused ? "text-ghost" : "text-blood"}>
              {rewrite.refused ? "Refused by Postgres" : "Not refused (the transaction was rolled back)"}
              {rewrite.sqlstate ? ` · SQLSTATE ${rewrite.sqlstate}` : ""}
            </p>
            <p className="mt-1 font-mono text-xs text-bone">{rewrite.attempted}</p>
            <p className="mt-1 font-mono text-xs text-blood">{rewrite.message}</p>
            <p className="mt-1 text-xs text-ash">
              Attempted as {rewrite.role}. {rewrite.note}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
