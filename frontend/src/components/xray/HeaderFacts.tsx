import { memo, type ReactNode } from "react";
import type { EncodingSource } from "../../api";
import { headerKey, type HeaderFacts as Facts } from "../../lib/byteMap";
import { RITUAL } from "../../lib/ritual";
import { dormancy, formatHeaderDate } from "../../lib/time";
import { Badge, EncodingSourceBadge } from "../Badge";

type Row = { label: string; group: string; value: ReactNode };

export const ACTIVE_RING = "outline outline-2 outline-ghost shadow-glow";

export const HeaderFacts = memo(function HeaderFacts({
  facts,
  encoding,
  encodingSource,
  activeGroup,
  onActivate,
  today = new Date(),
  animate = false,
}: {
  facts: Facts;
  encoding: string;
  encodingSource: EncodingSource;
  activeGroup: string | null;
  onActivate: (key: string | null, follow?: boolean) => void;
  today?: Date;
  /** Ritual: each fact types in, one after another. The real text is in the DOM throughout. */
  animate?: boolean;
}) {
  let order = 0;
  const rows: Row[] = [
    {
      label: "Version",
      group: headerKey("version"),
      value: (
        <>
          <span className="font-mono">{facts.version.raw}</span> <span className="text-ash">{facts.version.meaning}</span>
        </>
      ),
    },
    {
      label: "Last update",
      group: headerKey("last_update"),
      value: facts.lastUpdate.iso ? (
        <span data-testid="time-of-death" title={`Header date ${facts.lastUpdate.iso}`}>
          Last touched {formatHeaderDate(facts.lastUpdate.iso)} · {dormancy(facts.lastUpdate.iso, today)}
        </span>
      ) : (
        <span className="text-ash">not a valid date ({facts.lastUpdate.raw})</span>
      ),
    },
    { label: "Record count", group: headerKey("record_count"), value: <span className="font-mono">{facts.recordCount}</span> },
    {
      label: "Header length",
      group: headerKey("header_length"),
      value: <span className="font-mono">{facts.headerLength} bytes</span>,
    },
    {
      label: "Record length",
      group: headerKey("record_length"),
      value: <span className="font-mono">{facts.recordLength} bytes</span>,
    },
    {
      label: "Language-driver byte",
      group: headerKey("language_driver_byte"),
      value: <span className="font-mono">{facts.languageDriver}</span>,
    },
  ];
  if (facts.terminatorOffset !== null) {
    rows.push({
      label: "Header terminator",
      group: headerKey("terminator"),
      value: <span className="font-mono">0x0D at offset {facts.terminatorOffset}</span>,
    });
  }

  const item = (key: string, group: string, label: string, value: ReactNode) => {
    const active = activeGroup === group;
    const delay = RITUAL.factsStart + order++ * RITUAL.factStagger;
    return (
      <div
        key={key}
        style={animate ? { animationDelay: `${delay}ms` } : undefined}
        tabIndex={0}
        data-group={group}
        data-active={active ? "true" : "false"}
        aria-current={active ? "true" : undefined}
        onMouseEnter={() => onActivate(group)}
        onMouseLeave={() => onActivate(null)}
        onFocus={() => onActivate(group, true)}
        onBlur={() => onActivate(null)}
        className={`flex items-baseline justify-between gap-4 rounded-md border px-3 py-1.5 transition-shadow duration-150 ${
          active ? `border-transparent bg-ghost/10 ${ACTIVE_RING}` : "border-transparent"
        }${animate ? " ritual-type" : ""}`}
      >
        <dt className="shrink-0 text-sm text-ash">{label}</dt>
        <dd className="text-right text-sm text-bone">{value}</dd>
      </div>
    );
  };

  return (
    <section aria-labelledby="facts-heading" className="panel p-4">
      <div className="mb-2 flex items-center justify-between">
        <h2 id="facts-heading" className="label-caps">
          Header facts
        </h2>
        <Badge tone="extracted" title="Read directly from the 32-byte file header">
          Header-Extracted
        </Badge>
      </div>
      <dl className="space-y-0.5">
        {rows.map((r) => item(r.label, r.group, r.label, r.value))}
        {item(
          "encoding",
          headerKey("language_driver_byte"),
          "Encoding",
          <span className="inline-flex items-center gap-2">
            <span className="font-mono">{encoding}</span>
            <EncodingSourceBadge source={encodingSource} />
          </span>
        )}
      </dl>
    </section>
  );
});
