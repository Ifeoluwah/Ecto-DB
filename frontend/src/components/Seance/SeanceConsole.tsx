import { useCallback, useEffect, useState, type FormEvent } from "react";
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
import { Badge } from "../Badge";
import { AuditStrip } from "./AuditStrip";
import { ResultTable } from "./ResultTable";
import { Rings } from "./Rings";

type Run = { kind: "idle" } | { kind: "running"; label: string } | { kind: "error"; message: string };

function message(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 503) return err.detail;
    if (err.status === 429) return err.detail;
    return `HTTP ${err.status}: ${err.detail}`;
  }
  return "Could not reach the Lazarus DB API. Check that the backend is running.";
}

const EXPECT_LABEL: Record<SeancePreset["expect"], string> = {
  allowed: "runs",
  flagged: "Ring 3 flags",
  "blocked:1": "Ring 1 blocks",
};

function EngineBadge({ result }: { result: SeanceResult }) {
  if (result.engine) {
    return (
      <p data-testid="engine-badge" className="flex flex-wrap items-center gap-2 text-xs text-ash">
        <Badge tone="neutral" title={result.model ? `model ${result.model}` : undefined}>
          Answered by {result.engine}
        </Badge>
        {result.fallback_reason && <span>Skipped first: {result.fallback_reason}.</span>}
        {result.attempts === 2 && result.retry_reason && (
          <span>Second attempt; the first was rejected by Ring 1: {result.retry_reason}.</span>
        )}
      </p>
    );
  }
  return (
    <p data-testid="engine-badge" className="flex items-center gap-2 text-xs text-ash">
      <Badge tone="neutral">No engine</Badge>
      {result.mode === "preset" ? "Pre-written preset query." : "Your SQL, run as typed through the rings."}
    </p>
  );
}

function SqlBlock({ sql }: { sql: string }) {
  const [copied, setCopied] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    if (copied === "idle") return;
    const t = window.setTimeout(() => setCopied("idle"), 2000);
    return () => window.clearTimeout(t);
  }, [copied]);
  const copy = async () => {
    try {
      if (!navigator.clipboard) throw new Error("no clipboard");
      await navigator.clipboard.writeText(sql);
      setCopied("copied");
    } catch {
      setCopied("failed");
    }
  };
  return (
    <div className="relative">
      <pre
        data-testid="seance-sql"
        className="overflow-x-auto whitespace-pre-wrap break-words rounded-md border border-edge bg-crypt p-3 pr-20 font-mono text-[13px] text-bone"
      >
        {sql}
      </pre>
      <button
        type="button"
        onClick={copy}
        aria-label="Copy SQL"
        className="absolute right-2 top-2 rounded border border-edge bg-panel px-2 py-0.5 text-xs text-ash hover:border-ghost/60 hover:text-bone"
      >
        {copied === "copied" ? "Copied" : copied === "failed" ? "Copy failed" : "Copy"}
      </button>
    </div>
  );
}

export function SeanceConsole() {
  const [question, setQuestion] = useState("");
  const [sql, setSql] = useState("");
  const [advanced, setAdvanced] = useState(false);
  const [run, setRun] = useState<Run>({ kind: "idle" });
  const [result, setResult] = useState<SeanceResult | null>(null);
  const [presets, setPresets] = useState<SeancePreset[] | null>(null);
  const [presetError, setPresetError] = useState<string | null>(null);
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

  const go = async (label: string, call: () => Promise<SeanceResult>) => {
    if (run.kind === "running") return;
    setRun({ kind: "running", label });
    setResult(null);
    try {
      setResult(await call());
      setRun({ kind: "idle" });
    } catch (err) {
      setRun({ kind: "error", message: message(err) });
    } finally {
      void loadAudit();
    }
  };

  const ask = (e: FormEvent) => {
    e.preventDefault();
    const q = question.trim();
    if (q) void go("Consulting the answer engine…", () => seanceAsk(q));
  };

  const runSql = (e: FormEvent) => {
    e.preventDefault();
    const s = sql.trim();
    if (s) void go("Passing your SQL through the rings…", () => seanceSql(s));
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
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-bold text-bone">Séance Console</h1>
        <p className="mt-1 max-w-prose text-sm text-ash">
          Ask the resurrected archives in plain English. Every query passes three rings: a SELECT-only check, the
          read-only role with a timeout, and an injection scan of the results.
        </p>
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
        <section aria-label="Ask" className="panel min-w-0 space-y-4 p-4">
          <form onSubmit={ask} className="space-y-2">
            <label htmlFor="seance-question" className="label-caps block">
              Your question
            </label>
            <textarea
              id="seance-question"
              value={question}
              maxLength={500}
              rows={2}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  e.currentTarget.form?.requestSubmit();
                }
              }}
              placeholder="Which counties have the most water?"
              className="w-full resize-y rounded-md border border-edge bg-crypt px-3 py-2 text-bone placeholder:text-dust"
            />
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="submit"
                disabled={!question.trim() || running}
                className="rounded-md bg-ghost px-5 py-2 text-sm font-medium text-crypt disabled:cursor-not-allowed disabled:opacity-40"
              >
                Ask the archive
              </button>
              <button
                type="button"
                aria-expanded={advanced}
                aria-controls="seance-sql-form"
                onClick={() => setAdvanced((a) => !a)}
                className="rounded-md border border-edge px-3 py-2 text-sm text-ash hover:border-ghost/60 hover:text-bone"
              >
                Advanced: write SQL
              </button>
            </div>
          </form>

          {advanced && (
            <form id="seance-sql-form" onSubmit={runSql} className="space-y-2">
              <label htmlFor="seance-sql-input" className="label-caps block">
                SQL
              </label>
              <textarea
                id="seance-sql-input"
                value={sql}
                maxLength={5000}
                rows={4}
                spellCheck={false}
                onChange={(e) => setSql(e.target.value)}
                placeholder="SELECT name FROM ... LIMIT 10"
                className="w-full resize-y rounded-md border border-edge bg-crypt px-3 py-2 font-mono text-[13px] text-bone placeholder:text-dust"
              />
              <button
                type="submit"
                disabled={!sql.trim() || running}
                className="rounded-md border border-ghost/60 px-4 py-2 text-sm font-medium text-ghost hover:bg-ghost/10 disabled:cursor-not-allowed disabled:opacity-40"
              >
                Run SQL
              </button>
            </form>
          )}

          <div>
            <h2 className="label-caps mb-2">Presets (no engine needed)</h2>
            {presetError && <p className="mb-2 text-sm text-ash">Presets unavailable: {presetError}</p>}
            <ul className="flex flex-wrap gap-2" aria-label="Preset questions">
              {(presets ?? []).map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    disabled={!p.available || running}
                    title={p.available ? p.explains : (p.unavailable_reason ?? undefined)}
                    onClick={() => void go(`Running preset: ${p.title}…`, () => runPreset(p.id))}
                    className={`rounded-full border px-3 py-1.5 text-sm disabled:cursor-not-allowed disabled:opacity-40 ${
                      p.expect === "allowed"
                        ? "border-edge text-bone hover:border-ghost/60"
                        : "border-blood/50 text-bone hover:border-blood"
                    }`}
                  >
                    {p.title}
                    <span className="ml-2 text-xs text-ash">{EXPECT_LABEL[p.expect]}</span>
                  </button>
                </li>
              ))}
            </ul>
            {missingDemos && (
              <p className="mt-2 flex flex-wrap items-center gap-2 text-sm text-ash">
                Some presets need the demo archives.
                <button
                  type="button"
                  onClick={raise}
                  disabled={raising}
                  className="rounded-md border border-ghost/60 px-3 py-1 text-sm text-ghost hover:bg-ghost/10 disabled:opacity-40"
                >
                  {raising ? "Raising…" : "Raise the demo archives"}
                </button>
              </p>
            )}
          </div>

          <p aria-live="polite" className="min-h-[1.25rem] text-sm text-ash">
            {running ? run.label : ""}
          </p>
          {run.kind === "error" && (
            <div role="alert" className="rounded-md border border-blood/50 bg-crypt p-3 text-sm">
              <p className="font-medium text-blood">The séance failed</p>
              <p className="mt-1 text-bone">{run.message}</p>
            </div>
          )}
        </section>

        <Rings result={result} running={running} />
      </div>

      {result && (
        <section aria-labelledby="result-heading" className="panel space-y-3 p-4" data-testid="seance-result">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="result-heading" className="label-caps">
              {result.answer_kind === "schema"
                ? "Answer from schema"
                : result.blocked
                  ? `Blocked by Ring ${result.blocked_ring}`
                  : `Result (${result.row_count} rows)`}
            </h2>
            {result.preset && <span className="text-xs text-ash">{result.preset.explains}</span>}
          </div>
          <EngineBadge result={result} />
          {result.answer_kind === "schema" ? (
            <div data-testid="schema-answer" className="space-y-2 rounded-md border border-edge bg-crypt p-3">
              <p className="flex flex-wrap items-center gap-2">
                <Badge tone="inferred" title="Written by the answer engine from table and column metadata only">
                  {result.schema_answer_label}
                </Badge>
                <Badge tone="inferred">Inferred</Badge>
              </p>
              <p className="whitespace-pre-wrap text-sm text-bone">{result.schema_answer}</p>
            </div>
          ) : null}
          {result.sql && <SqlBlock sql={result.sql} />}
          {result.answer_kind === "schema" ? null : result.blocked ? (
            <p data-testid="blocked-reason" className="rounded-md border border-blood/50 bg-crypt p-3 text-sm text-blood">
              {result.blocked_reason}
            </p>
          ) : (
            <ResultTable
              columns={result.columns}
              rows={result.rows}
              flagged={result.flagged_cells}
              truncated={result.truncated}
            />
          )}
        </section>
      )}

      <AuditStrip trail={trail} error={trailError} />
    </div>
  );
}
