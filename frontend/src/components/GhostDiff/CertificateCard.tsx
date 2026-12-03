import type { ReactNode } from "react";
import { manifestUrl, type Proof, type ProofMetric } from "../../api";
import type { HeaderFacts } from "../../lib/byteMap";
import { dormancy, formatHeaderDate } from "../../lib/time";
import { Badge } from "../Badge";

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

function Check({ label, ok }: { label: string; ok: boolean }) {
  return (
    <li className="flex items-center justify-between gap-3 rounded-md border border-edge px-3 py-1.5 text-sm">
      <span className="text-bone">{label}</span>
      <span className={ok ? "text-ghost" : "text-blood"}>{ok ? "✓ passed" : "✕ failed"}</span>
    </li>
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
  return (
    <section
      aria-labelledby="ghost-cert-heading"
      data-testid="ghost-certificate"
      data-state={cracked ? "cracked" : ok ? "verified" : "mismatch"}
      className={`panel relative space-y-4 overflow-hidden p-5 ${cracked ? "border-blood shadow-[0_0_18px_rgba(255,107,107,0.35)]" : ""}`}
    >
      {cracked && (
        <svg aria-hidden="true" data-testid="certificate-crack" className="pointer-events-none absolute right-6 top-0 h-40 w-24" viewBox="0 0 60 100" fill="none">
          <path d="M40 0 L30 22 L42 34 L24 58 L36 70 L20 100" stroke="#FF6B6B" strokeWidth="2.5" strokeLinejoin="bevel" />
          <path d="M30 22 L18 30 M24 58 L12 62" stroke="#FF6B6B" strokeWidth="1.5" />
        </svg>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="ghost-cert-heading" className="label-caps">
          Resurrection Certificate
        </h2>
        <Badge tone="neutral" title="Record counts, SHA-256 checksums and a DBF round-trip export">
          Hash-based verification
        </Badge>
      </div>

      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
        <div className="flex justify-between gap-3">
          <dt className="text-ash">Records in header</dt>
          <dd className="font-mono text-bone">{proof.header_record_count.toLocaleString("en-US")}</dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-ash">Records in table</dt>
          <dd className="font-mono text-bone" data-testid="table-records">{proof.table_record_count.toLocaleString("en-US")}</dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-ash">Property-test cases</dt>
          <dd className="font-mono text-bone">{cert?.property_test_example_count?.toLocaleString("en-US") ?? "not recorded"}</dd>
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
          <dd className="break-all font-mono text-xs text-bone" data-testid="ghost-table-checksum">{proof.table_checksum}</dd>
        </div>
      </dl>

      <div>
        <h3 className="label-caps mb-2">Verification checks (re-checked now against the stored source)</h3>
        <ul className="grid gap-2 sm:grid-cols-3">
          <Check label="Record count" ok={proof.checks.record_count_ok} />
          <Check label="Checksum" ok={proof.checks.checksum_ok} />
          <Check label="Round-trip export" ok={proof.checks.round_trip_ok} />
        </ul>
      </div>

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
        <a
          href={manifestUrl(id)}
          download
          className="rounded-md border border-ghost/60 px-3 py-1.5 text-ghost hover:bg-ghost/10"
        >
          Download verification manifest
        </a>
      </div>
      <p className="text-xs text-ash">The manifest is unsigned W3C PROV-style JSON-LD.</p>
    </section>
  );
}
