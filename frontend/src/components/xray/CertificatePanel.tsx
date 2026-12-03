import { useId, useState } from "react";
import type { Certificate, CheckResult } from "../../api";
import { CheckPanel } from "../CheckDots";
import { CertificateSummary, Stamp, type SummaryState } from "../Stamp";
import { PendingDots, useLanded, VerifyError, VerifyingLine } from "../VerifyStatus";
import type { ProofState } from "../../lib/useProof";
import { prefersReducedMotion } from "./useRitual";
import { countAt, RITUAL, stampFromChecks, type StampOutcome } from "../../lib/ritual";
import { Badge } from "../Badge";

export { Stamp };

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
  outcome: StampOutcome; // from the creating response or the stored certificate
  t: number;
  animating: boolean;
  /** The re-check against the stored source (GET /proof). */
  verification: { state: ProofState; elapsedMs: number; retry: () => void };
  fields: number; // for the verifying line: records × fields
}) {
  const { state, elapsedMs, retry } = verification;
  const checks: CheckResult[] | null = state.kind === "ready" ? (state.proof.check_results ?? null) : null;
  // The stamp shows the real verification: the re-checked results when there are any,
  // otherwise the response that created the resurrection or its stored certificate.
  const shown: StampOutcome = checks && checks.length ? stampFromChecks(checks) : outcome;
  const landed = useLanded(state);
  // The ritual lands its own stamp; after loading, the stamp thumps in instead.
  const thump = !animating && !prefersReducedMotion();
  const [open, setOpen] = useState(false);
  const toggle = () => setOpen((o) => !o);
  const panelId = useId();
  const header = certificate?.header_record_count ?? null;
  const examples = certificate?.property_test_example_count ?? null;
  const summary: SummaryState =
    state.kind === "loading" ? "pending" : state.kind === "ready" ? (shown.kind === "pass" ? "pass" : "fail") : "unavailable";
  return (
    <section aria-labelledby="cert-heading" className="panel p-4" data-testid="certificate-panel">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 id="cert-heading" className="label-caps whitespace-nowrap">
          Resurrection Certificate
        </h2>
        <span className="flex flex-wrap items-center gap-2">
          <CertificateSummary state={summary} checks={checks} open={open} onToggle={toggle} panelId={panelId} />
          <Badge tone="neutral" title="Row counts, SHA-256 checksums of normalised values, and a DBF round-trip export">
            Hash-based verification
          </Badge>
        </span>
      </div>
      {/* Fixed-height slot above the stats: loading, the stamp and errors all fit without moving anything. */}
      <div className="my-2 flex min-h-[4.5rem] flex-col items-center justify-center gap-2" data-testid="stamp-slot" data-verify={state.kind}>
        {state.kind === "loading" && (
          <>
            <PendingDots />
            <VerifyingLine records={rowCount} fields={fields} elapsedMs={elapsedMs} />
          </>
        )}
        {state.kind === "error" && <VerifyError message={state.message} onRetry={retry} />}
        {(state.kind === "ready" || state.kind === "unavailable") && t >= RITUAL.stampAt && landed && (
          <Stamp outcome={shown} animate={animating} thump={thump} onClick={toggle} />
        )}
      </div>
      <CheckPanel checks={checks} open={open} id={panelId} />
      <dl className="space-y-1 text-sm" data-testid="stat-strip">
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
    </section>
  );
}
