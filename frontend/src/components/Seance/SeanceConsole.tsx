import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  ApiError,
  demoResurrect,
  getAudit,
  getPresets,
  runPreset,
  seanceAsk,
  seanceSql,
  type AuditTrail,
  type SeancePreset,
  type SeanceResult,
} from "../../api";
import { planChart } from "../../lib/chart";
import { Badge } from "../Badge";
import { Chart } from "./Chart";
import { AuditStrip } from "./AuditStrip";
import { ResultTable } from "./ResultTable";
import { Rings } from "./Rings";
import { SqlBlock } from "./SqlBlock";

type Run = { kind: "idle" } | { kind: "running"; label: string } | { kind: "error"; message: string };

/** A preset's real outcome, set only after it has run. */
export type Outcome = "ran" | "flagged" | "blocked";

function message(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 503) return err.detail;
    if (err.status === 429) return err.detail;
    return `HTTP ${err.status}: ${err.detail}`;
  }
  return "Could not reach the Lazarus DB API. Check that the backend is running.";
}

export function outcomeOf(result: SeanceResult): Outcome {
  if (result.blocked) return "blocked";
  return result.flagged_cells.length > 0 ? "flagged" : "ran";
}

const OUTCOME: Record<Outcome, { dot: string; label: string }> = {
  ran: { dot: "bg-ghost", label: "ran" },
  flagged: { dot: "bg-amber", label: "ran, Ring 3 flagged cells" },
  blocked: { dot: "bg-blood", label: "blocked" },
};

const EXPECT_HINT: Record<SeancePreset["expect"], string> = {
  allowed: "expected to run",
  flagged: "expected: Ring 3 flags",
  "blocked:1": "expected: Ring 1 blocks",
};

/** "Groq · Kiro off": the engine that answered, then each one skipped, short. */
export function engineLabel(result: SeanceResult): string {
  if (!result.engine) return result.mode === "preset" ? "No engine · preset" : "No engine · your SQL";
  const skipped = (result.fallback_reason ?? "")
    .split("; ")
    .filter(Boolean)
    .map((part) => {
      const [name, ...rest] = part.split(": ");
      return rest.join(": ") === "disabled" ? `${name} off` : `${name} unavailable`;
    });
  return [result.engine, ...skipped].join(" · ");
}

export function engineTitle(result: SeanceResult): string {
  if (!result.engine) {
    return result.mode === "preset" ? "Pre-written preset query; no answer engine used." : "Your SQL, run as typed through the rings; no answer engine used.";
  }
  const parts = [`Answered by ${result.engine}${result.model ? ` (model ${result.model})` : ""}.`];
  if (result.fallback_reason) parts.push(`Skipped first: ${result.fallback_reason}.`);
  if (result.attempts === 2 && result.retry_reason) parts.push(`Second attempt; Ring 1 rejected the first: ${result.retry_reason}.`);
  return parts.join(" ");
}

function EngineBadge({ result }: { result: SeanceResult }) {
  return (
    <span data-testid="engine-badge" title={engineTitle(result)}>
      <Badge tone="neutral">{engineLabel(result)}</Badge>
    </span>
  );
}

const Sep = () => (
  <span className="text-dust" aria-hidden="true">
    ·
  </span>
);

function ResultPanel({ result }: { result: SeanceResult }) {
  const schema = result.answer_kind === "schema";
  const plan = useMemo(() => planChart(result), [result]);
  // A drawn chart comes first and the table folds behind "View table"; without one, the table shows.
  const charted = plan.kind !== "none" && plan.kind !== "note";
  const [showSql, setShowSql] = useState(result.mode === "sql");
  const [showTable, setShowTable] = useState(!charted);
  const heading = schema
    ? "Answer from schema"
    : result.blocked
      ? `Blocked by Ring ${result.blocked_ring}`
      : `${result.row_count.toLocaleString("en-US")} ${result.row_count === 1 ? "row" : "rows"}`;
  const excluded = charted ? plan.excluded : undefined;
  return (
    <section aria-labelledby="result-heading" className="panel space-y-2 p-3" data-testid="seance-result">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs" data-testid="result-header">
        <h2 id="result-heading" className={`text-sm font-medium ${result.blocked ? "text-blood" : "text-bone"}`}>
          {heading}
        </h2>
        {result.execution_ms !== null && result.execution_ms !== undefined && (
          <>
            <Sep />
            <span className="font-mono text-ash" data-testid="exec-time" title="Measured Ring 2 execution time (read-only transaction)">
              {result.execution_ms.toLocaleString("en-US", { maximumFractionDigits: 1 })} ms
            </span>
          </>
        )}
        <Sep />
        <EngineBadge result={result} />
        {result.preset?.explains && <span className="text-ash">{result.preset.explains}</span>}
        <span className="ml-auto flex items-center gap-3">
          {charted && (
            <button
              type="button"
              aria-expanded={showTable}
              aria-controls="result-table"
              onClick={() => setShowTable((s) => !s)}
              className="text-ash hover:text-bone"
            >
              View table {showTable ? "▴" : "▾"}
            </button>
          )}
          {result.sql && !result.blocked && (
            <button
              type="button"
              aria-expanded={showSql}
              aria-controls="result-sql"
              onClick={() => setShowSql((s) => !s)}
              className="text-ash hover:text-bone"
            >
              View SQL {showSql ? "▴" : "▾"}
            </button>
          )}
        </span>
      </div>
      {result.sql && !result.blocked && showSql && (
        <div id="result-sql">
          <SqlBlock sql={result.sql} />
        </div>
      )}
      {schema ? (
        <div data-testid="schema-answer" className="space-y-2 rounded-md border border-edge bg-crypt p-3">
          <p className="flex flex-wrap items-center gap-2">
            <Badge tone="inferred" title="Written by the answer engine from table and column metadata only">
              {result.schema_answer_label}
            </Badge>
            <Badge tone="inferred">Inferred</Badge>
          </p>
          <p className="whitespace-pre-wrap text-sm text-bone">{result.schema_answer}</p>
        </div>
      ) : (
        !result.blocked && (
          <>
            <Chart plan={plan} />
            {showTable && (
              <div id="result-table">
                <ResultTable
                  columns={result.columns}
                  rows={result.rows}
                  flagged={result.flagged_cells}
                  truncated={result.truncated}
                  excluded={excluded}
                />
              </div>
            )}
            {!showTable && result.truncated && (
              <p className="text-xs text-ash">Showing the first 200 rows (Ring 2 limit).</p>
            )}
          </>
        )
      )}
    </section>
  );
}

export function SeanceConsole() {
  const [input, setInput] = useState("");
  const [sqlMode, setSqlMode] = useState(false);
  const [run, setRun] = useState<Run>({ kind: "idle" });
  const [result, setResult] = useState<SeanceResult | null>(null);
  const [presets, setPresets] = useState<SeancePreset[] | null>(null);
  const [presetError, setPresetError] = useState<string | null>(null);
  const [outcomes, setOutcomes] = useState<Record<string, Outcome>>({});
  const [trail, setTrail] = useState<AuditTrail | null>(null);
  const [trailError, setTrailError] = useState<string | null>(null);
  const [raising, setRaising] = useState(false);

  const loadPresets = useCallback(async () => {
    try {
      setPresets(await getPresets());
      setPresetError(null);
    } catch (err) {
      setPresetError(message(err));
    }
  }, []);

  const loadAudit = useCallback(async () => {
    try {
      setTrail(await getAudit(5));
      setTrailError(null);
    } catch (err) {
      setTrailError(message(err));
    }
  }, []);

  useEffect(() => {
    void loadPresets();
    void loadAudit();
  }, [loadPresets, loadAudit]);

  const go = async (label: string, call: () => Promise<SeanceResult>, presetId?: string) => {
    if (run.kind === "running") return;
    setRun({ kind: "running", label });
    setResult(null);
    try {
      const r = await call();
      setResult(r);
      if (presetId) setOutcomes((o) => ({ ...o, [presetId]: outcomeOf(r) }));
      setRun({ kind: "idle" });
    } catch (err) {
      setRun({ kind: "error", message: message(err) });
    } finally {
      void loadAudit();
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const text = input.trim();
    if (!text) return;
    if (sqlMode) void go("Passing your SQL through the rings…", () => seanceSql(text));
    else void go("Consulting the answer engine…", () => seanceAsk(text));
  };

  const raise = async () => {
    setRaising(true);
    try {
      await demoResurrect("census");
      await demoResurrect("injection");
    } catch (err) {
      setPresetError(message(err));
    } finally {
      setRaising(false);
      void loadPresets();
    }
  };

  const running = run.kind === "running";
  const missingDemos = presets?.some((p) => !p.available) ?? false;

  return (
    <div className="space-y-3">
      <div>
        <h1 className="text-2xl font-medium tracking-tight text-bone">Séance Console</h1>
        <p className="mt-1 max-w-prose text-sm text-ash">
          Ask the resurrected archives in plain English. Every query passes three rings: a SELECT-only check that must
          read the archive, the read-only role with a timeout, and an injection scan of the results.
        </p>
      </div>

      <section aria-label="Ask" className="panel space-y-2 p-3">
        <form onSubmit={submit} className="flex items-center gap-2">
          <button
            type="button"
            aria-pressed={sqlMode}
            onClick={() => setSqlMode((m) => !m)}
            title={sqlMode ? "Switch back to plain-English questions" : "Write SQL yourself; no answer engine"}
            className={`h-7 shrink-0 rounded-full border px-3 text-xs font-medium ${
              sqlMode ? "border-ghost/60 bg-ghost/10 text-ghost" : "border-edge text-ash hover:border-ghost/60 hover:text-bone"
            }`}
          >
            SQL mode
          </button>
          <label htmlFor="seance-input" className="sr-only">
            {sqlMode ? "SQL" : "Your question"}
          </label>
          <div className="relative min-w-0 flex-1">
            <input
              id="seance-input"
              type="text"
              value={input}
              maxLength={sqlMode ? 5000 : 500}
              spellCheck={!sqlMode}
              autoComplete="off"
              onChange={(e) => setInput(e.target.value)}
              placeholder={sqlMode ? "SELECT name FROM … LIMIT 10" : "Which counties have the most water?"}
              className={`h-11 w-full rounded-md border border-edge bg-crypt pl-3 pr-24 text-bone placeholder:text-dust ${
                sqlMode ? "font-mono text-[13px]" : "text-sm"
              }`}
            />
            <button
              type="submit"
              disabled={!input.trim() || running}
              className="absolute inset-y-1.5 right-1.5 rounded bg-ghost px-4 text-sm font-medium text-crypt disabled:cursor-not-allowed disabled:opacity-40"
            >
              {sqlMode ? "Run SQL" : "Ask"}
            </button>
          </div>
        </form>

        {presetError && <p className="text-xs text-ash">Presets unavailable: {presetError}</p>}
        <div className="flex items-center gap-2">
          <ul className="flex min-w-0 flex-1 gap-1.5 overflow-x-auto pb-0.5" aria-label="Preset questions (no engine needed)">
            {(presets ?? []).map((p) => {
              const outcome = outcomes[p.id];
              return (
                <li key={p.id} className="shrink-0">
                  <button
                    type="button"
                    disabled={!p.available || running}
                    title={
                      p.available
                        ? `${p.explains ? `${p.explains} ` : ""}(${EXPECT_HINT[p.expect]}${outcome ? `; last run: ${OUTCOME[outcome].label}` : ""})`
                        : (p.unavailable_reason ?? undefined)
                    }
                    onClick={() => void go(`Running preset: ${p.title}…`, () => runPreset(p.id), p.id)}
                    data-testid={`preset-${p.id}`}
                    className="flex items-center gap-1.5 whitespace-nowrap rounded-full border border-edge px-2.5 py-1 text-xs text-bone hover:border-ghost/60 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {outcome && (
                      <span
                        data-testid="chip-dot"
                        data-outcome={outcome}
                        className={`h-1.5 w-1.5 rounded-full ${OUTCOME[outcome].dot}`}
                        aria-hidden="true"
                      />
                    )}
                    {p.title}
                    {outcome && <span className="sr-only"> (last run: {OUTCOME[outcome].label})</span>}
                  </button>
                </li>
              );
            })}
          </ul>
          {missingDemos && (
            <button
              type="button"
              onClick={raise}
              disabled={raising}
              title="Some presets need the demo archives"
              className="shrink-0 rounded-full border border-ghost/60 px-2.5 py-1 text-xs text-ghost hover:bg-ghost/10 disabled:opacity-40"
            >
              {raising ? "Raising…" : "Raise the demo archives"}
            </button>
          )}
        </div>

        <p aria-live="polite" className="text-xs text-ash empty:hidden">
          {running ? run.label : ""}
        </p>
        {run.kind === "error" && (
          <div role="alert" className="rounded-md border border-blood/50 bg-crypt p-2.5 text-sm">
            <p className="font-medium text-blood">The séance failed</p>
            <p className="mt-0.5 text-bone">{run.message}</p>
          </div>
        )}
      </section>

      <Rings result={result} running={running} />

      {result && <ResultPanel key={`${result.audit_seq ?? ""}:${result.sql ?? ""}:${result.mode}`} result={result} />}

      <AuditStrip trail={trail} error={trailError} seq={result?.audit_seq ?? null} />
    </div>
  );
}
