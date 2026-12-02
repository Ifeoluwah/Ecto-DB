import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, getResurrection, postLabels, type ResurrectionDetail } from "../../api";
import { buildByteIndex, buildModel, fieldKey, headerFacts } from "../../lib/byteMap";
import { base64ToBytes } from "../../lib/hex";
import { FieldCard } from "./FieldCard";
import { HeaderFacts } from "./HeaderFacts";
import { HexDump } from "./HexDump";
import { useReveal } from "./useReveal";

type State =
  | { kind: "loading" }
  | { kind: "missing" }
  | { kind: "error"; message: string }
  | { kind: "ready"; detail: ResurrectionDetail };

export function XRay({ id }: { id: string }) {
  const [state, setState] = useState<State>({ kind: "loading" });

  useEffect(() => {
    let cancelled = false;
    setState({ kind: "loading" });
    getResurrection(id)
      .then((detail) => !cancelled && setState({ kind: "ready", detail }))
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 404) setState({ kind: "missing" });
        else
          setState({
            kind: "error",
            message: err instanceof ApiError ? `HTTP ${err.status}: ${err.detail}` : "Could not reach the API.",
          });
      });
    return () => {
      cancelled = true;
    };
  }, [id]);

  if (state.kind === "loading") return <p className="panel p-6 text-ash">Opening the crypt…</p>;
  if (state.kind === "missing")
    return (
      <div className="panel p-6" role="alert">
        <p className="text-bone">No resurrection with id {id} was found.</p>
        <a href="#/altar" className="mt-2 inline-block text-sm text-ghost hover:underline">
          Back to the Altar
        </a>
      </div>
    );
  if (state.kind === "error")
    return (
      <div className="panel p-6" role="alert">
        <p className="text-blood">Could not load this resurrection.</p>
        <p className="mt-1 font-mono text-sm text-ash">{state.message}</p>
      </div>
    );
  return <XRayView detail={state.detail} />;
}

function XRayView({ detail }: { detail: ResurrectionDetail }) {
  const bytes = useMemo(() => base64ToBytes(detail.raw_header_bytes), [detail.raw_header_bytes]);
  const model = useMemo(() => buildModel(detail.byte_map), [detail.byte_map]);
  const byteIndex = useMemo(() => buildByteIndex(model.spans, bytes.length), [model.spans, bytes.length]);
  const facts = useMemo(() => headerFacts(detail.byte_map), [detail.byte_map]);
  const [active, setActive] = useState<string | null>(null);
  const { revealed, done, skip } = useReveal(detail.id, model.spans.length);
  const hexRef = useRef<HTMLDivElement>(null);
  const [inferred, setInferred] = useState<{
    labels: Record<string, string>;
    engine: string | null;
    model: string | null;
    fallbackReason: string | null;
  } | null>(null);

  // Inferred labels are optional: any failure (503 when no model is
  // configured or reachable, network error) simply leaves them hidden.
  useEffect(() => {
    let cancelled = false;
    postLabels(detail.id)
      .then((r) => {
        if (!cancelled)
          setInferred({
            labels: r.labels ?? {},
            engine: r.engine ?? null,
            model: r.model ?? null,
            fallbackReason: r.fallback_reason ?? null,
          });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [detail.id]);

  const scrollToGroup = useCallback((key: string) => {
    const starts = hexRef.current?.querySelectorAll<HTMLElement>("[data-span-start]") ?? [];
    const first = Array.from(starts).find((el) => el.dataset.group === key);
    first?.scrollIntoView({ block: "nearest" });
  }, []);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold text-bone">Hex-to-Soul X-Ray</h1>
          <p className="mt-1 truncate text-sm text-ash">
            <span className="font-mono text-bone">{detail.source_filename}</span> → table{" "}
            <span className="font-mono text-bone">resurrected.{detail.target_table}</span>
          </p>
          <p className="truncate font-mono text-xs text-dust" title={detail.source_sha256}>
            SHA-256 {detail.source_sha256}
          </p>
        </div>
        {!done && (
          <button
            type="button"
            onClick={skip}
            className="rounded-md border border-edge px-3 py-1.5 text-sm text-bone hover:border-ghost/60"
          >
            Skip reveal
          </button>
        )}
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
        <section aria-labelledby="hex-heading" className="panel min-w-0 p-4">
          <h2 id="hex-heading" className="label-caps mb-3">
            Raw header bytes
          </h2>
          <div ref={hexRef} className="max-h-[70vh] overflow-auto pr-2">
            <HexDump
              bytes={bytes}
              spans={model.spans}
              byteIndex={byteIndex}
              firstRecordOffset={model.firstRecordOffset}
              activeGroup={active}
              revealed={revealed}
              onActivate={setActive}
            />
          </div>
        </section>

        <div className="min-w-0 space-y-4">
          <HeaderFacts
            facts={facts}
            encoding={detail.encoding}
            encodingSource={detail.encoding_source}
            activeGroup={active}
            onActivate={setActive}
            onFocusGroup={scrollToGroup}
          />
          <section aria-labelledby="fields-heading" className="space-y-3">
            <h2 id="fields-heading" className="label-caps">
              Fields ({detail.field_list.length})
            </h2>
            {inferred?.engine && (
              <p data-testid="engine-note" className="text-xs text-dust">
                Inferred labels by {inferred.engine}
                {inferred.model ? ` (${inferred.model})` : ""}
                {inferred.fallbackReason ? `. Skipped first: ${inferred.fallbackReason}.` : "."}
              </p>
            )}
            {detail.field_list.map((f, i) => (
              <FieldCard
                key={`${f.name}-${i}`}
                field={f}
                index={i}
                active={active === fieldKey(f.name)}
                onActivate={setActive}
                onFocusGroup={scrollToGroup}
                label={inferred?.labels[f.name]}
                labelEngine={inferred?.engine}
                labelModel={inferred?.model}
              />
            ))}
          </section>
        </div>
      </div>
    </div>
  );
}
