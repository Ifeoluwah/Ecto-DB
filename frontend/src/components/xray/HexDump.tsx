import { memo, useMemo, type CSSProperties, type FocusEvent, type MouseEvent } from "react";
import type { SpanModel } from "../../lib/byteMap";
import { BYTES_PER_ROW, asciiChar, hexByte, offsetLabel, rowCount } from "../../lib/hex";

const GHOST = "#7CF2B0";
const GHOST_DIM = "rgba(124, 242, 176, 0.45)";

type Props = {
  bytes: Uint8Array;
  spans: SpanModel[];
  byteIndex: Int32Array;
  firstRecordOffset: number | null;
  activeGroup: string | null;
  revealed: number;
  onActivate: (groupKey: string | null) => void;
};

type RowProps = {
  row: number;
  bytes: Uint8Array;
  spans: SpanModel[];
  byteIndex: Int32Array;
  firstRecordOffset: number | null;
  active: string | null; // the active group, only when this row contains it
  revealed: number; // the reveal threshold, only when this row contains spans
};

function cellStyle(span: SpanModel, offset: number, col: number, lastInRow: boolean, colour: string): CSSProperties {
  const startEdge = offset === span.offset || col === 0;
  const endEdge = offset === span.offset + span.length - 1 || lastInRow;
  // Longhands only: mixing the borderColor shorthand with per-side colours lets
  // React drop a side's colour on re-render.
  return {
    borderTopColor: colour,
    borderBottomColor: colour,
    borderLeftColor: startEdge ? colour : "transparent",
    borderRightColor: endEdge ? colour : "transparent",
  };
}

const HexRow = memo(function HexRow({ row, bytes, spans, byteIndex, firstRecordOffset, active, revealed }: RowProps) {
  const start = row * BYTES_PER_ROW;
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
      return (
        <span
          key={`${kind}-${offset}`}
          aria-hidden="true"
          className={`inline-block border border-transparent text-center text-dust ${width}${gap}`}
          style={dataStart ? { borderLeftColor: GHOST } : undefined}
        >
          {text}
        </span>
      );
    }
    const span = spans[sid];
    const isActive = active === span.groupKey;
    const shown = span.order < revealed;
    const colour = isActive ? GHOST : shown ? GHOST_DIM : "transparent";
    const isStart = kind === "hex" && offset === span.offset;
    const tone = isActive
      ? "bg-ghost/15 text-ghost shadow-[0_0_8px_rgba(124,242,176,0.35)]"
      : shown
        ? "text-bone"
        : "text-ash";
    return (
      <span
        key={`${kind}-${offset}`}
        data-group={span.groupKey}
        data-span={span.id}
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
        className={`inline-block cursor-default border text-center transition-colors duration-150 ${width}${gap} ${tone}`}
        style={cellStyle(span, offset, col, offset === end - 1 || col === BYTES_PER_ROW - 1, colour)}
      >
        {text}
      </span>
    );
  };

  const offsets = Array.from({ length: BYTES_PER_ROW }, (_, i) => start + i);
  return (
    <div data-testid={`hex-row-${row}`} className="flex whitespace-pre">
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

function groupFrom(target: EventTarget | null): string | null {
  const el = target instanceof HTMLElement ? target.closest<HTMLElement>("[data-group]") : null;
  return el?.dataset.group ?? null;
}

export const HexDump = memo(function HexDump({
  bytes,
  spans,
  byteIndex,
  firstRecordOffset,
  activeGroup,
  revealed,
  onActivate,
}: Props) {
  const rows = rowCount(bytes.length);

  // Per row: which groups it contains and whether it has any spans. Rows only
  // re-render when the highlight or reveal state that concerns them changes.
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

  const onOver = (e: MouseEvent) => onActivate(groupFrom(e.target));
  const onFocus = (e: FocusEvent) => onActivate(groupFrom(e.target));

  return (
    <div
      role="group"
      aria-label={`Hex dump of the first ${bytes.length} bytes`}
      className="font-mono text-[13px] leading-6"
      onMouseOver={onOver}
      onMouseLeave={() => onActivate(null)}
      onFocus={onFocus}
      onBlur={() => onActivate(null)}
    >
      <div aria-hidden="true" className="mb-1 flex whitespace-pre text-xs text-dust">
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
      {Array.from({ length: rows }, (_, r) => (
        <div key={r}>
          {r === boundaryRow && firstRecordOffset !== null && (
            <p data-testid="records-boundary" className="my-1 border-t border-edge pt-1 text-xs text-ash">
              Records begin at offset {firstRecordOffset} (0x{firstRecordOffset.toString(16).toUpperCase()}), marked with
              a green bar below
            </p>
          )}
          <HexRow
            row={r}
            bytes={bytes}
            spans={spans}
            byteIndex={byteIndex}
            firstRecordOffset={firstRecordOffset}
            active={activeGroup !== null && rowInfo[r].groups.has(activeGroup) ? activeGroup : null}
            revealed={rowInfo[r].hasSpans ? revealed : 0}
          />
        </div>
      ))}
    </div>
  );
});
