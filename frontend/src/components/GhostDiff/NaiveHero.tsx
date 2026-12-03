import type { NaiveExample, NaiveSimulation } from "../../api";
import { Badge } from "../Badge";

const show = (v: unknown) => (v === null || v === undefined ? "NULL" : String(v));

/** The first altered value, preferring an encoding example (the most visible). */
export function firstAffected(sim: NaiveSimulation): { rule: string; example: NaiveExample } | null {
  const order = ["encoding", "leading_zeros", "float", "deleted"];
  for (const id of order) {
    const rule = sim.rules.find((r) => r.id === id);
    if (rule && rule.count > 0 && rule.examples[0]) return { rule: rule.title, example: rule.examples[0] };
  }
  return null;
}

export function NaiveHero({ sim }: { sim: NaiveSimulation }) {
  const first = firstAffected(sim);
  return (
    <section aria-labelledby="naive-heading" className="panel space-y-4 p-6" data-testid="naive-hero">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="inferred" title="A simulation of common naive import rules applied to the same bytes; nothing is loaded">
          {sim.label}
        </Badge>
      </div>
      <h2 id="naive-heading" className="max-w-4xl text-2xl font-bold leading-snug text-bone md:text-3xl" data-testid="naive-headline">
        {sim.headline}
      </h2>
      <ul className="grid gap-2 md:grid-cols-4" aria-label="Naive import rules">
        {sim.rules.map((r) => (
          <li key={r.id} data-testid={`rule-${r.id}`} className="rounded-md border border-edge p-3">
            <p className={`font-mono text-xl ${r.count > 0 ? "text-blood" : "text-ghost"}`}>{r.count.toLocaleString("en-US")}</p>
            <p className="text-sm text-bone">{r.title}</p>
            <p className="mt-1 text-xs text-ash">
              {r.unit === "records" ? "records" : "values"} · {r.explains}
            </p>
          </li>
        ))}
      </ul>
      {first && (
        <div className="grid gap-3 md:grid-cols-2" data-testid="naive-vs-lazarus">
          <div className="crt rounded-md border border-blood/50 bg-crypt p-4">
            <p className="text-xs uppercase tracking-wider text-ash">Naive import · {first.rule}</p>
            <p className="mt-1 break-words font-mono text-lg text-blood" data-testid="naive-value">
              {show(first.example.naive)}
            </p>
          </div>
          <div className="rounded-md border border-ghost/50 bg-panel p-4">
            <p className="text-xs uppercase tracking-wider text-ash">
              Lazarus · row {first.example.row}
              {first.example.column ? `, ${first.example.column}` : ""}
            </p>
            <p className="mt-1 break-words font-mono text-lg text-ghost" data-testid="lazarus-value">
              {show(first.example.lazarus)}
            </p>
          </div>
        </div>
      )}
    </section>
  );
}
