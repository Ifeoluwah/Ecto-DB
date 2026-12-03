import type { NaiveExample, NaiveRule, NaiveSimulation } from "../../api";
import { Badge } from "../Badge";

const show = (v: unknown) => (v === null || v === undefined ? "NULL" : String(v));

/** Card copy per rule; every number comes from the simulation. */
export const RULE_CARD: Record<NaiveRule["id"], { label: string; tag: string; naiveSide: string }> = {
  encoding: { label: "Encoding garbled", tag: "undeclared → cp1252", naiveSide: "Naive (cp1252)" },
  leading_zeros: { label: "Leading zeros lost", tag: "text → int", naiveSide: "Naive (text → int)" },
  float: { label: "Precision drift", tag: "float64", naiveSide: "Naive (float64)" },
  deleted: { label: "Deleted rows dropped", tag: "Lazarus: kept + flagged", naiveSide: "Naive (dropped)" },
};

/** The first altered value, preferring an encoding example (the most visible). */
export function firstAffected(sim: NaiveSimulation): { rule: NaiveRule; example: NaiveExample } | null {
  for (const id of ["encoding", "leading_zeros", "float", "deleted"] as const) {
    const rule = sim.rules.find((r) => r.id === id);
    if (rule && rule.count > 0 && rule.examples[0]) return { rule, example: rule.examples[0] };
  }
  return null;
}

export const encodingLabel = (e: string) => (e.toLowerCase().replace(/[-_]/g, "") === "utf8" ? "UTF-8" : e);

export function NaiveHero({ sim }: { sim: NaiveSimulation }) {
  const first = firstAffected(sim);
  return (
    <section aria-labelledby="naive-heading" className="panel space-y-3 p-5" data-testid="naive-hero">
      <Badge tone="inferred" title="A simulation of common naive import rules applied to the same bytes; nothing is loaded">
        {sim.label} (model)
      </Badge>
      <h2 id="naive-heading" className="text-2xl font-bold leading-snug text-bone" data-testid="naive-headline">
        {sim.headline}
      </h2>
      <ul className="grid grid-cols-2 gap-2 md:grid-cols-4" aria-label="Naive import rules">
        {sim.rules.map((r) => {
          const card = RULE_CARD[r.id];
          return (
            <li
              key={r.id}
              data-testid={`rule-${r.id}`}
              title={r.explains}
              className="rounded-md border border-white/5 bg-white/[0.02] px-3 py-2"
            >
              <p className={`font-mono text-2xl tabular-nums leading-tight ${r.count > 0 ? "text-blood" : "text-ghost"}`} data-testid="rule-count">
                {r.count.toLocaleString("en-US")}
              </p>
              <p className="text-sm text-bone">{card.label}</p>
              <p className="font-mono text-[10px] text-dust" data-testid="rule-tag">
                {card.tag}
              </p>
            </li>
          );
        })}
      </ul>
      {first && (
        <div className="flex overflow-hidden rounded-md border border-white/5 text-sm" data-testid="naive-vs-lazarus">
          <div className="crt min-w-0 flex-1 bg-crypt px-3 py-2">
            <p className="text-[11px] uppercase tracking-wider text-zinc-400" data-testid="naive-side">
              {RULE_CARD[first.rule.id].naiveSide}
            </p>
            <p className="truncate font-mono text-blood" data-testid="naive-value" title={show(first.example.naive)}>
              {show(first.example.naive)}
            </p>
          </div>
          <div aria-hidden="true" className="w-px bg-white/10" />
          <div className="min-w-0 flex-1 px-3 py-2">
            <p className="text-[11px] uppercase tracking-wider text-zinc-400" data-testid="lazarus-side">
              Lazarus ({encodingLabel(sim.lazarus_encoding)} · row {first.example.row}
              {first.example.column ? ` · ${first.example.column.toUpperCase()}` : ""})
            </p>
            <p className="truncate font-mono text-ghost" data-testid="lazarus-value" title={show(first.example.lazarus)}>
              {show(first.example.lazarus)}
            </p>
          </div>
        </div>
      )}
    </section>
  );
}
