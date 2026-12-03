import { memo, useEffect, useMemo, useState, type CSSProperties, type FocusEvent, type MouseEvent, type RefObject } from "react";
import { KIND_COLOUR, KIND_LABEL, type SpanKind, type SpanModel } from "../../lib/byteMap";
import { BYTES_PER_ROW, asciiChar, hexByte, offsetLabel, rowCount } from "../../lib/hex";

// Fill opacities per state. Text stays at >= 4.5:1 on every fill: bone on the
// 15% / 30% fills (>= 6.5:1), and muted text on the dimmed fill (>= 4.57:1).
const FILL = { idle: 0.15, active: 0.3, dim: 0.05 }; // dim = about 35% of the idle fill
const EDGE_DIM = 0.35;
const RECORD_MARK = "#7CF2B0";

type CellState = "hidden" | "idle" | "dim" | "active";

export function rgba(hex: string, alpha: number): string {
  const h = hex.replace("#", "");
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

type Props = {
  bytes: Uint8Array;
  spans: SpanModel[];
  byteIndex: Int32Array;
  firstRecordOffset: number | null;
  activeGroup: string | null;
  revealed: number;
  /** Hover passes follow=false (highlight only); keyboard focus passes follow=true. */
  onActivate: (groupKey: string | null, follow?: boolean) => void;
  /** During the ritual: ms over which rows stream in, row by row; null when static. */
  streamMs?: number | null;
};

type RowProps = {
  row: number;
  bytes: Uint8Array;
  spans: SpanModel[];
  byteIndex: Int32Array;
  firstRecordOffset: number | null;
  active: string | null; // the active group, only when this row contains it
  dimming: boolean; // something is active and this row has spans
  revealed: number; // reveal threshold, only when this row contains spans
  streamDelay: number | null; // ms before this row streams in (ritual only)
  mark: ByteRange | null; // searched bytes, only when this row contains some
};

/** A byte range [start, end) marked by the search (e.g. one record). */
export type ByteRange = { start: number; end: number };

const MARK_STYLE: CSSProperties = {
  backgroundColor: "rgba(124, 242, 176, 0.3)",
  boxShadow: "inset 0 1px 0 #7CF2B0, inset 0 -1px 0 #7CF2B0",
};

function cellStyle(state: CellState, kind: SpanKind, startEdge: boolean, endEdge: boolean): CSSProperties {
  const colour = KIND_COLOUR[kind];
  if (state === "hidden") {
    return {
      backgroundColor: "transparent",
      borderTopColor: "transparent",
      borderBottomColor: "transparent",
      borderLeftColor: "transparent",
      borderRightColor: "transparent",
    };
  }
  const edge = state === "dim" ? rgba(colour, EDGE_DIM) : colour;
  // Longhands only: mixing the borderColor shorthand with per-side colours lets
  // React drop a side's colour on re-render.
  const style: CSSProperties = {
    backgroundColor: rgba(colour, FILL[state]),
    borderTopColor: edge,
    borderBottomColor: edge,
    borderLeftColor: startEdge ? edge : "transparent",
    borderRightColor: endEdge ? edge : "transparent",
  };
  if (state === "active") {
    // A second inset pixel on the span's outer edges makes a 2px outline,
    // plus a soft glow in the span's own colour.
    const rings = [`inset 0 1px 0 ${colour}`, `inset 0 -1px 0 ${colour}`];
    if (startEdge) rings.push(`inset 1px 0 0 ${colour}`);
    if (endEdge) rings.push(`inset -1px 0 0 ${colour}`);
    rings.push(`0 0 8px ${rgba(colour, 0.55)}`);
    style.boxShadow = rings.join(", ");
  }
  if (state !== "dim") {
    // Phosphor glow on lit bytes (CRT treatment); text colour is unchanged.
    style.textShadow = `0 0 6px ${rgba(colour, state === "active" ? 0.8 : 0.5)}`;
  }
  return style;
}

const HexRow = memo(function HexRow({
  row,
  bytes,
  spans,
  byteIndex,
  firstRecordOffset,
  active,
  dimming,
  revealed,
  streamDelay,
  mark,
}: RowProps) {
  const start = row * BYTES_PER_ROW;
  const marked = (offset: number) => mark !== null && offset >= mark.start && offset < mark.end;
  const end = Math.min(bytes.length, start + BYTES_PER_ROW);

  const cell = (offset: number, kind: "hex" | "ascii") => {
    const col = offset - start;
    const gap = kind === "hex" && col === 7 ? " mr-3" : "";
    const width = kind === "hex" ? "w-[2.6ch]" : "w-[1.15ch]";
    if (offset >= end) {
      return <span key={`${kind}-${offset}`} aria-hidden="true" className={`inline-block border border-transparent ${width}${gap}`} />;
    }
    const b = bytes[offset];
    const text = kind === "hex" ? hexByte(b) : asciiChar(b);
    const sid = byteIndex[offset];
    if (sid < 0) {
      const dataStart = firstRecordOffset !== null && offset === firstRecordOffset;
      const isMarked = marked(offset);
      return (
        <span
          key={`${kind}-${offset}`}
          aria-hidden="true"
          data-marked={isMarked ? "true" : undefined}
          className={`inline-block border border-transparent text-center ${isMarked ? "text-bone" : "text-dust"} ${width}${gap}`}
          style={{ ...(dataStart ? { borderLeftColor: RECORD_MARK } : {}), ...(isMarked ? MARK_STYLE : {}) }}
        >
          {text}
        </span>
      );
    }
    const span = spans[sid];
    const isActive = active === span.groupKey;
    const shown = span.order < revealed;
    const state: CellState = isActive ? "active" : !shown ? "hidden" : dimming ? "dim" : "idle";
    const startEdge = offset === span.offset || col === 0;
    const endEdge = offset === span.offset + span.length - 1 || offset === end - 1 || col === BYTES_PER_ROW - 1;
    const isStart = kind === "hex" && offset === span.offset;
    const textClass = state === "dim" || state === "hidden" ? "text-dust" : "text-bone";
    const ignite = streamDelay !== null && shown ? " ritual-ignite" : "";
    return (
      <span
        key={`${kind}-${offset}`}
        data-group={span.groupKey}
        data-span={span.id}
        data-kind={span.kind}
        data-state={state}
        data-active={isActive ? "true" : "false"}
        data-revealed={shown ? "true" : "false"}
        data-span-start={isStart ? "" : undefined}
        tabIndex={isStart ? 0 : undefined}
        aria-label={
          isStart
            ? `${span.part}, offset ${span.offset}, ${span.length} byte${span.length === 1 ? "" : "s"}, value ${span.valueRepr}`
            : undefined
        }
        aria-hidden={isStart ? undefined : "true"}
        title={`${span.part}: ${span.valueRepr} (offset ${span.offset})`}
        data-marked={marked(offset) ? "true" : undefined}
        className={`inline-block cursor-default border text-center transition-[background-color,box-shadow,color] duration-150 ${width}${gap} ${textClass}${ignite}`}
        style={marked(offset) ? { ...cellStyle(state, span.kind, startEdge, endEdge), ...MARK_STYLE } : cellStyle(state, span.kind, startEdge, endEdge)}
      >
        {text}
      </span>
    );
  };

  const offsets = Array.from({ length: BYTES_PER_ROW }, (_, i) => start + i);
  return (
    <div
      data-testid={`hex-row-${row}`}
      className={`flex h-[26px] items-center whitespace-pre${streamDelay !== null ? " ritual-stream" : ""}`}
      style={streamDelay !== null ? { animationDelay: `${streamDelay}ms` } : undefined}
    >
      <span aria-hidden="true" className="mr-4 select-none text-dust">
        {offsetLabel(start)}
      </span>
      <span className="mr-4 flex gap-[3px]" data-testid={`hex-row-${row}-bytes`}>
        {offsets.map((o) => cell(o, "hex"))}
      </span>
      <span className="flex" data-testid={`hex-row-${row}-ascii`}>
        {offsets.map((o) => cell(o, "ascii"))}
      </span>
    </div>
  );
});

export function HexLegend() {
  const kinds = Object.keys(KIND_LABEL) as Exclude<SpanKind, "other">[];
  return (
    <ul aria-label="Byte colour legend" className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ash">
      {kinds.map((k) => (
        <li key={k} data-testid={`legend-${k}`} className="flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className="inline-block h-3 w-3 rounded-sm border"
            style={{ backgroundColor: rgba(KIND_COLOUR[k], FILL.idle), borderColor: KIND_COLOUR[k] }}
          />
          {KIND_LABEL[k]}
        </li>
      ))}
      <li className="flex items-center gap-1.5">
        <span aria-hidden="true" className="inline-block h-3 w-3 rounded-sm border border-edge" />
        Reserved or record data
      </li>
    </ul>
  );
}

function groupFrom(target: EventTarget | null): string | null {
  const el = target instanceof HTMLElement ? target.closest<HTMLElement>("[data-group]") : null;
  return el?.dataset.group ?? null;
}

/** Fixed height of every hex line (rows, the records boundary and gap lines), for virtualisation. */
export const ROW_H = 26;
const OVERSCAN = 8;
const FALLBACK_VIEWPORT = 600; // when the scroller has no measured height (tests, first paint)
export const COMPACT_HEAD_ROWS = 3;
export const COMPACT_RECORD_ROWS = 3;

type Item = { kind: "row"; row: number } | { kind: "boundary" } | { kind: "gap"; from: number; to: number };

/**
 * Rows shown in the compact preview: the start of the header and the start of
 * the first record (3 rows each), or simply the first 6 rows when they overlap.
 */
export function compactRows(totalRows: number, firstRecordOffset: number | null): number[] {
  const head = Array.from({ length: Math.min(totalRows, COMPACT_HEAD_ROWS) }, (_, i) => i);
  const recordRow = firstRecordOffset === null ? null : Math.floor(firstRecordOffset / BYTES_PER_ROW);
  const rows = new Set(head);
  if (recordRow !== null && recordRow < totalRows) {
    for (let r = recordRow; r < Math.min(totalRows, recordRow + COMPACT_RECORD_ROWS); r++) rows.add(r);
  }
  // Fill up to 6 rows from the top when the two windows overlap or the file is short.
  for (let r = 0; rows.size < COMPACT_HEAD_ROWS + COMPACT_RECORD_ROWS && r < totalRows; r++) rows.add(r);
  return [...rows].sort((a, b) => a - b);
}

function buildItems(rows: number[], boundaryRow: number | null): Item[] {
  const items: Item[] = [];
  rows.forEach((r, i) => {
    const prev = i > 0 ? rows[i - 1] : -1;
    if (r > prev + 1 && prev >= 0) items.push({ kind: "gap", from: prev + 1, to: r - 1 });
    if (r === boundaryRow) items.push({ kind: "boundary" });
    items.push({ kind: "row", row: r });
  });
  return items;
}

type HexDumpProps = Props & {
  /** "compact": header start and first record only; "full": every row, rendered virtually. */
  mode?: "compact" | "full";
  /** The element that scrolls the full view (virtualisation reads its scroll position). */
  scrollRef?: RefObject<HTMLElement>;
  /** Scroll the full view so this byte offset is in view; `nonce` repeats a jump. */
  jumpTo?: { offset: number; nonce: number } | null;
  mark?: ByteRange | null;
};

export const HexDump = memo(function HexDump({
  bytes,
  spans,
  byteIndex,
  firstRecordOffset,
  activeGroup,
  revealed,
  onActivate,
  streamMs = null,
  mode = "full",
  scrollRef,
  jumpTo = null,
  mark = null,
}: HexDumpProps) {
  const rows = rowCount(bytes.length);

  // Per row: which groups it contains and whether it has any spans. Rows only
  // re-render when the highlight, dimming or reveal state that concerns them changes.
  const rowInfo = useMemo(() => {
    const info = Array.from({ length: rows }, () => ({ groups: new Set<string>(), hasSpans: false }));
    for (let o = 0; o < bytes.length; o++) {
      const sid = byteIndex[o];
      if (sid >= 0) {
        const r = Math.floor(o / BYTES_PER_ROW);
        info[r].groups.add(spans[sid].groupKey);
        info[r].hasSpans = true;
      }
    }
    return info;
  }, [bytes.length, byteIndex, rows, spans]);

  const boundaryRow =
    firstRecordOffset !== null && firstRecordOffset < bytes.length
      ? Math.floor(firstRecordOffset / BYTES_PER_ROW)
      : null;

  const items = useMemo(() => {
    const shown = mode === "compact" ? compactRows(rows, firstRecordOffset) : Array.from({ length: rows }, (_, r) => r);
    return buildItems(shown, boundaryRow);
  }, [mode, rows, firstRecordOffset, boundaryRow]);

  // --- Virtual window (full mode) ---
  const [view, setView] = useState({ top: 0, height: FALLBACK_VIEWPORT });
  useEffect(() => {
    const el = scrollRef?.current;
    if (mode !== "full" || !el) return;
    const update = () => setView({ top: el.scrollTop, height: el.clientHeight || FALLBACK_VIEWPORT });
    update();
    el.addEventListener("scroll", update, { passive: true });
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : null;
    ro?.observe(el);
    return () => {
      el.removeEventListener("scroll", update);
      ro?.disconnect();
    };
  }, [mode, scrollRef]);

  // Jump: scroll so the target row sits a third of the way down the view.
  useEffect(() => {
    if (!jumpTo || mode !== "full") return;
    const row = Math.floor(jumpTo.offset / BYTES_PER_ROW);
    const index = items.findIndex((it) => it.kind === "row" && it.row === row);
    if (index < 0) return;
    const el = scrollRef?.current;
    const height = el?.clientHeight || FALLBACK_VIEWPORT;
    const current = el?.scrollTop ?? 0;
    const rowTop = index * ROW_H;
    // Already visible inside the hex container: leave it where it is.
    if (rowTop >= current && rowTop + ROW_H <= current + height) return;
    // Only the hex view's own container scrolls; never the window.
    const top = Math.max(0, rowTop - Math.floor(height / 3));
    if (el) el.scrollTop = top;
    setView({ top, height });
  }, [jumpTo, mode, items, scrollRef]);

  const virtual = mode === "full";
  const first = virtual ? Math.max(0, Math.floor(view.top / ROW_H) - OVERSCAN) : 0;
  const last = virtual ? Math.min(items.length, Math.ceil((view.top + view.height) / ROW_H) + OVERSCAN) : items.length;
  const windowItems = items.slice(first, last);

  const onOver = (e: MouseEvent) => onActivate(groupFrom(e.target));
  const onFocus = (e: FocusEvent) => onActivate(groupFrom(e.target), true);

  return (
    <div
      role="group"
      aria-label={`Hex dump of the first ${bytes.length} bytes`}
      data-mode={mode}
      data-rendered-rows={windowItems.filter((it) => it.kind === "row").length}
      className="font-mono text-[13px] leading-6"
      onMouseOver={onOver}
      onMouseLeave={() => onActivate(null)}
      onFocus={onFocus}
      onBlur={() => onActivate(null)}
    >
      <div aria-hidden="true" className={`mb-1 flex whitespace-pre text-xs text-dust${virtual ? " sticky top-0 z-10 bg-panel" : ""}`}>
        <span className="mr-4">{"offset  "}</span>
        <span className="mr-4 flex gap-[3px]">
          {Array.from({ length: BYTES_PER_ROW }, (_, i) => (
            <span key={i} className={`inline-block w-[2.6ch] border border-transparent text-center${i === 7 ? " mr-3" : ""}`}>
              {hexByte(i)}
            </span>
          ))}
        </span>
        <span>ASCII</span>
      </div>
      <div style={virtual ? { paddingTop: first * ROW_H, paddingBottom: (items.length - last) * ROW_H } : undefined}>
        {windowItems.map((it) => {
          if (it.kind === "boundary") {
            return (
              <p key="boundary" data-testid="records-boundary" className="flex h-[26px] items-center border-t border-edge text-xs text-ash">
                Records begin at offset {firstRecordOffset} (0x{firstRecordOffset!.toString(16).toUpperCase()}), marked with a
                green bar below
              </p>
            );
          }
          if (it.kind === "gap") {
            const n = it.to - it.from + 1;
            return (
              <p key={`gap-${it.from}`} data-testid="hex-gap" className="flex h-[26px] items-center text-xs text-dust">
                ⋯ {n} row{n === 1 ? "" : "s"} hidden (offsets {it.from * BYTES_PER_ROW}–{(it.to + 1) * BYTES_PER_ROW - 1})
              </p>
            );
          }
          const r = it.row;
          const info = rowInfo[r];
          const rowStart = r * BYTES_PER_ROW;
          const rowMark = mark && mark.start < rowStart + BYTES_PER_ROW && mark.end > rowStart ? mark : null;
          return (
            <HexRow
              key={r}
              row={r}
              bytes={bytes}
              spans={spans}
              byteIndex={byteIndex}
              firstRecordOffset={firstRecordOffset}
              active={activeGroup !== null && info.groups.has(activeGroup) ? activeGroup : null}
              dimming={activeGroup !== null && info.hasSpans}
              revealed={info.hasSpans ? revealed : 0}
              streamDelay={streamMs === null ? null : Math.round((streamMs * r) / rows)}
              mark={rowMark}
            />
          );
        })}
      </div>
    </div>
  );
});
