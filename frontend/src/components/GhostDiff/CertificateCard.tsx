import { useId, useState, type ReactNode } from "react";
import { exportSqlUrl, manifestUrl, type Proof, type ProofMetric } from "../../api";
import type { HeaderFacts } from "../../lib/byteMap";
import { dormancy, formatHeaderDate } from "../../lib/time";
import { Badge } from "../Badge";
import { CopyButton } from "../CopyButton";
import { CheckPanel } from "../CheckDots";
import { CertificateSummary, Stamp } from "../Stamp";
import { stampFromChecks } from "../../lib/ritual";
import { prefersReducedMotion } from "../xray/useRitual";
import { PendingDots, VerifyError, VerifyingLine } from "../VerifyStatus";
import type { ProofState } from "../../lib/useProof";

const METRIC_LABEL: Record<ProofMetric, string> = {
  non_null: "non-null",
  null: "null",
  distinct: "distinct",
  sum: "sum",
  sha256: "SHA-256",
};

function Tick({ ok }: { ok: boolean | null }) {
  if (ok === null) return <span className="text-dust" aria-label="not applicable">—</span>;
  return ok ? (
    <span className="text-ghost" aria-label="matches">✓</span>
  ) : (
    <span className="font-bold text-blood" aria-label="does not match">✕</span>
  );
}

export function ProofGrid({ proof }: { proof: Proof }) {
  return (
    <div className="max-h-[50vh] overflow-auto rounded-md border border-edge" data-testid="proof-grid">
      <table className="w-full text-left text-sm">
        <caption className="sr-only">Column-level proof: source file vs table, per metric</caption>
        <thead>
          <tr>
            <th scope="col" className="sticky top-0 bg-panel px-3 py-2 text-xs font-medium uppercase tracking-wider text-ash">
              Column
            </th>
            {proof.metrics.map((m) => (
              <th key={m} scope="col" className="sticky top-0 bg-panel px-2 py-2 text-center text-xs font-medium uppercase tracking-wider text-ash">
                {METRIC_LABEL[m]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {proof.columns.map((c) => (
            <tr key={c.column} data-testid={`proof-${c.column}`} data-match={c.all_match ? "true" : "false"} className="border-t border-edge/60">
              <th scope="row" className="px-3 py-1.5 font-mono text-[13px] font-normal text-bone">
                {c.column}
                <span className="text-dust"> {c.type}{c.fallback ? " (text)" : ""}</span>
              </th>
              {proof.metrics.map((m) => (
                <td
                  key={m}
                  className="px-2 py-1.5 text-center"
                  title={`source ${String(c.source[m])} · table ${String(c.table[m])}`}
                  data-metric={m}
                >
                  <Tick ok={c.match[m]} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Skeleton({ w = "w-16" }: { w?: string }) {
  return <span aria-hidden="true" data-testid="skeleton" className={`inline-block h-3.5 ${w} animate-pulse rounded bg-edge align-middle`} />;
}

/**
 * The certificate while its verification is pending, failed, or cannot run.
 * Same structure and height as the finished card, with skeleton values, so
 * nothing jumps when the results arrive. Never an empty card.
 */
export function CertificatePending({
  state,
  elapsedMs,
  onRetry,
  facts,
  records,
  fields,
}: {
  state: ProofState;
  elapsedMs: number;
  onRetry: () => void;
  facts: HeaderFacts;
  records: number | null;
  fields: number;
}) {
  return (
    <section aria-labelledby="ghost-cert-heading" data-testid="ghost-certificate" data-state={`pending-${state.kind}`} aria-busy={state.kind === "loading"} className="panel space-y-4 p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="ghost-cert-heading" className="label-caps">
          Resurrection Certificate
        </h2>
        <Badge tone="neutral" title="Record counts, SHA-256 checksums and a DBF round-trip export">
          Hash-based verification
        </Badge>
      </div>
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
        {["Records in header", "Records in table", "Property-test cases"].map((label) => (
          <div key={label} className="flex justify-between gap-3">
            <dt className="text-ash">{label}</dt>
            <dd>
              <Skeleton />
            </dd>
          </div>
        ))}
        <div className="flex justify-between gap-3">
          <dt className="text-ash">Time of death</dt>
          <dd className="text-right text-bone">
            {facts.lastUpdate.iso ? `Last touched ${formatHeaderDate(facts.lastUpdate.iso)} · ${dormancy(facts.lastUpdate.iso)}` : "—"}
          </dd>
        </div>
        <div className="sm:col-span-2">
          <dt className="text-ash">Table checksum (SHA-256 of normalised values)</dt>
          <dd>
            <Skeleton w="w-full max-w-[32rem]" />
          </dd>
        </div>
      </dl>
      <div className="flex min-h-[2rem] flex-wrap items-center justify-end gap-3">
        {state.kind === "loading" && (
          <>
            <VerifyingLine records={records} fields={fields} elapsedMs={elapsedMs} />
            <PendingDots />
          </>
        )}
        {state.kind === "error" && <VerifyError message={state.message} onRetry={onRetry} />}
        {state.kind === "unavailable" && (
          <p role="alert" className="text-sm text-ash" data-testid="verify-unavailable">
            {state.message}
          </p>
        )}
      </div>
      <div>
        <h3 className="label-caps mb-2">Column-level proof</h3>
        <div className="max-h-[50vh] overflow-hidden rounded-md border border-edge" data-testid="proof-grid-skeleton">
          {Array.from({ length: Math.min(fields, 14) }, (_, i) => (
            <div key={i} className="flex h-[33px] items-center gap-4 border-t border-edge/60 px-3 first:border-t-0">
              <Skeleton w="w-24" />
              <Skeleton w="w-full" />
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

export function CertificateCard({
  id,
  proof,
  facts,
  cracked,
  children,
}: {
  id: string;
  proof: Proof;
  facts: HeaderFacts;
  cracked: boolean;
  children?: ReactNode; // re-verify controls and results (spec 06 Task E)
}) {
  const cert = proof.certificate;
  const chain = proof.audit_chain;
  const ok = proof.all_match && !cracked;
  // The real verification: every re-checked check, the column proof, and the latest re-verify.
  const outcome = stampFromChecks(proof.check_results ?? [], [
    ...(proof.all_match ? [] : ["column proof"]),
    ...(cracked ? ["re-verify"] : []),
  ]);
  const verified = ok && outcome.kind === "pass";
  const [open, setOpen] = useState(false);
  const toggle = () => setOpen((o) => !o);
  const panelId = useId();
  return (
    <section
      aria-labelledby="ghost-cert-heading"
      data-testid="ghost-certificate"
      data-state={cracked ? "cracked" : ok ? "verified" : "mismatch"}
      className={`panel relative space-y-4 overflow-hidden border-t p-5 ${
        verified ? "border-t-emerald-400/70" : "border-t-blood/80"
      } ${cracked ? "border-blood shadow-[0_0_18px_rgba(255,107,107,0.35)]" : ""}`}
    >
      {verified && (
        <div
          aria-hidden="true"
          data-testid="certificate-glow"
          className="pointer-events-none absolute -right-28 -top-28 h-72 w-72 rounded-full bg-[radial-gradient(circle,rgba(16,185,129,0.12),transparent_70%)]"
        />
      )}
      {cracked && (
        <svg aria-hidden="true" data-testid="certificate-crack" className="pointer-events-none absolute right-6 top-0 h-40 w-24" viewBox="0 0 60 100" fill="none">
          <path d="M40 0 L30 22 L42 34 L24 58 L36 70 L20 100" stroke="#FF6B6B" strokeWidth="2.5" strokeLinejoin="bevel" />
          <path d="M30 22 L18 30 M24 58 L12 62" stroke="#FF6B6B" strokeWidth="1.5" />
        </svg>
      )}
      <div className="relative flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="ghost-cert-heading" className="text-base font-medium tracking-tight text-bone">
            Resurrection Certificate
          </h2>
          <CertificateSummary state={verified ? "pass" : "fail"} checks={proof.check_results ?? null} open={open} onToggle={toggle} panelId={panelId} />
          <Badge tone="neutral" title="Record counts, SHA-256 checksums and a DBF round-trip export">
            Hash-based verification
          </Badge>
        </div>
        <div className="flex items-center gap-2">
          <CopyButton text={JSON.stringify(proof, null, 2)} label="Copy proof" />
          <a
            href={manifestUrl(id)}
            download
            title="The manifest is unsigned W3C PROV-style JSON-LD"
            className="rounded-md border border-emerald-400/40 px-2.5 py-1 text-xs text-ghost hover:bg-emerald-500/10"
          >
            Download manifest
          </a>
          {verified && (
            <a
              href={exportSqlUrl(id)}
              download
              title="CREATE TABLE with the same column types, the original .dbf types as column comments, and the data as COPY"
              className="rounded-md border border-emerald-400/40 px-2.5 py-1 text-xs text-ghost hover:bg-emerald-500/10"
            >
              Download verified SQL
            </a>
          )}
        </div>
      </div>

      {/* The stamp, centred above the stat strip; it thumps in when the results arrive. */}
      <div className="flex min-h-[4.5rem] items-center justify-center" data-testid="stamp-slot">
        <Stamp outcome={outcome} thump={!prefersReducedMotion()} onClick={toggle} />
      </div>
      <CheckPanel checks={proof.check_results ?? null} open={open} id={panelId} />
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2" data-testid="stat-strip">
        <div className="flex justify-between gap-3">
          <dt className="text-ash">Records in header</dt>
          <dd className="font-mono tabular-nums text-bone">{proof.header_record_count.toLocaleString("en-US")}</dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-ash">Records in table</dt>
          <dd className="font-mono tabular-nums text-bone" data-testid="table-records">{proof.table_record_count.toLocaleString("en-US")}</dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-ash">Property-test cases</dt>
          <dd className="font-mono tabular-nums text-bone">{cert?.property_test_example_count?.toLocaleString("en-US") ?? "not recorded"}</dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-ash">Time of death</dt>
          <dd className="text-right text-bone" data-testid="ghost-dormant">
            {facts.lastUpdate.iso
              ? `Last touched ${formatHeaderDate(facts.lastUpdate.iso)} · ${dormancy(facts.lastUpdate.iso)}`
              : `not a valid date (${facts.lastUpdate.raw})`}
          </dd>
        </div>
        <div className="sm:col-span-2">
          <dt className="text-ash">Table checksum (SHA-256 of normalised values)</dt>
          <dd className="well mt-1 flex items-center gap-2 px-3 py-1.5">
            <span className="min-w-0 flex-1 break-all font-mono text-xs tabular-nums text-bone" data-testid="ghost-table-checksum">
              {proof.table_checksum}
            </span>
            <CopyButton text={proof.table_checksum} label="Copy checksum" className="shrink-0" />
          </dd>
        </div>
      </dl>


      <div>
        <h3 className="label-caps mb-2">Column-level proof</h3>
        <ProofGrid proof={proof} />
      </div>

      {children}

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-edge pt-3 text-sm">
        <span data-testid="ghost-chain" className={chain?.chain_intact ? "text-ghost" : "text-blood"} title={chain?.note}>
          {chain ? (chain.chain_intact ? "Audit chain intact ✓" : `Audit chain broken at seq ${chain.first_broken_seq}`) : "Audit chain not checked"}
          {cert ? ` · certificate #${cert.seq}` : " · no certificate for this table"}
        </span>
      </div>
      <p className="text-xs text-ash">The manifest is unsigned W3C PROV-style JSON-LD.</p>
    </section>
  );
}
