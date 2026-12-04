import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { getCurrent, setCurrent, setCurrentProject } from "../../lib/current";
import {
  ApiError,
  getResurrection,
  recalledVerification,
  type ResurrectionDetail,
} from "../../api";
import { buildByteIndex, buildModel, fieldKey, headerFacts } from "../../lib/byteMap";
import { base64ToBytes } from "../../lib/hex";
import { progress, RITUAL, spansIgnited, stampOutcome } from "../../lib/ritual";
import { getBytes, getFindings } from "../../api";
import type { FindingsReport, HexWindow } from "../../lib/findings";
import { AnatomyBar } from "./Anatomy";
import { CertificatePanel } from "./CertificatePanel";
import { FindingsCard } from "./Findings";
import { HexExcerpt } from "./HexExcerpt";
import { Connectors } from "./Connectors";
import { HeaderFacts } from "./HeaderFacts";
import { HexDump, HexLegend, type ByteRange } from "./HexDump";
import { SchemaTable } from "./SchemaTable";
import { ShaLine } from "./ShaLine";
import { prefersReducedMotion, useRitual } from "./useRitual";
import { inViewport, scrollWithin } from "../../lib/scrollWithin";
import { useProof } from "../../lib/useProof";

type State =
  | { kind: "loading" }
  | { kind: "missing" }
  | { kind: "error"; message: string }
  | { kind: "ready"; detail: ResurrectionDetail };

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
        if (err instanceof ApiError && err.status === 404) {
          // The remembered resurrection is gone (e.g. after `docker compose down -v`): back to the Altar, quietly.
          if (getCurrent() === id) {
            setCurrent(null);
            window.location.replace("#/altar");
            return;
          }
          setState({ kind: "missing" });
        }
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
  // ollow is true only for keyboard focus: hover highlights, it never scrolls.
  const [highlight, setHighlight] = useState<{ key: string | null; source: Source; follow: boolean }>({
    key: null,
    source: "hex",
    follow: false,
  });
  // The re-check against the stored source: loading, ready, unavailable (source
  // not stored) or error / timeout with Retry.
  const recheck = useProof(detail.id);
  // Compact preview by default; "Show full X-Ray" renders every row (virtually).
  const [expanded, setExpanded] = useState(false);
  // A field or record chosen by click or search stays highlighted after the pointer leaves.
  const [pinned, setPinned] = useState<string | null>(null);
  const [mark, setMark] = useState<ByteRange | null>(null);
  const [jump, setJump] = useState<{ offset: number; nonce: number } | null>(null);
  const [query, setQuery] = useState("");
  const [searchNote, setSearchNote] = useState("");

  const jumpTo = useCallback((offset: number) => setJump((j) => ({ offset, nonce: (j?.nonce ?? 0) + 1 })), []);

  // Findings, encoding telemetry and anatomy, read from the stored source.
  const [report, setReport] = useState<{ kind: "loading" } | { kind: "error"; message: string } | { kind: "ready"; report: FindingsReport }>({ kind: "loading" });
  useEffect(() => {
    const controller = new AbortController();
    setReport({ kind: "loading" });
    getFindings(detail.id, controller.signal)
      .then((r) => setReport({ kind: "ready", report: r }))
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        const detailText = err && typeof err === "object" && "detail" in err ? String((err as { detail: unknown }).detail) : "could not reach the API";
        setReport({ kind: "error", message: detailText });
      });
    return () => controller.abort();
  }, [detail.id]);

  // Bytes past the first ones kept with the resurrection are shown as an excerpt of the stored source.
  const [excerpt, setExcerpt] = useState<{ window: HexWindow; mark: ByteRange } | { loading: true } | { error: string } | null>(null);
  const viewBytes = useCallback(
    (offset: number, length: number) => {
      setExpanded(true);
      setPinned(null);
      const end = offset + Math.max(1, length);
      if (end <= bytes.length) {
        setExcerpt(null);
        setMark({ start: offset, end });
        jumpTo(offset);
        return;
      }
      setMark(null);
      setExcerpt({ loading: true });
      const start = Math.max(0, Math.floor(offset / 16) * 16 - 32);
      getBytes(detail.id, start, 512)
        .then((w) => setExcerpt({ window: w, mark: { start: offset, end } }))
        .catch(() => setExcerpt({ error: "could not read those bytes from the stored source" }));
    },
    [bytes.length, detail.id, jumpTo]
  );

  const firstOffset = useCallback(
    (group: string) => model.spans.find((s) => s.groupKey === group)?.offset ?? null,
    [model.spans]
  );

  // Selecting a field (row click or arrow keys): expand if collapsed, then
  // scroll the hex container to its descriptor bytes and keep them highlighted.
  // A click may scroll the page once to bring the hex view into sight; arrow
  // keys never move the page.
  const selectField = useCallback(
    (group: string, via: "click" | "key" = "click") => {
      const offset = firstOffset(group);
      setExpanded(true);
      setPinned(group);
      setMark(null);
      if (offset !== null) jumpTo(offset);
      const section = hexSectionRef.current;
      if (via === "click" && section && !inViewport(section)) {
        section.scrollIntoView({ block: "nearest", behavior: prefersReducedMotion() ? "auto" : "smooth" });
      }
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
    setExcerpt(null);
    setSearchNote("");
  };

  const fromHex = useCallback((key: string | null, follow = false) => {
    setHighlight((h) => (h.key === key && h.source === "hex" && h.follow === follow ? h : { key, source: "hex", follow }));
  }, []);
  const fromSide = useCallback((key: string | null, follow = false) => {
    setHighlight((h) => (h.key === key && h.source === "side" && h.follow === follow ? h : { key, source: "side", follow }));
  }, []);

  // Follow the highlight in the other pane, on keyboard focus only (clicks and
  // arrows go through selectField). Hover never scrolls. Only the other pane's
  // own scroll container moves, never the window, and only if the target is
  // outside its visible area.
  useEffect(() => {
    if (!highlight.key || !highlight.follow) return;
    // The compact preview has no scroller of its own.
    if (highlight.source === "side" && !expanded) return;
    const smooth = !prefersReducedMotion();
    const target =
      highlight.source === "side"
        ? Array.from(hexRef.current?.querySelectorAll<HTMLElement>("[data-span-start]") ?? []).find(
            (el) => el.dataset.group === highlight.key
          )
        : Array.from(sideRef.current?.querySelectorAll<HTMLElement>("[data-group][tabindex]") ?? []).find(
            (el) => el.dataset.group === highlight.key
          );
    if (target) scrollWithin(highlight.source === "side" ? hexRef.current : sideRef.current, target, smooth);
    else if (highlight.source === "side") {
      // Not rendered (virtualised out of view): scroll the full view to it instead.
      const offset = firstOffset(highlight.key);
      if (offset !== null) jumpTo(offset);
    }
  }, [highlight, expanded, firstOffset, jumpTo]);

  const active = highlight.key ?? pinned;
  const columnTypes = useMemo(
    () => (detail.columns ? new Map(detail.columns.map((c) => [c.name, c.data_type])) : null),
    [detail.columns]
  );

  return (
    <div className="space-y-4" data-testid="xray" data-ritual={done ? "done" : "running"}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-medium tracking-tight text-bone">Hex-to-Soul X-Ray</h1>
          <p className="mt-1 truncate text-sm text-ash">
            <span className="font-mono text-bone">{detail.source_filename}</span> → table{" "}
            <span className="font-mono text-bone">resurrected.{detail.target_table}</span>
          </p>
          <ShaLine sha={detail.source_sha256} resolve={done ? 1 : progress(t, RITUAL.shaStart, RITUAL.shaEnd)} />
        </div>
        <div className="flex items-center gap-2">
          <a
            href="#/altar"
            onClick={() => {
              setCurrent(null); // a new file: no resurrection is current until it is raised
              setCurrentProject(null); // and no project
            }}
            data-testid="new-resurrection"
            className="rounded-md border border-edge px-3 py-1.5 text-sm text-ash hover:border-ghost/60 hover:text-bone"
          >
            + New resurrection
          </a>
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

      {report.kind === "ready" && <AnatomyBar anatomy={report.report.anatomy} onView={viewBytes} />}

      <CertificatePanel certificate={certificate} rowCount={rowCount} outcome={outcome} t={t} animating={animating} verification={recheck} fields={detail.field_list.length} />

      <div ref={wrapRef} className="relative grid gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
        {connectorsOn && (
          <Connectors
            wrapRef={wrapRef}
            hexRef={hexRef}
            sideRef={sideRef}
            activeGroup={active}
            visible={connectorsOn}
            version={`${runKey}:${detail.field_list.length}`}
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
          {excerpt && (
            // Its own small scroller, so showing it never moves the page or the hex view's virtual window.
            <div className="mb-2 max-h-[260px] overflow-auto pr-2" data-testid="hex-excerpt-scroller">
              <HexExcerpt state={excerpt} onClose={() => setExcerpt(null)} />
            </div>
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
            spans={model.spans}
            encoding={detail.encoding}
            encodingSource={detail.encoding_source}
            evidence={detail.encoding_evidence ?? null}
            activeGroup={active}
            selectedGroup={pinned}
            onActivate={fromSide}
            onSelect={selectField}
            telemetry={report.kind === "ready" ? report.report.telemetry : null}
          />
          <FindingsCard state={report.kind === "ready" ? { kind: "ready", findings: report.report.findings } : report} onView={viewBytes} />
          <SchemaTable
            key={`schema-${runKey}`}
            animate={animating}
            fields={detail.field_list}
            columnTypes={columnTypes}
            activeGroup={active}
            selectedGroup={pinned}
            onActivate={fromSide}
            onSelect={selectField}
          />
        </div>
      </div>
    </div>
  );
}
