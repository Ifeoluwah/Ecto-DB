import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  ApiError,
  demoResurrect,
  getAudit,
  getPresets,
  listResurrections,
  runPreset,
  seanceAsk,
  seanceSql,
  type AuditTrail,
  type ResurrectionSummary,
  type SeancePreset,
  type SeanceResult,
} from "../../api";
import { planChart } from "../../lib/chart";
import { useCurrentProject, useCurrentResurrection } from "../../lib/current";
import { ProjectBar, useProject } from "../Project/ProjectCrumb";
import { engineLabel, engineTitle } from "../../lib/engine";
import { buildReport } from "../../lib/report";
import { Badge } from "../Badge";
import { Segmented } from "../Segmented";
import { Chart } from "./Chart";
import { AuditStrip } from "./AuditStrip";
import { ResultTable } from "./ResultTable";
import { Report } from "./Report";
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

export { engineLabel, engineTitle };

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

export type ResultView = "table" | "chart" | "report" | "sql";

// Earlier builds remembered the last view across answers; drop any value they left behind.
try {
  sessionStorage.removeItem("lazarus:seance:view");
} catch {
  // storage unavailable: nothing to clear
}

/** The views a result offers: Chart only when a chart applies. */
export function viewsFor(charted: boolean): ResultView[] {
  return charted ? ["table", "chart", "report", "sql"] : ["table", "report", "sql"];
}

/**
 * Each result's own default view (never carried over from the previous answer):
 * blocked or Ring 3 flagged opens on SQL (the rings show why), typed SQL on Table,
 * a question with visual intent on Chart when one applies, otherwise Table.
 */
export function defaultView(result: SeanceResult, charted: boolean): ResultView {
  if (result.blocked || result.flagged_cells.length > 0) return "sql";
  if (result.mode === "sql") return "table";
  return charted ? "chart" : "table";
}

const VIEW_LABEL: Record<ResultView, string> = { table: "Table", chart: "Chart", report: "Report", sql: "SQL" };

function ResultPanel({ result, question }: { result: SeanceResult; question?: string }) {
  const schema = result.answer_kind === "schema";
  const plan = useMemo(() => planChart(result), [result]);
  // A chart applies only with visual intent and rows that support one (lib/chart.ts).
  const charted = plan.kind !== "none" && plan.kind !== "note";
  // The choice applies to this result only; a new answer remounts this panel on its own default.
  const [view, setView] = useState<ResultView>(() => defaultView(result, charted));
  // The Report always includes a chart when the rows' shape allows one; visual intent only picks the default view.
  const reportPlan = useMemo(() => planChart({ ...result, chart_intent: result.chart_intent ?? "any" }), [result]);
  const report = useMemo(() => buildReport(result, reportPlan), [result, reportPlan]);
  const heading = schema
    ? "Answer from schema"
    : result.blocked
      ? `Blocked by Ring ${result.blocked_ring}`
      : `${result.row_count.toLocaleString("en-US")} ${result.row_count === 1 ? "row" : "rows"}`;
  const excluded = charted ? plan.excluded : undefined;
  const switchable = !schema && !result.blocked;
  return (
    <section aria-labelledby="result-heading" className="panel space-y-2 p-3" data-testid="seance-result" data-view={switchable ? view : undefined}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs" data-testid="result-header">
        <h2 id="result-heading" className={`text-sm font-medium ${result.blocked ? "text-blood" : "text-bone"}`}>
          {heading}
        </h2>
        {result.execution_ms !== null && result.execution_ms !== undefined && (
          <>
            <Sep />
            <span className="font-mono tabular-nums text-ash" data-testid="exec-time" title="Measured Ring 2 execution time (read-only transaction)">
              {result.execution_ms.toLocaleString("en-US", { maximumFractionDigits: 1 })} ms
            </span>
          </>
        )}
        <Sep />
        <EngineBadge result={result} />
        {result.preset?.explains && <span className="text-ash">{result.preset.explains}</span>}
        {switchable && (
          <span className="ml-auto">
            <Segmented
              label="Result view"
              testId="view-switch"
              options={viewsFor(charted).map((v) => ({ value: v, label: VIEW_LABEL[v] }))}
              value={view}
              onChange={setView}
            />
          </span>
        )}
      </div>
      {schema && (
        <div data-testid="schema-answer" className="space-y-2 rounded-md border border-edge bg-crypt p-3">
          <p className="flex flex-wrap items-center gap-2">
            <Badge tone="inferred" title="Written by the answer engine from table and column metadata only">
              {result.schema_answer_label}
            </Badge>
            <Badge tone="inferred">Inferred</Badge>
          </p>
          <p className="whitespace-pre-wrap text-sm text-bone">{result.schema_answer}</p>
        </div>
      )}
      {switchable && view === "table" && (
        <div id="result-table">
          {plan.kind === "note" && <Chart plan={plan} />}
          <ResultTable columns={result.columns} rows={result.rows} flagged={result.flagged_cells} truncated={result.truncated} excluded={excluded} />
        </div>
      )}
      {switchable && view === "chart" && charted && (
        <>
          <Chart plan={plan} />
          {result.truncated && <p className="text-xs text-ash">Showing the first 200 rows (Ring 2 limit).</p>}
        </>
      )}
      {switchable && view === "report" && <Report report={report} plan={reportPlan} question={question} />}
      {switchable && view === "sql" && result.sql && (
        <div id="result-sql">
          <SqlBlock sql={result.sql} />
        </div>
      )}
    </section>
  );
}

export function SeanceConsole() {
  const [input, setInput] = useState("");
  const [sqlMode, setSqlMode] = useState(false);
  const [run, setRun] = useState<Run>({ kind: "idle" });
  const [result, setResult] = useState<SeanceResult | null>(null);
  const [question, setQuestion] = useState<string | undefined>(undefined);
  const [presets, setPresets] = useState<SeancePreset[] | null>(null);
  const [presetError, setPresetError] = useState<string | null>(null);
  const [outcomes, setOutcomes] = useState<Record<string, Outcome>>({});
  const [trail, setTrail] = useState<AuditTrail | null>(null);
  const [trailError, setTrailError] = useState<string | null>(null);
  const [raising, setRaising] = useState(false);
  // Questions are scoped to the current resurrection's table (kept across tabs); "All archives" lifts the scope here only.
  const [current, setCurrent] = useCurrentResurrection();
  // Inside a project (spec 10 R5.3), every question, SQL and preset is scoped to all of its tables.
  const [projectId] = useCurrentProject();
  const project = useProject(projectId);
  const [archives, setArchives] = useState<ResurrectionSummary[]>([]);
  const [allArchives, setAllArchives] = useState(false);
  useEffect(() => {
    listResurrections()
      .then((rows) => {
        const seen = new Set<string>();
        // One entry per source file (newest first); test-suite runs only if one is current.
        setArchives(rows.filter((r) => (seen.has(r.source_sha256) ? false : (seen.add(r.source_sha256), true))));
      })
      .catch(() => setArchives([]));
  }, [current]); // a new current resurrection must be listed to be pre-selected
  const listed = current ? archives.some((a) => a.id === current) : false;
  const options = archives.filter((a) => !a.is_test_run || a.id === current);
  const scope = !allArchives && current && listed ? current : null;

  const loadPresets = useCallback(async () => {
    try {
      setPresets(await getPresets(projectId));
      setPresetError(null);
    } catch (err) {
      setPresetError(message(err));
    }
  }, [projectId]);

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

  const go = async (label: string, call: () => Promise<SeanceResult>, presetId?: string, asked?: string) => {
    if (run.kind === "running") return;
    setQuestion(asked);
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
    if (sqlMode) void go("Passing your SQL through the rings…", () => seanceSql(text, projectId), undefined, undefined);
    else
      void go(
        "Consulting the answer engine…",
        () => (projectId ? seanceAsk(text, null, projectId) : seanceAsk(text, scope)),
        undefined,
        text,
      );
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
  const missingDemos = !projectId && (presets?.some((p) => !p.available) ?? false);

  return (
    <div className="space-y-3">
      <div>
        <h1 className="text-2xl font-medium tracking-tight text-bone">Séance Console</h1>
        <p className="mt-1 max-w-prose text-sm text-ash">
          Ask the resurrected archives in plain English. Every query passes three rings: a SELECT-only check that must
          read the archive, the read-only role with a timeout, and an injection scan of the results.
        </p>
      </div>

      {project && <ProjectBar project={project} fileId={current} onPick={(f) => setCurrent(f)} />}

      <section aria-label="Ask" className="panel space-y-2 p-3">
        <form onSubmit={submit} className="flex items-center gap-2">
          {project && (
            <span
              data-testid="seance-project-scope"
              title="The answer engine sees every table in this project; Ring 1 allows only these tables"
              className="h-7 shrink-0 rounded-md border border-edge bg-well px-2 font-mono text-xs leading-7 text-zinc-300"
            >
              {project.files.length === 1 ? "The 1 file in this project" : `All ${project.files.length} files in this project`}
            </span>
          )}
          {!projectId && options.length > 0 && !sqlMode && (
            <label className="shrink-0">
              <span className="sr-only">Archive</span>
              <select
                aria-label="Archive"
                data-testid="seance-archive"
                value={scope ?? ""}
                onChange={(e) => {
                  const v = e.target.value;
                  if (v) {
                    setAllArchives(false);
                    setCurrent(v); // the current resurrection, everywhere
                  } else {
                    setAllArchives(true);
                  }
                }}
                title="Questions are answered from this archive's table"
                className="h-7 max-w-[14rem] truncate rounded-md border border-edge bg-well px-2 font-mono text-xs text-zinc-300"
              >
                <option value="">All archives</option>
                {options.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.source_filename}
                  </option>
                ))}
              </select>
            </label>
          )}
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
                    onClick={() => void go(`Running preset: ${p.title}…`, () => runPreset(p.id, projectId), p.id, p.title)}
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

      {result && <ResultPanel key={`${result.audit_seq ?? ""}:${result.executed_at ?? ""}:${result.sql ?? ""}:${result.mode}`} result={result} question={question} />}

      <AuditStrip trail={trail} error={trailError} seq={result?.audit_seq ?? null} />
    </div>
  );
}
