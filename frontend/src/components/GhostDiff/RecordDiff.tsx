import { useMemo, useState, type FormEvent } from "react";
import { getGhost, type GhostField, type GhostPage, type GhostRecord } from "../../api";
import { CLASS_LABEL, visible as showValue } from "./RealTools";

export const ROW_CAP = 10;

export type Segment = { kind: "text"; text: string } | { kind: "pad"; char: " " | "\x00"; count: number };

/** Split leading and trailing runs of space / NUL padding out of a raw value, so they render as badges. */
export function paddingSegments(raw: string): Segment[] {
  const runs = (s: string, fromEnd: boolean): Segment[] => {
    const out: Segment[] = [];
    let i = 0;
    const chars = fromEnd ? [...s].reverse() : [...s];
    while (i < chars.length && (chars[i] === " " || chars[i] === "\x00")) {
      const ch = chars[i] as " " | "\x00";
      let n = 0;
      while (i < chars.length && chars[i] === ch) {
        n++;
        i++;
      }
      out.push({ kind: "pad", char: ch, count: n });
    }
    return fromEnd ? out.reverse() : out;
  };
  const lead = runs(raw, false);
  const leadLen = lead.reduce((n, s) => n + (s.kind === "pad" ? s.count : 0), 0);
  if (leadLen === raw.length) return lead; // all padding
  const trail = runs(raw, true);
  const trailLen = trail.reduce((n, s) => n + (s.kind === "pad" ? s.count : 0), 0);
  const middle = raw.slice(leadLen, raw.length - trailLen);
  return [...lead, { kind: "text", text: middle }, ...trail];
}

function Pad({ char, count }: { char: " " | "\x00"; count: number }) {
  return (
    <span
      data-testid="pad-badge"
      className="mx-0.5 inline-block rounded border border-white/10 bg-white/5 px-1 align-middle font-mono text-[10px] leading-4 text-zinc-400"
      title={`${count} padding ${char === " " ? "space" : "NUL"} byte${count === 1 ? "" : "s"}`}
    >
      {count}× {char === " " ? "space" : "NUL"}
    </span>
  );
}

function RawValue({ f }: { f: GhostField }) {
  return (
    <span className="block min-w-0 truncate font-mono text-[13px] text-ghost" title={f.raw_hex ?? "raw bytes withheld (PII)"} data-testid="raw-value">
      {paddingSegments(f.raw_text).map((s, i) =>
        s.kind === "pad" ? <Pad key={i} char={s.char} count={s.count} /> : <span key={i}>{s.text}</span>
      )}
    </span>
  );
}

const typed = (f: GhostField) => (f.typed_is_null ? "NULL" : typeof f.typed === "boolean" ? String(f.typed) : String(f.typed));

/** Fields in this record a real tool altered: all of them when a tool left the record out. */
export function brokenFields(rec: GhostRecord): GhostField[] {
  return rec.real_missing.length > 0 ? rec.fields : rec.fields.filter((f) => f.real.length > 0);
}

const names = (list: string[]) =>
  list.length === 1 ? list[0] : `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`;

export function RecordDiff({
  id,
  initial,
  affectedRows,
  totalRecords,
}: {
  id: string;
  initial: GhostPage;
  affectedRows: number[];
  totalRecords: number;
}) {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(initial);
  const [row, setRow] = useState(initial.records[0]?.row ?? 1);
  const [filter, setFilter] = useState<"real" | "all">("real");
  const [query, setQuery] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [jump, setJump] = useState("");
  const [error, setError] = useState<string | null>(null);
  const affected = useMemo(() => new Set(affectedRows), [affectedRows]);

  const rec = page.records.find((r) => r.row === row) ?? page.records[0];
  const goTo = async (n: number) => {
    setError(null);
    setShowAll(false);
    if (page.records.some((r) => r.row === n)) {
      setRow(n);
      return;
    }
    try {
      const next = await getGhost(id, n);
      setPage(next);
      setRow(next.records[0]?.row ?? n);
    } catch {
      setError(`Could not load row ${n}.`);
    }
  };
  const nextAffected = affectedRows.find((r) => r > (rec?.row ?? 0)) ?? null;

  const onJump = (e: FormEvent) => {
    e.preventDefault();
    const n = Number.parseInt(jump, 10);
    if (Number.isFinite(n) && n >= 1 && n <= totalRecords) void goTo(n);
  };

  const broken = rec ? brokenFields(rec) : [];
  const base = rec ? (filter === "real" ? broken : rec.fields) : [];
  const q = query.trim().toLowerCase();
  const matching = q ? base.filter((f) => f.field.toLowerCase().includes(q) || f.column.toLowerCase().includes(q)) : base;
  const visible = showAll ? matching : matching.slice(0, ROW_CAP);

  return (
    <section aria-label="Record-by-record diff" className="panel overflow-hidden" data-testid="record-diff">
      <button
        type="button"
        aria-expanded={open}
        aria-controls="record-diff-body"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center justify-between px-4 py-2.5 text-left text-sm text-bone hover:bg-white/[0.03]"
      >
        <span>
          Inspect record-by-record diff <span className="text-zinc-400">· Row {rec?.row ?? 1} of {totalRecords.toLocaleString("en-US")}</span>
        </span>
        <span aria-hidden="true" className={`text-zinc-400 transition-transform duration-150 ${open ? "rotate-180" : ""}`}>
          ▾
        </span>
      </button>

      {open && rec && (
        <div id="record-diff-body" className="space-y-3 border-t border-white/5 p-4">
          <div className="flex flex-wrap items-center gap-2">
            <ul className="flex flex-wrap gap-1" aria-label="Records">
              {page.records.map((r) => (
                <li key={r.row}>
                  <button
                    type="button"
                    aria-pressed={r.row === rec.row}
                    onClick={() => void goTo(r.row)}
                    data-affected={affected.has(r.row) ? "true" : "false"}
                    title={affected.has(r.row) ? "A real tool altered or left out this record" : undefined}
                    className={`relative rounded border px-2 py-0.5 font-mono text-xs ${
                      r.row === rec.row ? "border-ghost bg-ghost/10 text-bone" : "border-edge text-ash hover:text-bone"
                    }`}
                  >
                    {r.row}
                    {r.deleted ? "*" : ""}
                    {affected.has(r.row) && (
                      <span aria-hidden="true" data-testid="affected-dot" className="absolute -right-0.5 -top-0.5 h-1.5 w-1.5 rounded-full bg-blood" />
                    )}
                  </button>
                </li>
              ))}
            </ul>
            <form onSubmit={onJump} className="flex items-center gap-1.5 text-xs">
              <label htmlFor="ghost-row" className="text-zinc-400">
                Row
              </label>
              <input
                id="ghost-row"
                type="number"
                min={1}
                max={totalRecords}
                value={jump}
                onChange={(e) => setJump(e.target.value)}
                className="w-20 rounded border border-edge bg-crypt px-1.5 py-0.5 font-mono text-bone"
              />
              <button type="submit" className="rounded border border-edge px-2 py-0.5 text-bone hover:border-ghost/60">
                Go
              </button>
            </form>
            <button
              type="button"
              disabled={nextAffected === null}
              onClick={() => nextAffected !== null && void goTo(nextAffected)}
              className="rounded border border-edge px-2 py-0.5 text-xs text-bone hover:border-ghost/60 disabled:opacity-40"
            >
              Next affected record →
            </button>
          </div>
          {error && <p role="alert" className="text-xs text-blood">{error}</p>}

          <div className="flex flex-wrap items-center gap-2">
            <div role="group" aria-label="Show fields" className="flex gap-1">
              <button
                type="button"
                aria-pressed={filter === "real"}
                onClick={() => { setFilter("real"); setShowAll(false); }}
                className={`rounded-full border px-2.5 py-0.5 text-xs ${filter === "real" ? "border-blood/60 bg-blood/10 text-bone" : "border-edge text-ash"}`}
              >
                Fields a real tool altered ({broken.length})
              </button>
              <button
                type="button"
                aria-pressed={filter === "all"}
                onClick={() => { setFilter("all"); setShowAll(false); }}
                className={`rounded-full border px-2.5 py-0.5 text-xs ${filter === "all" ? "border-ghost bg-ghost/10 text-bone" : "border-edge text-ash"}`}
              >
                All fields ({rec.fields.length})
              </button>
            </div>
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search fields"
              aria-label="Search fields in this record"
              className="min-w-0 flex-1 rounded border border-edge bg-crypt px-2 py-0.5 text-xs text-bone placeholder:text-dust"
            />
          </div>

          {rec.real_missing.length > 0 && (
            <p className="text-xs text-blood" data-testid="dropped-note">
              Row {rec.row}{rec.deleted ? " is flagged deleted in the source" : ""}: {names(rec.real_missing)} left it out.
              {rec.deleted ? " Lazarus keeps it, flagged." : " Lazarus keeps it."}
            </p>
          )}

          <table className="w-full table-fixed border-collapse text-left text-sm" data-testid="diff-table">
            <colgroup>
              <col className="w-[34%]" />
              <col className="w-[33%]" />
              <col className="w-[33%]" />
            </colgroup>
            <thead>
              <tr className="border-b border-white/5 text-[11px] uppercase tracking-wider text-zinc-400">
                <th scope="col" className="px-2 py-1 font-medium">Field</th>
                <th scope="col" className="px-2 py-1 font-medium">Raw DBF</th>
                <th scope="col" className="px-2 py-1 font-medium">→ Postgres</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((f) => (
                <tr key={f.field} data-testid={`diff-row-${f.field}`} className="border-b border-white/5 align-top last:border-b-0">
                  <td className="min-w-0 px-2 py-1.5">
                    <span className="block truncate font-mono text-[13px] text-bone" title={f.field}>
                      {f.field} <span className="text-dust">{f.type}</span>
                    </span>
                    {f.real.map((x) => (
                      <span
                        key={x.tool}
                        className="block truncate font-mono text-[11px] text-blood"
                        data-testid="real-cell"
                        title={`${x.name}: ${CLASS_LABEL[x.class]}`}
                      >
                        {x.name} → {showValue(x.value)}
                      </span>
                    ))}
                  </td>
                  <td className="crt min-w-0 bg-crypt px-2 py-1.5">
                    <RawValue f={f} />
                  </td>
                  <td className="min-w-0 px-2 py-1.5">
                    <span className={`block truncate font-mono text-[13px] ${f.typed_is_null ? "text-dust" : "text-bone"}`} data-testid="typed-value">
                      {typed(f)}
                    </span>
                    <span className="block truncate text-[10px] text-dust">
                      {f.pg_type}
                      {f.chips.length ? ` · ${f.chips.join(" · ")}` : ""}
                      {f.pii_withheld ? " · PII withheld" : ""}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {visible.length === 0 && (
            <p className="text-xs text-zinc-400" data-testid="diff-empty">
              {filter === "real" && !q ? "No real tool altered any field in this record." : "No fields match."}
            </p>
          )}
          {matching.length > ROW_CAP && (
            <button type="button" onClick={() => setShowAll((s) => !s)} className="text-xs text-ghost hover:underline">
              {showAll ? "Show fewer" : `Show all (${matching.length})`}
            </button>
          )}
          <p className="text-[11px] text-dust">Values are PII-redacted. * marks a record flagged deleted in the source.</p>
        </div>
      )}
    </section>
  );
}
