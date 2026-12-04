import { segmentTitle, shares, type Anatomy, type AnatomyPart } from "../../lib/findings";

// One palette: emerald for live records, amber for parts that need attention, zinc for structure.
const COLOUR: Record<AnatomyPart, string> = {
  header: "bg-zinc-400",
  descriptors: "bg-zinc-500",
  active: "bg-emerald-400/70",
  deleted: "bg-amber/80",
  end_marker: "bg-zinc-300",
  trailing: "bg-amber/50",
};

const n = (x: number) => x.toLocaleString("en-US");

/** The file's bytes, segment by segment, at their real proportions. Click a segment to see its first bytes. */
export function AnatomyBar({ anatomy, onView }: { anatomy: Anatomy; onView: (offset: number, length: number) => void }) {
  const widths = shares(anatomy);
  return (
    <section aria-label="File anatomy" className="panel px-3 py-2" data-testid="anatomy">
      <div className="mb-1.5 flex items-center justify-between">
        <h2 className="text-[11px] font-medium uppercase tracking-wider text-zinc-400">File anatomy</h2>
        <span className="font-mono text-[11px] tabular-nums text-zinc-400" data-testid="anatomy-size">
          {n(anatomy.file_size)} bytes
        </span>
      </div>
      <div className="flex h-3 w-full gap-px overflow-hidden rounded-sm bg-[#0C0C0E]" role="list">
        {anatomy.segments.map((s, i) => (
          <button
            key={s.part}
            type="button"
            role="listitem"
            data-testid={`anatomy-${s.part}`}
            data-bytes={s.bytes}
            title={segmentTitle(s)}
            aria-label={segmentTitle(s)}
            onClick={() => onView(s.offset, Math.min(s.bytes, 32))}
            data-share={widths[i].toFixed(4)}
            // Grows in proportion to its bytes; a 3 px floor keeps a 1-byte segment clickable.
            style={{ flexGrow: s.bytes, flexBasis: 0 }}
            className={`h-full min-w-[3px] hover:brightness-125 ${COLOUR[s.part]}`}
          />
        ))}
      </div>
      <ul className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-zinc-400">
        {anatomy.segments.map((s) => (
          <li key={s.part} className="flex items-center gap-1">
            <span aria-hidden="true" className={`inline-block h-2 w-2 rounded-sm ${COLOUR[s.part]}`} />
            {s.label} <span className="font-mono tabular-nums text-zinc-300">{n(s.bytes)} B</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
