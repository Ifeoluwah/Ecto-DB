import { useEffect, useMemo, useState } from "react";
import {
  ApiError,
  getGhost,
  getRealTools,
  getResurrection,
  listResurrections,
  type GhostPage,
  type RealTools,
  type ResurrectionDetail,
  type ResurrectionSummary,
} from "../../api";
import { headerFacts } from "../../lib/byteMap";
import { useProof } from "../../lib/useProof";
import { setCurrent, useCurrentResurrection } from "../../lib/current";
import { ghostHref, navigate, xrayHref } from "../../router";
import { CertificateCard, CertificatePending } from "./CertificateCard";
import { RealToolsHero } from "./RealTools";
import { RecordDiff } from "./RecordDiff";
import { Reverify } from "./Reverify";

// The certificate's proof loads on its own (useProof), so the rest of the page does not wait for it.
type Loaded = { detail: ResurrectionDetail; tools: RealTools; ghost: GhostPage };
type State = { kind: "loading" } | { kind: "empty" } | { kind: "error"; message: string } | { kind: "ready"; data: Loaded };

function message(err: unknown): string {
  if (err instanceof ApiError) return err.status === 409 ? err.detail : `HTTP ${err.status}: ${err.detail}`;
  return "Could not reach the Lazarus DB API.";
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
  // Without an id in the URL, open the current resurrection (kept across tabs), not simply the latest.
  const [remembered] = useCurrentResurrection();
  const [wanted] = useState(() => id ?? remembered);

  useEffect(() => {
    listResurrections()
      .then((rows) => {
        const latest = latestPerSource(rows);
        const requested = wanted ? rows.find((r) => r.id === wanted) : undefined;
        // A remembered id that no longer exists is dropped quietly; the latest is shown instead.
        if (!id && wanted && !requested) setCurrent(null);
        // Keep the requested resurrection selectable even if a newer one shares its source.
        setChoices(requested && !latest.includes(requested) ? [requested, ...latest] : latest);
      })
      .catch((err) => setState({ kind: "error", message: message(err) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const current = id ?? (wanted && choices?.some((c) => c.id === wanted) ? wanted : null) ?? choices?.[0]?.id ?? null;

  // What is shown becomes the current resurrection, and the URL names it (so a reload keeps it).
  useEffect(() => {
    if (choices === null || !current) return;
    setCurrent(current);
    if (!id) {
      try {
        window.history.replaceState(null, "", ghostHref(current));
      } catch {
        // history unavailable: the current id is still stored
      }
    }
  }, [current, choices, id]);

  useEffect(() => {
    if (choices === null) return;
    if (!current) {
      setState({ kind: "empty" });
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
        onChange={(e) => navigate(ghostHref(e.target.value))}
        className="max-w-[28rem] rounded-md border border-edge bg-crypt px-3 py-1.5 font-mono text-bone"
        aria-label="Resurrection"
      >
        {(choices ?? []).map((c) => (
          <option key={c.id} value={c.id}>
            {c.source_filename} → {c.target_table}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-medium tracking-tight text-bone">Ghost Diff &amp; Certificate</h1>
          <p className="mt-1 text-sm text-ash">What standard tools did to this file with default settings, and what Lazarus kept, field by field.</p>
        </div>
        {choices && choices.length > 0 && picker}
      </div>

      {state.kind === "loading" && (
        <p className="panel p-6 text-ash" role="status">
          Summoning the ghost: running GDAL and pandas on the stored .dbf…
        </p>
      )}
      {state.kind === "empty" && (
        <p className="panel p-6 text-ash">
          No resurrections yet. <a href="#/altar" className="text-ghost hover:underline">Raise one at the Altar.</a>
        </p>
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
            <CertificateCard id={current} proof={verification.state.proof} facts={facts} cracked={cracked}>
              <Reverify id={current} onResult={(ok) => setCracked(!ok)} />
            </CertificateCard>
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
