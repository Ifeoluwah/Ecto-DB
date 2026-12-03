import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  ApiError,
  getProof,
  getResurrection,
  recalledVerification,
  requestLabelsOnce,
  type CheckResult,
  type ResurrectionDetail,
} from "../../api";
import { buildByteIndex, buildModel, fieldKey, headerFacts } from "../../lib/byteMap";
import { base64ToBytes } from "../../lib/hex";
import { progress, RITUAL, spansIgnited, stampOutcome } from "../../lib/ritual";
import { CertificatePanel } from "./CertificatePanel";
import { Connectors } from "./Connectors";
import { EncodingCallout } from "./EncodingCallout";
import { FieldCard } from "./FieldCard";
import { HeaderFacts } from "./HeaderFacts";
import { HexDump, HexLegend, type ByteRange } from "./HexDump";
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
  const hexSectionRef = useRef<HTMLElement>(null);
  const [highlight, setHighlight] = useState<{ key: string | null; source: Source }>({ key: null, source: "hex" });
  const [inferred, setInferred] = useState<Inferred>({ kind: "pending" });
  // Per-check results, re-checked against the stored source. Null while loading,
  // or when the source file is not stored (then the dots stay grey).
  const [checks, setChecks] = useState<CheckResult[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    getProof(detail.id)
      .then((p) => {
        if (!cancelled) setChecks(p.check_results ?? null);
      })
      .catch(() => {
        if (!cancelled) setChecks(null);
      });
    return () => {
      cancelled = true;
    };
  }, [detail.id]);
  // Compact preview by default; "Show full X-Ray" renders every row (virtually).
  const [expanded, setExpanded] = useState(false);
  // A field or record chosen by click or search stays highlighted after the pointer leaves.
  const [pinned, setPinned] = useState<string | null>(null);
  const [mark, setMark] = useState<ByteRange | null>(null);
  const [jump, setJump] = useState<{ offset: number; nonce: number } | null>(null);
  const [query, setQuery] = useState("");
  const [searchNote, setSearchNote] = useState("");

  const jumpTo = useCallback((offset: number) => setJump((j) => ({ offset, nonce: (j?.nonce ?? 0) + 1 })), []);

  const firstOffset = useCallback(
    (group: string) => model.spans.find((s) => s.groupKey === group)?.offset ?? null,
    [model.spans]
  );

  // Clicking a field card: expand if collapsed, then scroll to and highlight its descriptor bytes.
  const selectField = useCallback(
    (group: string) => {
      const offset = firstOffset(group);
      setExpanded(true);
      setPinned(group);
      setMark(null);
      if (offset !== null) jumpTo(offset);
      const behavior: ScrollBehavior = prefersReducedMotion() ? "auto" : "smooth";
      hexSectionRef.current?.scrollIntoView({ block: "nearest", behavior });
    },
    [firstOffset, jumpTo]
  );

  const headerLength = Number(facts.headerLength);
  const recordLength = Number(facts.recordLength);
  const recordCount = Number(facts.recordCount);

  const search = (e: FormEvent) => {
    e.preventDefault();
    const q = query.trim();
    if (!q) return;
    const rec = /^(?:#|record\s*|row\s*)?(\d+)$/i.exec(q);
    if (rec) {
      const n = Number(rec[1]);
      if (!Number.isFinite(recordLength) || recordLength <= 0 || n < 1 || n > recordCount) {
        setSearchNote(`No record ${n}: this file has ${recordCount.toLocaleString("en-US")} record${recordCount === 1 ? "" : "s"}.`);
        return;
      }
      const start = headerLength + (n - 1) * recordLength;
      if (start >= bytes.length) {
        setSearchNote(
          `Record ${n} starts at offset ${start.toLocaleString("en-US")}, beyond the first ${bytes.length.toLocaleString("en-US")} bytes kept for the X-Ray.`
        );
        return;
      }
      const end = Math.min(bytes.length, start + recordLength);
      setPinned(null);
      setMark({ start, end });
      jumpTo(start);
      setSearchNote(`Record ${n}: offset ${start} to ${end - 1} (${end - start} bytes, deletion flag first).`);
      return;
    }
    const lower = q.toLowerCase();
    const field =
      detail.field_list.find((f) => f.name.toLowerCase() === lower) ??
      detail.field_list.find((f) => f.name.toLowerCase().startsWith(lower));
    if (!field) {
      setSearchNote(`No field or record matches "${q}".`);
      return;
    }
    const group = fieldKey(field.name);
    const offset = firstOffset(group);
    setMark(null);
    setPinned(group);
    if (offset !== null) jumpTo(offset);
    setSearchNote(`Field ${field.name}: descriptor at offset ${offset} (32 bytes).`);
  };

  const collapse = () => {
    setExpanded(false);
    setMark(null);
    setSearchNote("");
  };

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
    // The compact preview has no scroller of its own; following would scroll the page.
    if (highlight.source === "side" && !expanded) return;
    const behavior: ScrollBehavior = prefersReducedMotion() ? "auto" : "smooth";
    const target =
      highlight.source === "side"
        ? Array.from(hexRef.current?.querySelectorAll<HTMLElement>("[data-span-start]") ?? []).find(
            (el) => el.dataset.group === highlight.key
          )
        : Array.from(sideRef.current?.querySelectorAll<HTMLElement>("[data-group][tabindex]") ?? []).find(
            (el) => el.dataset.group === highlight.key
          );
    if (target) target.scrollIntoView({ block: "nearest", behavior });
    else if (highlight.source === "side") {
      // Not rendered (virtualised out of view): scroll the full view to it instead.
      const offset = firstOffset(highlight.key);
      if (offset !== null) jumpTo(offset);
    }
  }, [highlight, expanded, firstOffset, jumpTo]);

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

  const active = highlight.key ?? pinned;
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

      <CertificatePanel certificate={certificate} rowCount={rowCount} outcome={outcome} t={t} animating={animating} checks={checks} />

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
        <section ref={hexSectionRef} aria-labelledby="hex-heading" className="panel crt min-w-0 self-start p-4" data-testid="hex-panel" data-expanded={expanded ? "true" : "false"}>
          <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 id="hex-heading" className="label-caps">
                Raw header bytes
              </h2>
              <p data-testid="hex-summary" className="mt-1 text-xs text-ash">
                {detail.field_list.length} field{detail.field_list.length === 1 ? "" : "s"} ·{" "}
                {Number.isFinite(recordCount) ? recordCount.toLocaleString("en-US") : facts.recordCount} record{recordCount === 1 ? "" : "s"} ·{" "}
                {facts.recordLength}-byte records · {facts.version.meaning} ({facts.version.raw})
              </p>
            </div>
            <button
              type="button"
              aria-expanded={expanded}
              aria-controls="hex-scroller"
              onClick={() => (expanded ? collapse() : setExpanded(true))}
              className="shrink-0 rounded-md border border-edge bg-panel px-3 py-1.5 text-sm text-bone hover:border-ghost/60"
            >
              {expanded ? "Collapse" : "Show full X-Ray"}
            </button>
          </div>
          <HexLegend />
          {expanded && (
            <form onSubmit={search} className="mb-3 flex flex-wrap items-center gap-2 text-sm" role="search">
              <label htmlFor="hex-search" className="text-ash">
                Jump to field or record
              </label>
              <input
                id="hex-search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="TEL_NO or 12"
                className="w-44 rounded-md border border-edge bg-crypt px-2 py-1 font-mono text-bone placeholder:text-dust"
              />
              <button type="submit" className="rounded-md border border-edge px-3 py-1 text-bone hover:border-ghost/60">
                Go
              </button>
              <span aria-live="polite" data-testid="hex-search-note" className="text-xs text-ash">
                {searchNote}
              </span>
            </form>
          )}
          {/* Height animates from the compact card to the full view (instant with reduced motion). */}
          <div className="overflow-hidden transition-[max-height] duration-300 ease-out" style={{ maxHeight: expanded ? "80vh" : "280px" }}>
            <div id="hex-scroller" ref={hexRef} className={expanded ? "max-h-[75vh] overflow-auto pr-2" : "pr-2"}>
              <HexDump
                key={runKey}
                mode={expanded ? "full" : "compact"}
                scrollRef={hexRef}
                jumpTo={jump}
                mark={mark}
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
          </div>
        </section>

        <div ref={sideRef} className="min-w-0 space-y-4 xl:max-h-[calc(75vh+5rem)] xl:overflow-auto xl:p-1">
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
                onSelect={selectField}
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
