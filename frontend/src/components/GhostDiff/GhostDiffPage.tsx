import { useEffect, useMemo, useState } from "react";
import {
  ApiError,
  demoResurrect,
  getGhost,
  getProject,
  getRealTools,
  getResurrection,
  listResurrections,
  type GhostPage,
  type Project,
  type RealTools,
  type ResurrectionDetail,
  type ResurrectionSummary,
} from "../../api";
import { headerFacts } from "../../lib/byteMap";
import { useProof } from "../../lib/useProof";
import { setCurrent, useCurrentProject, useCurrentResurrection } from "../../lib/current";
import { ProjectBar } from "../Project/ProjectCrumb";
import { ghostHref, navigate, xrayHref } from "../../router";
import { SAMPLES } from "../Altar";
import { CertificateCard, CertificatePending } from "./CertificateCard";
import { RealToolsHero } from "./RealTools";
import { RecordDiff } from "./RecordDiff";
import { Reverify } from "./Reverify";

// The certificate's proof loads on its own (useProof), so the rest of the page does not wait for it.
type Loaded = { detail: ResurrectionDetail; tools: RealTools; ghost: GhostPage };
type State =
  | { kind: "loading" }
  | { kind: "pick" } // resurrections exist, but none is chosen: ask, never default to the latest
  | { kind: "empty" } // no resurrections at all
  | { kind: "error"; message: string }
  | { kind: "ready"; data: Loaded };

function message(err: unknown): string {
  if (err instanceof ApiError) return err.status === 409 ? err.detail : `HTTP ${err.status}: ${err.detail}`;
  return "Could not reach the Lazarus DB API.";
}

/** A project's files as picker choices (spec 10 R5.2). */
function projectChoices(p: Project): ResurrectionSummary[] {
  return p.files.map((f) => ({
    id: f.resurrection_id,
    source_filename: f.filename,
    source_sha256: f.source_sha256,
    target_table: f.table,
    encoding: f.encoding,
    encoding_source: f.encoding_source,
    created_at: f.created_at,
    is_test_run: false,
  }));
}

/** Latest resurrection per source file (the list is newest first). */
function latestPerSource(rows: ResurrectionSummary[]): ResurrectionSummary[] {
  const seen = new Set<string>();
  return rows.filter((r) => (seen.has(r.source_sha256) ? false : (seen.add(r.source_sha256), true)));
}

export function GhostDiffPage({ id }: { id?: string }) {
  const [choices, setChoices] = useState<ResurrectionSummary[] | null>(null);
  const [state, setState] = useState<State>({ kind: "loading" });
  const [cracked, setCracked] = useState(false);
  // Without an id in the URL, open the current resurrection, which only the user sets (lib/current.ts).
  // With neither, nothing is picked for them: the page asks.
  // Followed live: "+ New resurrection" clears it and a finished upload sets it, on every page at once.
  const [remembered] = useCurrentResurrection();
  const wanted = id ?? remembered;
  // Inside a project, the choices are its files only.
  const [projectId] = useCurrentProject();
  const [project, setProject] = useState<Project | null>(null);
  const [raising, setRaising] = useState<string | null>(null);

  // (Re)load the choices whenever the wanted resurrection changes, so a new one is listed and nothing stale shows.
  useEffect(() => {
    let cancelled = false;
    setChoices(null);
    setState({ kind: "loading" });
    if (projectId) {
      getProject(projectId)
        .then((p) => {
          if (cancelled) return;
          setProject(p);
          const files = projectChoices(p);
          if (!id && wanted && !files.some((f) => f.id === wanted)) setCurrent(null);
          setChoices(files);
        })
        .catch((err) => {
          if (!cancelled) setState({ kind: "error", message: message(err) });
        });
      return () => {
        cancelled = true;
      };
    }
    setProject(null);
    listResurrections()
      .then((rows) => {
        if (cancelled) return;
        const latest = latestPerSource(rows);
        const requested = wanted ? rows.find((r) => r.id === wanted) : undefined;
        // A remembered id that no longer exists is dropped quietly; the page then asks for a pick.
        if (!id && wanted && !requested) setCurrent(null);
        // Keep the requested resurrection selectable even if a newer one shares its source.
        setChoices(requested && !latest.includes(requested) ? [requested, ...latest] : latest);
      })
      .catch((err) => {
        if (!cancelled) setState({ kind: "error", message: message(err) });
      });
    return () => {
      cancelled = true;
    };
  }, [wanted, id, projectId]);

  // The URL's id, else the user's current choice; never a default such as the latest.
  const current = id ?? (wanted && choices?.some((c) => c.id === wanted) ? wanted : null);

  // Opening the user's current choice: name it in the URL too, and drop it from the URL when it is cleared.
  // This page never sets the current id itself.
  useEffect(() => {
    if (choices === null || id) return;
    const href = current ? ghostHref(current) : "#/ghost-diff";
    if (window.location.hash === href) return;
    try {
      window.history.replaceState(null, "", href);
    } catch {
      // history unavailable: the URL just stays as it is
    }
  }, [current, choices, id]);

  /** A sample run from the empty state: an explicit choice, so it becomes the current resurrection. */
  const raiseSample = async (name: (typeof SAMPLES)[number]["name"]) => {
    setRaising(name);
    try {
      const r = await demoResurrect(name);
      setCurrent(r.resurrection_id);
      navigate(ghostHref(r.resurrection_id));
    } catch (err) {
      setState({ kind: "error", message: message(err) });
    } finally {
      setRaising(null);
    }
  };

  useEffect(() => {
    if (choices === null) return;
    if (!current) {
      setState({ kind: choices.length ? "pick" : "empty" });
      return;
    }
    let cancelled = false;
    setState({ kind: "loading" });
    setCracked(false);
    // The ghost rows carry the same stored real-tool results, so both wait for the first tool run.
    Promise.all([getResurrection(current), getRealTools(current), getGhost(current, 1)])
      .then(([detail, tools, ghost]) => {
        if (!cancelled) setState({ kind: "ready", data: { detail, tools, ghost } });
      })
      .catch((err) => {
        if (!cancelled) setState({ kind: "error", message: message(err) });
      });
    return () => {
      cancelled = true;
    };
  }, [current, choices]);

  const verification = useProof(choices === null ? null : current);
  const facts = useMemo(() => (state.kind === "ready" ? headerFacts(state.data.detail.byte_map) : null), [state]);

  const picker = (
    <label className="flex items-center gap-2 text-sm">
      <span className="text-ash">Resurrection</span>
      <select
        value={current ?? ""}
        onChange={(e) => e.target.value && navigate(ghostHref(e.target.value))}
        title={(() => {
          const c = (choices ?? []).find((x) => x.id === current);
          return c ? `table resurrected.${c.target_table}` : undefined;
        })()}
        className="w-auto rounded-md border border-edge bg-crypt px-3 py-1.5 font-mono text-bone"
        aria-label="Resurrection"
      >
        {!current && (
          <option value="" disabled>
            Choose a resurrection…
          </option>
        )}
        {(choices ?? []).map((c) => (
          <option key={c.id} value={c.id} title={`table resurrected.${c.target_table}`}>
            {c.source_filename}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <div className="space-y-4">
      {project && <ProjectBar project={project} fileId={current} onPick={(f) => navigate(ghostHref(f))} />}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-medium tracking-tight text-bone">Ghost Diff &amp; Certificate</h1>
        </div>
        {choices && choices.length > 0 && current && picker}
      </div>

      {state.kind === "loading" && (
        <p className="panel p-6 text-ash" role="status">
          Summoning the ghost: running GDAL and pandas on the stored .dbf…
        </p>
      )}
      {(state.kind === "pick" || state.kind === "empty") && (
        <section aria-labelledby="pick-heading" className="panel space-y-3 p-5" data-testid="ghost-pick">
          <h2 id="pick-heading" className="text-base font-medium tracking-tight text-bone">
            Pick a resurrection
          </h2>
          {state.kind === "pick" ? (
            <>
              <p className="text-sm text-zinc-400">Choose one to compare with standard tools; nothing is picked for you.</p>
              <div className="flex flex-wrap items-center gap-2">
                {picker}
                <span className="text-xs text-zinc-400">Recent:</span>
                <ul className="flex flex-wrap gap-1.5" aria-label="Recent resurrections">
                  {(choices ?? [])
                    .filter((c) => !c.is_test_run)
                    .slice(0, 3)
                    .map((c) => (
                      <li key={c.id}>
                        <a
                          href={ghostHref(c.id)}
                          data-testid="recent-chip"
                          title={`table resurrected.${c.target_table}`}
                          className="inline-block rounded-full border border-white/10 bg-white/[0.03] px-2.5 py-1 font-mono text-xs text-zinc-300 hover:border-ghost/50 hover:text-bone"
                        >
                          {c.source_filename}
                        </a>
                      </li>
                    ))}
                </ul>
              </div>
            </>
          ) : (
            <div className="space-y-2">
              <p className="text-sm text-zinc-400">
                No resurrections yet. <a href="#/altar" className="text-ghost hover:underline">Raise one at the Altar</a>, or try a sample:
              </p>
              <div className="flex flex-wrap gap-1.5" data-testid="sample-chips">
                {SAMPLES.map((s) => (
                  <button
                    key={s.name}
                    type="button"
                    disabled={raising !== null}
                    onClick={() => void raiseSample(s.name)}
                    title={`sample-data/${s.file}`}
                    className="rounded-full border border-white/10 bg-white/[0.03] px-2.5 py-1 text-xs text-zinc-300 hover:border-ghost/50 hover:text-bone disabled:opacity-40"
                  >
                    {raising === s.name ? "Raising…" : s.label}
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>
      )}
      {state.kind === "error" && (
        <div role="alert" className="panel p-6">
          <p className="text-blood">Could not load the Ghost Diff.</p>
          <p className="mt-1 text-sm text-bone">{state.message}</p>
        </div>
      )}

      {state.kind === "ready" && facts && current && (
        <>
          <RealToolsHero data={state.data.tools} verification={verification.state} />

          {verification.state.kind === "ready" ? (
            <CertificateCard
              id={current}
              proof={verification.state.proof}
              facts={facts}
              cracked={cracked}
              sourceFilename={state.data.detail.source_filename}
              footer={(chain) => <Reverify id={current} onResult={(ok) => setCracked(!ok)} aside={chain} />}
            />
          ) : (
            <CertificatePending
              state={verification.state}
              elapsedMs={verification.elapsedMs}
              onRetry={verification.retry}
              facts={facts}
              records={state.data.detail.certificate?.loaded_record_count ?? (Number(facts.recordCount) || null)}
              fields={state.data.detail.field_list.length}
            />
          )}

          <RecordDiff
            key={current}
            id={current}
            initial={state.data.ghost}
            affectedRows={state.data.tools.affected_rows}
            totalRecords={state.data.ghost.total_records}
          />
          <p className="text-xs text-ash">
            <a href={xrayHref(current)} className="text-ghost hover:underline">Open the X-Ray</a>
          </p>
        </>
      )}
    </div>
  );
}
