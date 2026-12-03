import { memo } from "react";
import type { Certificate } from "../../api";
import { countAt, RITUAL, type StampOutcome } from "../../lib/ritual";
import { Badge } from "../Badge";

/** Counts up to the real value during the ritual; the real value is what assistive tech reads. */
function CountUp({ value, t }: { value: number; t: number }) {
  const final = value.toLocaleString("en-US");
  const shown = countAt(t, value).toLocaleString("en-US");
  return (
    <span className="inline-block text-right font-mono tabular-nums" style={{ minWidth: `${final.length}ch` }}>
      <span aria-hidden="true">{shown}</span>
      <span className="sr-only">{final}</span>
    </span>
  );
}

export const Stamp = memo(function Stamp({ outcome, animate }: { outcome: StampOutcome; animate: boolean }) {
  const tone =
    outcome.kind === "pass"
      ? "border-ghost text-ghost shadow-[0_0_14px_rgba(124,242,176,0.35)]"
      : outcome.kind === "fail"
        ? "border-blood text-blood shadow-[0_0_14px_rgba(255,107,107,0.35)]"
        : "border-edge text-ash";
  return (
    <div
      role="status"
      data-testid="ritual-stamp"
      data-outcome={outcome.kind}
      className={`inline-block max-w-full rounded-md border-[3px] border-double px-4 py-2 text-center font-sans text-xs font-bold uppercase tracking-[0.08em] ${outcome.kind === "pass" ? "whitespace-nowrap " : ""}${tone}${
        animate ? " ritual-stamp" : ""
      }`}
      style={{ transform: "rotate(-4deg)" }}
    >
      {outcome.text}
    </div>
  );
});

export function CertificatePanel({
  certificate,
  rowCount,
  outcome,
  t,
  animating,
}: {
  certificate: Certificate | null;
  rowCount: number | null; // loaded records, from the certificate or the creating response
  outcome: StampOutcome;
  t: number;
  animating: boolean;
}) {
  const header = certificate?.header_record_count ?? null;
  const examples = certificate?.property_test_example_count ?? null;
  return (
    <section aria-labelledby="cert-heading" className="panel p-4" data-testid="certificate-panel">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 id="cert-heading" className="label-caps whitespace-nowrap">
          Resurrection Certificate
        </h2>
        <span className="whitespace-nowrap">
          <Badge tone="neutral" title="Row counts, SHA-256 checksums of normalised values, and a DBF round-trip export">
            Hash-based verification
          </Badge>
        </span>
      </div>
      <dl className="space-y-1 text-sm">
        <div className="flex items-baseline justify-between gap-4 px-3">
          <dt className="text-ash">Records loaded</dt>
          <dd data-testid="records-loaded" data-value={rowCount ?? ""} className="text-bone">
            {rowCount === null ? <span className="text-ash">not recorded</span> : <CountUp value={rowCount} t={t} />}
            {header !== null && <span className="text-ash"> of {header.toLocaleString("en-US")} in header</span>}
          </dd>
        </div>
        {examples !== null && (
          <div className="flex items-baseline justify-between gap-4 px-3">
            <dt className="text-ash">Property-test examples</dt>
            <dd className="font-mono text-bone">{examples.toLocaleString("en-US")}</dd>
          </div>
        )}
      </dl>
      {/* Fixed-height slot: the stamp lands without moving anything. */}
      <div className="mt-3 flex min-h-[4.5rem] items-center justify-center" aria-live="polite">
        {t >= RITUAL.stampAt && <Stamp outcome={outcome} animate={animating} />}
      </div>
    </section>
  );
}
