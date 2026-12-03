import { Fragment, useEffect, useState } from "react";
import { ApiError, demoResurrect, getGraveyard, type Graveyard, type GraveyardArchive } from "../../api";
import { formatHeaderDate } from "../../lib/time";
import { navigate, xrayHref } from "../../router";
import { forgetReveal } from "../xray/useRitual";
import { Badge, EncodingSourceBadge } from "../Badge";
import { RefusalCard } from "../RefusalCard";

function message(err: unknown): string {
  if (err instanceof ApiError) return err.status === 429 ? err.detail : `HTTP ${err.status}: ${err.detail}`;
  return "Could not reach the Lazarus DB API.";
}

function Tomb({ a, onOpen, busy }: { a: GraveyardArchive; onOpen: (a: GraveyardArchive) => void; busy: boolean }) {
  if (a.refusal_reasons && a.refusal_reasons.length > 0) {
    return (
      <li data-testid="tomb" data-state="refused" className="panel p-4">
        <RefusalCard reasons={a.refusal_reasons} filename={a.filename} />
      </li>
    );
  }
  if (a.error) {
    return (
      <li data-testid="tomb" data-state="error" className="panel p-4">
        <p className="font-mono text-bone">{a.filename}</p>
        <p className="mt-1 text-sm text-blood">Could not be read: {a.error}</p>
      </li>
    );
  }
  return (
    <li data-testid="tomb" data-state={a.certificate_verified ? "verified" : "unresurrected"} className="panel flex flex-col gap-3 p-4">
      <div className="flex items-start justify-between gap-3">
        <p className="break-all font-mono text-base text-ghost">{a.filename}</p>
        {a.certificate_verified ? (
          <span className="shrink-0 text-xs text-ghost">certificate ✓</span>
        ) : (
          <span className="shrink-0 text-xs text-ash">not yet resurrected</span>
        )}
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
        <dt className="text-ash">Era (header date)</dt>
        <dd className="text-right text-bone" data-testid="tomb-era">{a.era ? formatHeaderDate(a.era) : "not a valid date"}</dd>
        <dt className="text-ash">Encoding</dt>
        <dd className="flex items-center justify-end gap-2 text-bone">
          <span className="font-mono">{a.encoding}</span>
          {a.encoding_source && <EncodingSourceBadge source={a.encoding_source} />}
        </dd>
        <dt className="text-ash">Records</dt>
        <dd className="text-right font-mono text-bone">{a.record_count?.toLocaleString("en-US")}</dd>
        {(a.real_tools ?? []).map((t) => (
          <Fragment key={t.tool}>
            <dt className="text-ash" title={t.version ?? undefined}>
              {t.name} altered
            </dt>
            {t.status === "ok" && t.total_altered !== null ? (
              <dd
                className={`text-right font-mono ${t.total_altered ? "text-blood" : "text-ghost"}`}
                data-testid={`tomb-tool-${t.tool}`}
                data-worst={t.tool === a.worst_tool ? "true" : "false"}
              >
                {t.total_altered.toLocaleString("en-US")}
              </dd>
            ) : (
              <dd className="truncate text-right text-xs text-blood" data-testid={`tomb-tool-${t.tool}`} title={t.error ?? undefined}>
                tool error
              </dd>
            )}
          </Fragment>
        ))}
      </dl>
      <button
        type="button"
        onClick={() => onOpen(a)}
        disabled={busy}
        className="mt-auto rounded-md border border-ghost/60 px-3 py-1.5 text-sm text-ghost hover:bg-ghost/10 disabled:opacity-40"
      >
        {a.certificate_verified ? "Open X-Ray" : "Resurrect and open X-Ray"}
      </button>
    </li>
  );
}

export function GraveyardPage() {
  const [data, setData] = useState<Graveyard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    getGraveyard().then(setData).catch((err) => setError(message(err)));
  }, []);

  const open = async (a: GraveyardArchive) => {
    setBusy(a.filename);
    setError(null);
    try {
      const r = await demoResurrect(a.demo_name);
      forgetReveal(r.resurrection_id);
      navigate(xrayHref(r.resurrection_id));
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-medium tracking-tight text-bone">The Graveyard</h1>
        <p className="mt-1 text-sm text-ash">
          Real legacy archives from <span className="font-mono">sample-data/graveyard/</span>.
        </p>
      </div>
      {error && (
        <p role="alert" className="panel p-4 text-sm text-blood">
          {error}
        </p>
      )}
      {!data && !error && <p className="panel p-6 text-ash">Walking the rows…</p>}
      {data && (
        <>
          <section className="panel space-y-3 p-6" aria-labelledby="graveyard-headline">
            <Badge tone="neutral" title="GDAL and pandas run with default settings on each .dbf alone, compared with Lazarus cell by cell">
              {data.label}
            </Badge>
            <h2 id="graveyard-headline" data-testid="graveyard-headline" className="text-2xl font-medium tracking-tight leading-snug text-bone">
              {data.headline}
            </h2>
          </section>
          <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-3" aria-label="Archives">
            {data.archives.map((a) => (
              <Tomb key={a.filename} a={a} onOpen={open} busy={busy !== null} />
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
