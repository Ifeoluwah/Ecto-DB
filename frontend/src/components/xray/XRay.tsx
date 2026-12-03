import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, getResurrection, recalledVerification, requestLabelsOnce, type ResurrectionDetail } from "../../api";
import { buildByteIndex, buildModel, fieldKey, headerFacts } from "../../lib/byteMap";
import { base64ToBytes } from "../../lib/hex";
import { progress, RITUAL, spansIgnited, stampOutcome } from "../../lib/ritual";
import { CertificatePanel } from "./CertificatePanel";
import { Connectors } from "./Connectors";
import { EncodingCallout } from "./EncodingCallout";
import { FieldCard } from "./FieldCard";
import { HeaderFacts } from "./HeaderFacts";
import { HexDump, HexLegend } from "./HexDump";
import { ShaLine } from "./ShaLine";
import { prefersReducedMotion, useRitual } from "./useRitual";

type State =
  | { kind: "loading" }
  | { kind: "missing" }
  | { kind: "error"; message: string }
  | { kind: "ready"; detail: ResurrectionDetail };

type Inferred =
  | { kind: "pending" }
  | { kind: "hidden" }
  | {
      kind: "ready";
      labels: Record<string, string>;
      engine: string | null;
      model: string | null;
      fallbackReason: string | null;
    };

// Which pane the highlight came from: the other pane scrolls to follow it.
type Source = "hex" | "side";


export function XRay({ id }: { id: string }) {
  const [state, setState] = useState<State>({ kind: "loading" });

  useEffect(() => {
    let cancelled = false;
    setState({ kind: "loading" });
    getResurrection(id)
      .then((detail) => {
        if (!cancelled) setState({ kind: "ready", detail });
      })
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
  const ritual = useRitual(detail.id);
  const { t, done, animating, skip, replay, canReplay } = ritual;
  const revealed = done ? model.spans.length : spansIgnited(t, model.spans.length);
  const certificate = detail.certificate ?? null;
  const verification = useMemo(() => recalledVerification(detail.id), [detail.id]);
  const outcome = useMemo(() => stampOutcome(verification, certificate), [verification, certificate]);
  const rowCount = certificate?.loaded_record_count ?? null;
  const cardsEnd = RITUAL.cardsStart + detail.field_list.length * RITUAL.cardStagger + 420;
  const connectorsOn = t >= Math.max(RITUAL.connectAt, cardsEnd);
  // Remount the animated pieces on replay so their CSS animations restart.
  const runKey = ritual.runId;
  const wrapRef = useRef<HTMLDivElement>(null);
  const hexRef = useRef<HTMLDivElement>(null);
  const sideRef = useRef<HTMLDivElement>(null);
  const [highlight, setHighlight] = useState<{ key: string | null; source: Source }>({ key: null, source: "hex" });
  const [inferred, setInferred] = useState<Inferred>({ kind: "pending" });

  const fromHex = useCallback((key: string | null) => {
    setHighlight((h) => (h.key === key && h.source === "hex" ? h : { key, source: "hex" }));
  }, []);
  const fromSide = useCallback((key: string | null) => {
    setHighlight((h) => (h.key === key && h.source === "side" ? h : { key, source: "side" }));
  }, []);

  // Follow the highlight in the other pane: hovering or focusing a card or fact
  // scrolls the hex to its first span; hovering a span scrolls to its card or fact.
  useEffect(() => {
    if (!highlight.key) return;
    const behavior: ScrollBehavior = prefersReducedMotion() ? "auto" : "smooth";
    const target =
      highlight.source === "side"
        ? Array.from(hexRef.current?.querySelectorAll<HTMLElement>("[data-span-start]") ?? []).find(
            (el) => el.dataset.group === highlight.key
          )
        : Array.from(sideRef.current?.querySelectorAll<HTMLElement>("[data-group][tabindex]") ?? []).find(
            (el) => el.dataset.group === highlight.key
          );
    target?.scrollIntoView({ block: "nearest", behavior });
  }, [highlight]);

  // Inferred labels are optional: one request per open; any failure (503 when
  // no engine is available, network error) leaves them hidden.
  useEffect(() => {
    let cancelled = false;
    setInferred({ kind: "pending" });
    requestLabelsOnce(detail.id)
      .then((r) => {
        if (!cancelled)
          setInferred({
            kind: "ready",
            labels: r.labels ?? {},
            engine: r.engine ?? null,
            model: r.model ?? null,
            fallbackReason: r.fallback_reason ?? null,
          });
      })
      .catch(() => {
        if (!cancelled) setInferred({ kind: "hidden" });
      });
    return () => {
      cancelled = true;
    };
  }, [detail.id]);

  const active = highlight.key;
  const labels = inferred.kind === "ready" ? inferred : null;

  return (
    <div className="space-y-4" data-testid="xray" data-ritual={done ? "done" : "running"}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold text-bone">Hex-to-Soul X-Ray</h1>
          <p className="mt-1 truncate text-sm text-ash">
            <span className="font-mono text-bone">{detail.source_filename}</span> → table{" "}
            <span className="font-mono text-bone">resurrected.{detail.target_table}</span>
          </p>
          <ShaLine sha={detail.source_sha256} resolve={done ? 1 : progress(t, RITUAL.shaStart, RITUAL.shaEnd)} />
        </div>
        <div className="flex gap-2">
          {!done && (
            <button
              type="button"
              onClick={skip}
              className="rounded-md border border-edge px-3 py-1.5 text-sm text-bone hover:border-ghost/60"
            >
              Skip reveal
            </button>
          )}
          {canReplay && (
            <button
              type="button"
              onClick={replay}
              className="rounded-md border border-edge px-3 py-1.5 text-sm text-ash hover:border-ghost/60 hover:text-bone"
            >
              Replay reveal
            </button>
          )}
        </div>
      </div>

      <div ref={wrapRef} className="relative grid gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
        {connectorsOn && (
          <Connectors
            wrapRef={wrapRef}
            hexRef={hexRef}
            sideRef={sideRef}
            activeGroup={active}
            visible={connectorsOn}
            version={`${runKey}:${inferred.kind}:${detail.field_list.length}`}
          />
        )}
        <section aria-labelledby="hex-heading" className="panel crt min-w-0 p-4">
          <h2 id="hex-heading" className="label-caps mb-3">
            Raw header bytes
          </h2>
          <HexLegend />
          <div ref={hexRef} className="max-h-[75vh] overflow-auto pr-2">
            <HexDump
              key={runKey}
              streamMs={animating ? RITUAL.streamEnd : null}
              bytes={bytes}
              spans={model.spans}
              byteIndex={byteIndex}
              firstRecordOffset={model.firstRecordOffset}
              activeGroup={active}
              revealed={revealed}
              onActivate={fromHex}
            />
          </div>
        </section>

        <div ref={sideRef} className="min-w-0 space-y-4 xl:max-h-[calc(75vh+5rem)] xl:overflow-auto xl:p-1">
          <CertificatePanel certificate={certificate} rowCount={rowCount} outcome={outcome} t={t} animating={animating} />
          <HeaderFacts
            key={`facts-${runKey}`}
            animate={animating}
            facts={facts}
            encoding={detail.encoding}
            encodingSource={detail.encoding_source}
            activeGroup={active}
            onActivate={fromSide}
          />
          <EncodingCallout
            source={detail.encoding_source}
            encoding={detail.encoding}
            languageDriver={facts.languageDriver}
            evidence={detail.encoding_evidence ?? null}
          />
          <section aria-labelledby="fields-heading" className="space-y-3">
            <h2 id="fields-heading" className="label-caps">
              Fields ({detail.field_list.length})
            </h2>
            <p aria-live="polite" data-testid="engine-note" className="min-h-[1rem] text-xs text-dust">
              {inferred.kind === "pending" && "Inferring labels…"}
              {labels?.engine &&
                `Inferred labels by ${labels.engine}${labels.model ? ` (${labels.model})` : ""}${
                  labels.fallbackReason ? `. Skipped first: ${labels.fallbackReason}.` : "."
                }`}
            </p>
            {detail.field_list.map((f, i) => (
              <FieldCard
                key={`${f.name}-${i}-${runKey}`}
                animate={animating}
                labelSlot={inferred.kind === "pending" ? "pending" : inferred.kind === "ready" ? "ready" : "none"}
                field={f}
                index={i}
                active={active === fieldKey(f.name)}
                onActivate={fromSide}
                label={labels?.labels[f.name]}
                labelEngine={labels?.engine}
                labelModel={labels?.model}
              />
            ))}
          </section>
        </div>
      </div>
    </div>
  );
}
