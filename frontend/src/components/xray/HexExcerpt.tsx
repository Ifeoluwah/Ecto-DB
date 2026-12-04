import type { CSSProperties } from "react";
import type { HexWindow } from "../../lib/findings";
import { asciiChar, base64ToBytes, BYTES_PER_ROW, hexByte, offsetLabel } from "../../lib/hex";
import type { ByteRange } from "./HexDump";

const MARK: CSSProperties = { backgroundColor: "rgba(242, 184, 75, 0.18)", borderColor: "rgba(242, 184, 75, 0.7)" };

type State = { window: HexWindow; mark: ByteRange } | { loading: true } | { error: string };

/** Raw bytes of the stored source beyond the first ones kept with the resurrection, with the finding marked. */
export function HexExcerpt({ state, onClose }: { state: State; onClose: () => void }) {
  if ("loading" in state) return <p className="mb-2 text-xs text-ash" data-testid="hex-excerpt">Reading bytes from the stored source…</p>;
  if ("error" in state)
    return (
      <p className="mb-2 text-xs text-ash" data-testid="hex-excerpt">
        {state.error}
      </p>
    );
  const { window: w, mark } = state;
  const bytes = base64ToBytes(w.bytes);
  const rows = Math.ceil(bytes.length / BYTES_PER_ROW);
  const marked = (o: number) => o >= mark.start && o < mark.end;
  return (
    <div className="mb-3 border-b border-edge pb-2 font-mono text-[13px] leading-6" data-testid="hex-excerpt" data-offset={w.offset}>
      <div className="mb-1 flex items-center justify-between font-sans text-xs text-ash">
        <span>
          Bytes {w.offset.toLocaleString("en-US")}–{(w.offset + w.length - 1).toLocaleString("en-US")} of{" "}
          {w.file_size.toLocaleString("en-US")} · stored source file
        </span>
        <button type="button" onClick={onClose} className="text-ash hover:text-bone">
          Close
        </button>
      </div>
      {Array.from({ length: rows }, (_, r) => {
        const start = w.offset + r * BYTES_PER_ROW;
        const offs = Array.from({ length: BYTES_PER_ROW }, (_, i) => start + i);
        return (
          <div key={r} className="flex whitespace-pre" data-testid="excerpt-row">
            <span className="mr-4 text-dust">{offsetLabel(start)}</span>
            <span className="mr-4 flex gap-[3px]">
              {offs.map((o, i) => {
                const b = bytes[o - w.offset];
                return (
                  <span
                    key={o}
                    data-marked={b !== undefined && marked(o) ? "true" : undefined}
                    className={`inline-block w-[2.6ch] border border-transparent text-center ${b === undefined ? "" : marked(o) ? "text-bone" : "text-dust"}${i === 7 ? " mr-3" : ""}`}
                    style={b !== undefined && marked(o) ? MARK : undefined}
                  >
                    {b === undefined ? "" : hexByte(b)}
                  </span>
                );
              })}
            </span>
            <span className="flex">
              {offs.map((o) => {
                const b = bytes[o - w.offset];
                return (
                  <span key={o} className={`inline-block w-[1ch] text-center ${b !== undefined && marked(o) ? "text-bone" : "text-dust"}`}>
                    {b === undefined ? "" : asciiChar(b)}
                  </span>
                );
              })}
            </span>
          </div>
        );
      })}
    </div>
  );
}
