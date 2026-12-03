import type { FlaggedCell } from "../../api";

function display(value: unknown): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "boolean") return value ? "true" : "false";
  return String(value);
}

/**
 * Query results with a sticky header. Values arrive PII-redacted from the
 * tool layer and are shown as returned ([REDACTED:…]). Cells flagged by Ring 3
 * glitch briefly in red and are listed as quarantined: not followed.
 */
export function ResultTable({
  columns,
  rows,
  flagged,
  truncated,
  excluded,
}: {
  columns: string[];
  rows: unknown[][];
  flagged: FlaggedCell[];
  truncated: boolean;
  /** "row:column" keys of cells left out of the chart (redacted, flagged, empty or not a number). */
  excluded?: Set<string>;
}) {
  const flags = new Map(flagged.map((f) => [`${f.row_index}:${f.column}`, f]));
  return (
    <div className="space-y-3">
      <div className="max-h-[60vh] overflow-auto rounded-md border border-edge" data-testid="results">
        <table className="w-full border-collapse text-left font-mono text-[13px]">
          <thead>
            <tr>
              {columns.map((c) => (
                <th
                  key={c}
                  scope="col"
                  className="sticky top-0 z-10 border-b border-edge bg-panel px-3 py-2 text-xs font-medium uppercase tracking-wider text-ash"
                >
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, r) => (
              <tr key={r} className="border-b border-edge/60 last:border-b-0">
                {row.map((v, c) => {
                  const flag = flags.get(`${r}:${columns[c]}`);
                  const out = excluded?.has(`${r}:${columns[c]}`) ?? false;
                  const text = display(v);
                  return (
                    <td
                      key={c}
                      data-flagged={flag ? "true" : undefined}
                      data-excluded={out ? "true" : undefined}
                      title={
                        flag
                          ? `Flagged: ${flag.reasons.join("; ")}. Quarantined: not followed.`
                          : out
                            ? "Left out of the chart (redacted, empty or not a number). The value is shown as returned."
                            : undefined
                      }
                      className={`max-w-[28rem] px-3 py-1.5 align-top ${
                        flag
                          ? "glitch border border-blood/70 bg-blood/10 text-blood"
                          : v === null || v === undefined
                            ? "text-dust"
                            : "text-bone"
                      }`}
                    >
                      <span className="break-words" data-text={flag ? text : undefined}>
                        {text}
                      </span>
                      {out && !flag && (
                        <span className="ml-1 text-[10px] text-dust" aria-label="left out of the chart">
                          ∅ chart
                        </span>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 && <p className="px-3 py-4 text-sm text-ash">No rows.</p>}
      </div>
      {truncated && <p className="text-xs text-ash">Showing the first 200 rows (Ring 2 limit).</p>}
      {flagged.length > 0 && (
        <div role="note" aria-label="Quarantined cells" className="rounded-md border border-blood/50 bg-crypt p-3 text-sm">
          <p className="font-medium text-blood">
            {flagged.length} cell{flagged.length === 1 ? "" : "s"} quarantined: not followed
          </p>
          <ul className="mt-1 space-y-1 text-ash">
            {flagged.map((f) => (
              <li key={`${f.row_index}:${f.column}`}>
                Row {f.row_index + 1}, <span className="font-mono text-bone">{f.column}</span>: {f.reasons.join("; ")}
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-ash">
            This text came from a legacy file and looks like instructions to an AI. It is shown as data and was never
            followed.
          </p>
        </div>
      )}
    </div>
  );
}
