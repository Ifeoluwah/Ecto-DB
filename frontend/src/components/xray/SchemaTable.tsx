import { useMemo, useState, type KeyboardEvent } from "react";
import type { Field } from "../../api";
import { fieldKey, postgresType } from "../../lib/byteMap";
import { RITUAL } from "../../lib/ritual";

export const COLLAPSED_ROWS = 8;

type Family = "all" | "text" | "numeric" | "date" | "logical";
const FAMILY_LABEL: Record<Family, string> = { all: "All", text: "Text", numeric: "Numeric", date: "Date", logical: "Logical" };

function family(type: string): Exclude<Family, "all"> | null {
  if (type === "C") return "text";
  if (type === "N" || type === "F") return "numeric";
  if (type === "D") return "date";
  if (type === "L") return "logical";
  return null;
}

/** The DBF type as declared in the field descriptor: C(15), N(12), N(12,1), D, L. */
export function dbfType(f: Field): string {
  if (f.type === "D" || f.type === "L") return f.type;
  return f.decimal_count > 0 ? `${f.type}(${f.length},${f.decimal_count})` : `${f.type}(${f.length})`;
}

// Types are categories, not states, so they share the neutral soft badge (design.md: one palette).
const NEUTRAL_PILL = "bg-white/5 text-zinc-300 border-white/10";
const PILL: Record<string, string> = {
  TEXT: NEUTRAL_PILL,
  NUMERIC: NEUTRAL_PILL,
  DATE: NEUTRAL_PILL,
  BOOLEAN: NEUTRAL_PILL,
};

export type SchemaRow = {
  index: number; // 1-based, declaration order
  field: Field;
  group: string;
  start: number; // byte position within the record (the deletion flag is byte 0)
  end: number;
  pgType: string; // the table's actual column type
};

export function schemaRows(fields: Field[], columnTypes: Map<string, string> | null): SchemaRow[] {
  let pos = 1;
  return fields.map((f, i) => {
    const row: SchemaRow = {
      index: i + 1,
      field: f,
      group: fieldKey(f.name),
      start: pos,
      end: pos + f.length - 1,
      // Prefer the live table's type; otherwise the type the loader created from the same rule.
      pgType: columnTypes?.get(f.column_name) ?? postgresType(f.type, f.fallback),
    };
    pos += f.length;
    return row;
  });
}

function matches(r: SchemaRow, q: string): boolean {
  if (!q) return true;
  const hay = [r.field.name, r.field.column_name, dbfType(r.field), r.field.type, r.pgType, family(r.field.type) ?? ""]
    .join(" ")
    .toLowerCase();
  return hay.includes(q.toLowerCase());
}

/**
 * Compact schema inspector: one row per field, exactly as read from the field
 * descriptors, with the column Lazarus created and its actual Postgres type.
 */
export function SchemaTable({
  fields,
  columnTypes,
  activeGroup,
  selectedGroup,
  onActivate,
  onSelect,
  animate = false,
}: {
  fields: Field[];
  columnTypes: Map<string, string> | null;
  activeGroup: string | null;
  selectedGroup: string | null;
  onActivate: (group: string | null, follow?: boolean) => void;
  /** "click" may scroll the page once to the hex view; "key" (arrows) never does. */
  onSelect: (group: string, via: "click" | "key") => void;
  animate?: boolean;
}) {
  const [query, setQuery] = useState("");
  const [chip, setChip] = useState<Family>("all");
  const [showAll, setShowAll] = useState(false);

  const rows = useMemo(() => schemaRows(fields, columnTypes), [fields, columnTypes]);
  const counts = useMemo(() => {
    const c: Record<Family, number> = { all: rows.length, text: 0, numeric: 0, date: 0, logical: 0 };
    for (const r of rows) {
      const fam = family(r.field.type);
      if (fam) c[fam] += 1;
    }
    return c;
  }, [rows]);

  const filtered = rows.filter((r) => (chip === "all" || family(r.field.type) === chip) && matches(r, query.trim()));
  const selected = filtered.find((r) => r.group === selectedGroup) ?? null;
  // Collapsed: the selected row stays pinned at the top, then the rest in order.
  const visible = showAll
    ? filtered
    : (selected ? [selected, ...filtered.filter((r) => r !== selected)] : filtered).slice(0, COLLAPSED_ROWS);
  const more = filtered.length > COLLAPSED_ROWS;

  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    if (filtered.length === 0) return;
    e.preventDefault();
    const at = filtered.findIndex((r) => r.group === selectedGroup);
    const next =
      at < 0 ? (e.key === "ArrowDown" ? 0 : filtered.length - 1) : Math.min(filtered.length - 1, Math.max(0, at + (e.key === "ArrowDown" ? 1 : -1)));
    onSelect(filtered[next].group, "key");
  };

  return (
    <section aria-labelledby="schema-heading" className="space-y-2" data-testid="schema">
      <div className="flex items-baseline justify-between gap-2">
        <h2 id="schema-heading" className="label-caps">
          Schema ({fields.length})
        </h2>
        <span className="text-[11px] text-dust">read from the field descriptors</span>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search name or type"
          aria-label="Search fields"
          className="min-w-0 flex-1 rounded-md border border-edge bg-crypt px-2 py-1 text-sm text-bone placeholder:text-dust"
        />
        <div className="flex flex-wrap gap-1" role="group" aria-label="Filter by type">
          {(Object.keys(FAMILY_LABEL) as Family[])
            .filter((f) => f === "all" || counts[f] > 0)
            .map((f) => (
              <button
                key={f}
                type="button"
                aria-pressed={chip === f}
                onClick={() => setChip(f)}
                data-testid={`chip-${f}`}
                className={`rounded-full border px-2 py-0.5 text-xs ${
                  chip === f ? "border-ghost bg-ghost/10 text-bone" : "border-edge text-ash hover:text-bone"
                }`}
              >
                {FAMILY_LABEL[f]} <span className="font-mono text-dust">{counts[f]}</span>
              </button>
            ))}
        </div>
      </div>

      <div
        tabIndex={0}
        role="grid"
        aria-label="Fields. Up and Down arrows step through them."
        aria-rowcount={filtered.length}
        onKeyDown={onKey}
        data-testid="schema-grid"
        className="relative overflow-hidden rounded-md border border-edge focus-visible:outline-2"
      >
        <table className="w-full table-fixed border-collapse text-left text-sm">
          <colgroup>
            <col className="w-7" />
            <col />
            <col className="w-[4.75rem]" />
            <col className="w-[5.75rem]" />
          </colgroup>
          <thead className="sr-only">
            <tr>
              <th scope="col">#</th>
              <th scope="col">Legacy field</th>
              <th scope="col">DBF type</th>
              <th scope="col">Postgres</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((r, i) => {
              const isSelected = r.group === selectedGroup;
              const isActive = r.group === activeGroup;
              const renamed = r.field.column_name !== r.field.name.toLowerCase();
              return (
                <tr
                  key={r.group}
                  tabIndex={-1}
                  data-testid={`field-row-${r.field.name}`}
                  data-group={r.group}
                  data-active={isActive ? "true" : "false"}
                  aria-current={isActive ? "true" : undefined}
                  aria-selected={isSelected}
                  onMouseEnter={() => onActivate(r.group)}
                  onMouseLeave={() => onActivate(null)}
                  onFocus={() => onActivate(r.group, true)}
                  onBlur={() => onActivate(null)}
                  onClick={() => onSelect(r.group, "click")}
                  style={animate ? { animationDelay: `${RITUAL.cardsStart + i * RITUAL.cardStagger}ms` } : undefined}
                  className={`cursor-pointer border-b border-edge/60 border-l-2 last:border-b-0 ${
                    isSelected ? "border-l-ghost bg-ghost/10" : isActive ? "border-l-transparent bg-ghost/5" : "border-l-transparent hover:bg-ghost/5"
                  }${animate ? " ritual-rise" : ""}`}
                >
                  <td className="px-2 py-1.5 text-right font-mono text-xs text-dust">{r.index}</td>
                  <td className="min-w-0 px-2 py-1.5">
                    <div className="truncate font-mono text-[13px] text-bone" title={r.field.name}>
                      {r.field.name}
                    </div>
                    <div className="mt-0.5 flex min-w-0 items-center gap-1">
                      <span className="shrink-0 rounded border border-edge px-1 font-mono text-[10px] leading-4 text-ash" data-testid="byte-range">
                        bytes {r.start}–{r.end}
                      </span>
                      <span
                        className="shrink-0 rounded border border-ghost/40 px-1 text-[10px] leading-4 text-ghost"
                        title="Name, type, length and decimals read from this field's descriptor in the file header"
                      >
                        header
                      </span>
                    </div>
                    {renamed && (
                      <div className="truncate font-mono text-xs text-dust" data-testid="pg-rename">
                        → {r.field.column_name}
                      </div>
                    )}
                  </td>
                  <td className="px-2 py-1.5">
                    <span className="rounded border border-edge bg-crypt px-1.5 py-0.5 font-mono text-xs text-bone" data-testid="dbf-type">
                      {dbfType(r.field)}
                    </span>
                  </td>
                  <td className="px-2 py-1.5">
                    <span
                      data-testid="pg-type"
                      title={`Column ${r.field.column_name} in Postgres`}
                      className={`rounded-full border px-2 py-0.5 font-mono text-[11px] ${PILL[r.pgType] ?? "border-edge text-ash"}`}
                    >
                      {r.pgType}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {visible.length === 0 && <p className="px-3 py-3 text-sm text-ash">No fields match.</p>}
        {!showAll && more && (
          <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-panel to-transparent" />
        )}
      </div>

      <p className="text-xs text-ash" data-testid="schema-footer">
        <span>
          {more && !showAll
            ? `${COLLAPSED_ROWS} of ${filtered.length} ${filtered.length === rows.length ? "fields" : "matching fields"}`
            : `${filtered.length} ${filtered.length === rows.length ? "fields" : `of ${rows.length} fields`}`}
        </span>
        {more && (
          <span>
            <span aria-hidden="true"> · </span>
            <button type="button" onClick={() => setShowAll((s) => !s)} className="text-ghost hover:underline">
              {showAll ? "Show fewer" : "Show all"}
            </button>
          </span>
        )}
      </p>
    </section>
  );
}
