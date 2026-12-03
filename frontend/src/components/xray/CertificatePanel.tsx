import { memo, useId, useState } from "react";
import type { Certificate, CheckResult } from "../../api";
import { CheckDotsButton, CheckPanel } from "../CheckDots";
import { PendingDots, useLanded, VerifyError, VerifyingLine } from "../VerifyStatus";
import type { ProofState } from "../../lib/useProof";
import { prefersReducedMotion } from "./useRitual";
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

export const Stamp = memo(function Stamp({
  outcome,
  animate,
  onClick,
  thump = false,
}: {
  outcome: StampOutcome;
  animate: boolean;
  onClick?: () => void; // toggles the check details (the dots button is the keyboard control)
  thump?: boolean; // lands with a short scale+fade after verification completes
}) {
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
      onClick={onClick}
      className={`inline-block${onClick ? " cursor-pointer" : ""} max-w-full rounded-md border-[3px] border-double px-4 py-2 text-center font-sans text-xs font-bold uppercase tracking-[0.08em] ${outcome.kind === "pass" ? "whitespace-nowrap " : ""}${tone}${
        animate ? " ritual-stamp" : thump ? " cert-thump" : ""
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
  verification,
  fields,
}: {
  certificate: Certificate | null;
  rowCount: number | null; // loaded records, from the certificate or the creating response
  outcome: StampOutcome;
  t: number;
  animating: boolean;
  /** The re-check against the stored source (GET /proof). */
  verification: { state: ProofState; elapsedMs: number; retry: () => void };
  fields: number; // for the verifying line: records × fields
}) {
  const { state, elapsedMs, retry } = verification;
  const checks: CheckResult[] | null = state.kind === "ready" ? (state.proof.check_results ?? null) : null;
  const landed = useLanded(state);
  // The ritual lands its own stamp; after loading, the stamp thumps in instead.
  const thump = !animating && !prefersReducedMotion();
  const [open, setOpen] = useState(false);
  const toggle = () => setOpen((o) => !o);
  const panelId = useId();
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
      {/* Fixed-height slot: loading, the stamp and errors all fit without moving anything. */}
      <div className="mt-3 flex min-h-[4.5rem] flex-col items-center justify-center gap-2" data-testid="stamp-slot" data-verify={state.kind}>
        {state.kind === "loading" && (
          <>
            <PendingDots />
            <VerifyingLine records={rowCount} fields={fields} elapsedMs={elapsedMs} />
          </>
        )}
        {state.kind === "error" && <VerifyError message={state.message} onRetry={retry} />}
        {(state.kind === "ready" || state.kind === "unavailable") && (
          <>
            <div className="flex items-center gap-3">
              {t >= RITUAL.stampAt && landed && (
                <Stamp outcome={outcome} animate={animating} thump={thump} onClick={toggle} />
              )}
              <CheckDotsButton checks={checks} open={open} onToggle={toggle} panelId={panelId} />
            </div>
            <CheckPanel checks={checks} open={open} id={panelId} />
          </>
        )}
      </div>
    </section>
  );
}
