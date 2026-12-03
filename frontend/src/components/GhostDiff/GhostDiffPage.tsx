import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  ApiError,
  getGhost,
  getNaive,
  getResurrection,
  listResurrections,
  type GhostPage,
  type NaiveSimulation,
  type ResurrectionDetail,
  type ResurrectionSummary,
} from "../../api";
import { headerFacts } from "../../lib/byteMap";
import { useProof } from "../../lib/useProof";
import { ghostHref, navigate, xrayHref } from "../../router";
import { CertificateCard, CertificatePending } from "./CertificateCard";
import { NaiveHero } from "./NaiveHero";
import { RecordSlider } from "./RecordSlider";
import { Reverify } from "./Reverify";

// The certificate's proof loads on its own (useProof), so the rest of the page does not wait for it.
type Loaded = { detail: ResurrectionDetail; naive: NaiveSimulation; ghost: GhostPage };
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
  const [selectedRow, setSelectedRow] = useState<number | null>(null);
  const [jump, setJump] = useState("");
  const [cracked, setCracked] = useState(false);

  useEffect(() => {
    listResurrections()
      .then((rows) => {
        const latest = latestPerSource(rows);
        // Keep the requested resurrection selectable even if a newer one shares its source.
        const requested = id ? rows.find((r) => r.id === id) : undefined;
        setChoices(requested && !latest.includes(requested) ? [requested, ...latest] : latest);
      })
      .catch((err) => setState({ kind: "error", message: message(err) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const current = id ?? choices?.[0]?.id ?? null;

  useEffect(() => {
    if (choices === null) return;
    if (!current) {
      setState({ kind: "empty" });
      return;
    }
    let cancelled = false;
    setState({ kind: "loading" });
    setCracked(false);
    setSelectedRow(null);
    Promise.all([getResurrection(current), getNaive(current), getGhost(current, 1)])
      .then(([detail, naive, ghost]) => {
        if (!cancelled) setState({ kind: "ready", data: { detail, naive, ghost } });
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

  const goToRow = async (e: FormEvent) => {
    e.preventDefault();
    if (state.kind !== "ready" || !current) return;
    const n = Number.parseInt(jump, 10);
    if (!Number.isFinite(n) || n < 1) return;
    try {
      const ghost = await getGhost(current, n);
      setState({ kind: "ready", data: { ...state.data, ghost } });
      setSelectedRow(ghost.records[0]?.row ?? null);
    } catch (err) {
      setState({ kind: "error", message: message(err) });
    }
  };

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
          <h1 className="text-2xl font-bold text-bone">Ghost Diff &amp; Certificate</h1>
          <p className="mt-1 text-sm text-ash">What a naive import would have broken, and what Lazarus kept, field by field.</p>
        </div>
        {choices && choices.length > 0 && picker}
      </div>

      {state.kind === "loading" && <p className="panel p-6 text-ash">Summoning the ghost…</p>}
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
          <NaiveHero sim={state.data.naive} />

          <section aria-labelledby="slider-heading" className="panel space-y-3 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 id="slider-heading" className="label-caps">
                Before / after, record by record
              </h2>
              <form onSubmit={goToRow} className="flex items-center gap-2 text-sm">
                <label htmlFor="ghost-row" className="text-ash">
                  Row number
                </label>
                <input
                  id="ghost-row"
                  type="number"
                  min={1}
                  max={state.data.ghost.total_records}
                  value={jump}
                  onChange={(e) => setJump(e.target.value)}
                  className="w-28 rounded-md border border-edge bg-crypt px-2 py-1 font-mono text-bone"
                />
                <button type="submit" className="rounded-md border border-edge px-3 py-1 text-bone hover:border-ghost/60">
                  Show
                </button>
              </form>
            </div>
            <ul className="flex flex-wrap gap-1.5" aria-label="Records">
              {state.data.ghost.records.map((r) => {
                const active = (selectedRow ?? state.data.ghost.records[0]?.row) === r.row;
                return (
                  <li key={r.row}>
                    <button
                      type="button"
                      aria-pressed={active}
                      onClick={() => setSelectedRow(r.row)}
                      className={`rounded border px-2 py-0.5 font-mono text-xs ${
                        active ? "border-ghost bg-ghost/10 text-bone" : "border-edge text-ash hover:text-bone"
                      }`}
                    >
                      {r.row}
                      {r.deleted ? "*" : ""}
                    </button>
                  </li>
                );
              })}
            </ul>
            {(() => {
              const rec =
                state.data.ghost.records.find((r) => r.row === selectedRow) ?? state.data.ghost.records[0];
              return rec ? <RecordSlider key={rec.row} record={rec} /> : <p className="text-sm text-ash">No records.</p>;
            })()}
            <p className="text-xs text-ash">
              Values are shown PII-redacted. * marks a record flagged deleted in the source; Lazarus keeps it.{" "}
              <a href={xrayHref(current)} className="text-ghost hover:underline">Open the X-Ray</a>
            </p>
          </section>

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
        </>
      )}
    </div>
  );
}
