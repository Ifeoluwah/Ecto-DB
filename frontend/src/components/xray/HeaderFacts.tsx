import { memo, type KeyboardEvent, type ReactNode } from "react";
import type { EncodingEvidence, EncodingSource } from "../../api";
import { headerKey, type HeaderFacts as Facts, type SpanModel } from "../../lib/byteMap";
import { telemetryText, type Telemetry } from "../../lib/findings";
import { RITUAL } from "../../lib/ritual";
import { dormancy, formatHeaderDate } from "../../lib/time";
import { Badge, EncodingSourceBadge } from "../Badge";

const hex = (n: number, width: number) => n.toString(16).toUpperCase().padStart(width, "0");

/** Where a fact lives in the header, from its byte-map spans: "0x00", "0x01–03", "0x240". */
export function offsetTag(spans: SpanModel[], group: string): string | null {
  const own = spans.filter((s) => s.groupKey === group && s.length > 0);
  if (own.length === 0) return null;
  const start = Math.min(...own.map((s) => s.offset));
  const end = Math.max(...own.map((s) => s.offset + s.length - 1));
  const width = Math.max(2, hex(end, 1).length);
  return start === end ? `0x${hex(start, width)}` : `0x${hex(start, width)}–${hex(end, width)}`;
}

function languageMeaning(raw: string, encoding: string, source: EncodingSource): string {
  if (source === "Header-Extracted") return `language byte ${raw} → ${encoding}`;
  return /^0x0+$/i.test(raw) ? `language byte ${raw}: none declared` : `language byte ${raw}: not a recognised code page`;
}

export function decision(source: EncodingSource, encoding: string, evidence: EncodingEvidence | null): string {
  const label = encoding.toLowerCase() === "utf-8" ? "UTF-8" : encoding;
  switch (source) {
    case "Header-Extracted":
      return "read from the header";
    case "Detected":
      return `detected ${label}: record bytes decode as strict UTF-8`;
    case "Assumed":
      return evidence && evidence.non_ascii_bytes === 0
        ? `assumed ${label}: all record text is ASCII`
        : `assumed ${label}: record bytes are not valid UTF-8`;
    case "Sidecar-declared (.cpg)":
      return `${label} declared by the .cpg sidecar`;
    default:
      return `${label} chosen at upload`;
  }
}

/**
 * The encoding footer, one line built from the data: what the language byte
 * says, how the encoding was decided, and (when the backend counted them) the
 * non-ASCII byte count and one decoded sample value.
 */
export function encodingFooter(
  raw: string,
  encoding: string,
  source: EncodingSource,
  evidence: EncodingEvidence | null
): string[] {
  const parts = [languageMeaning(raw, encoding, source), decision(source, encoding, evidence)];
  if (evidence) parts.push(`${evidence.non_ascii_bytes.toLocaleString("en-US")} non-ASCII byte${evidence.non_ascii_bytes === 1 ? "" : "s"}`);
  if (evidence?.example) parts.push(`sample “${evidence.example}”`);
  return parts;
}

type Cell = { label: string; group: string; tag: string | null; value: ReactNode };

export const HeaderFacts = memo(function HeaderFacts({
  facts,
  spans,
  encoding,
  encodingSource,
  evidence = null,
  activeGroup,
  selectedGroup = null,
  onActivate,
  onSelect,
  today = new Date(),
  animate = false,
  telemetry = null,
}: {
  facts: Facts;
  spans: SpanModel[];
  encoding: string;
  encodingSource: EncodingSource;
  evidence?: EncodingEvidence | null;
  activeGroup: string | null;
  selectedGroup?: string | null;
  onActivate: (key: string | null, follow?: boolean) => void;
  /** Click (or Enter) highlights the fact's bytes in the hex view. */
  onSelect?: (key: string, via: "click" | "key") => void;
  today?: Date;
  /** Ritual: each cell types in, one after another. The real text is in the DOM throughout. */
  animate?: boolean;
  /** Encoding telemetry counted by the parser over every text value (GET /findings); replaces the footer when present. */
  telemetry?: Telemetry | null;
}) {
  const tag = (g: string) => offsetTag(spans, headerKey(g));
  const lang = tag("language_driver_byte");
  const cells: Cell[] = [
    {
      label: "Version",
      group: headerKey("version"),
      tag: tag("version"),
      value: (
        <>
          <span className="font-mono">{facts.version.raw}</span> <span className="text-zinc-400">{facts.version.meaning}</span>
        </>
      ),
    },
    {
      label: "Last update",
      group: headerKey("last_update"),
      tag: tag("last_update"),
      value: facts.lastUpdate.iso ? (
        <span data-testid="time-of-death" title={`Header date ${facts.lastUpdate.iso}`}>
          {formatHeaderDate(facts.lastUpdate.iso)} · {dormancy(facts.lastUpdate.iso, today)}
        </span>
      ) : (
        <span className="text-zinc-400">not a valid date ({facts.lastUpdate.raw})</span>
      ),
    },
    { label: "Record count", group: headerKey("record_count"), tag: tag("record_count"), value: <span className="font-mono">{facts.recordCount}</span> },
    { label: "Header length", group: headerKey("header_length"), tag: tag("header_length"), value: <span className="font-mono">{facts.headerLength} bytes</span> },
    { label: "Record length", group: headerKey("record_length"), tag: tag("record_length"), value: <span className="font-mono">{facts.recordLength} bytes</span> },
    {
      label: "Header terminator",
      group: headerKey("terminator"),
      tag: tag("terminator"),
      value:
        facts.terminatorOffset !== null ? (
          <span className="font-mono">0x0D at offset {facts.terminatorOffset}</span>
        ) : (
          <span className="text-zinc-400">not found</span>
        ),
    },
    { label: "Language byte", group: headerKey("language_driver_byte"), tag: lang, value: <span className="font-mono">{facts.languageDriver}</span> },
    {
      label: "Encoding",
      group: headerKey("language_driver_byte"),
      tag: lang ? `from ${lang}` : null,
      value: (
        <span className="inline-flex items-center gap-1.5">
          <span className="font-mono">{encoding}</span>
          <EncodingSourceBadge source={encodingSource} />
        </span>
      ),
    },
  ];

  const footer = telemetry
    ? [telemetryText(telemetry, decision(encodingSource, encoding, evidence))]
    : encodingFooter(facts.languageDriver, encoding, encodingSource, evidence);

  return (
    <section aria-labelledby="facts-heading" className="panel overflow-hidden">
      <div className="flex items-center justify-between px-3 py-2">
        <h2 id="facts-heading" className="text-[11px] font-medium uppercase tracking-wider text-zinc-400">
          Header facts
        </h2>
        <Badge tone="extracted" title="Read directly from the file header">
          Header-Extracted
        </Badge>
      </div>
      {/* Bento grid with 1px white/5 hairlines between cells. */}
      <dl className="grid grid-cols-1 border-t border-white/5 sm:grid-cols-2" data-testid="facts-grid">
        {cells.map((c, i) => {
          const selected = selectedGroup === c.group;
          const active = activeGroup === c.group;
          const onKey = (e: KeyboardEvent) => {
            if (onSelect && (e.key === "Enter" || e.key === " ")) {
              e.preventDefault();
              onSelect(c.group, "key");
            }
          };
          return (
            <div
              key={c.label}
              tabIndex={0}
              data-group={c.group}
              data-fact={c.label}
              data-active={active ? "true" : "false"}
              data-selected={selected ? "true" : "false"}
              aria-current={active ? "true" : undefined}
              onMouseEnter={() => onActivate(c.group)}
              onMouseLeave={() => onActivate(null)}
              onFocus={() => onActivate(c.group, true)}
              onBlur={() => onActivate(null)}
              onClick={onSelect ? () => onSelect(c.group, "click") : undefined}
              onKeyDown={onKey}
              style={animate ? { animationDelay: `${RITUAL.factsStart + i * RITUAL.factStagger}ms` } : undefined}
              className={`min-h-8 cursor-pointer border-b border-l-2 border-b-white/5 px-3 py-1.5 outline-offset-[-2px]${
                i % 2 === 0 ? " sm:border-r sm:border-r-white/5" : ""
              } ${
                selected ? "border-l-emerald-400 bg-emerald-400/[0.08]" : active ? "border-l-transparent bg-white/[0.03]" : "border-l-transparent hover:bg-white/[0.03]"
              }${animate ? " ritual-type" : ""}`}
            >
              <div className="flex items-baseline justify-between gap-2">
                <dt className="text-xs text-zinc-400">{c.label}</dt>
                {c.tag && (
                  <span className="font-mono text-[10px] text-dust" data-testid="offset-tag">
                    {c.tag}
                  </span>
                )}
              </div>
              <dd className="mt-0.5 truncate text-[13px] tabular-nums text-bone">{c.value}</dd>
            </div>
          );
        })}
      </dl>
      <p
        role="note"
        aria-label="Encoding evidence"
        data-testid="encoding-footer"
        data-source={telemetry ? "parser" : "header"}
        className="truncate border-t border-white/5 bg-white/[0.02] px-3 py-1.5 font-mono text-[11px] text-zinc-400"
        title={footer.join(" · ")}
      >
        {footer.join(" · ")}
      </p>
    </section>
  );
});
