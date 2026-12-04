import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { exportParquetUrl, exportSqlUrl, manifestUrl, offlineVerifierUrl, type Proof, type ProofMetric } from "../../api";
import type { HeaderFacts } from "../../lib/byteMap";
import { formatHeaderDate, monthsBetween } from "../../lib/time";
import { Badge } from "../Badge";
import { CopyButton } from "../CopyButton";
import { CheckDotsButton, CheckPanel } from "../CheckDots";
import { Stamp } from "../Stamp";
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

const n = (v: number) => v.toLocaleString("en-US");

/** "7 yrs" since the header's last-update date (Header-Extracted), and the date itself for the tooltip. */
function dormant(facts: HeaderFacts): { text: string; title: string } {
  if (!facts.lastUpdate.iso) return { text: "—", title: `Last touched: not a valid date (${facts.lastUpdate.raw})` };
  const title = `Last touched ${formatHeaderDate(facts.lastUpdate.iso)} (Header-Extracted)`;
  const months = monthsBetween(facts.lastUpdate.iso, new Date());
  if (months === null) return { text: "—", title: `${title}: dated after today` };
  if (months < 12) return { text: `${months} mo`, title };
  const years = Math.floor(months / 12);
  return { text: `${years} ${years === 1 ? "yr" : "yrs"}`, title };
}

/** One cell of the stat strip: a small label over a mono value. */
function Stat({ label, children, testId, title }: { label: string; children: ReactNode; testId?: string; title?: string }) {
  return (
    <div className="min-w-0 px-3 py-2" title={title}>
      <dt className="text-xs text-zinc-400">{label}</dt>
      <dd className="mt-0.5 truncate font-mono text-sm tabular-nums text-zinc-100" data-testid={testId}>
        {children}
      </dd>
    </div>
  );
}

const STRIP = "grid min-w-0 flex-1 grid-cols-2 divide-white/5 rounded-md border border-white/[0.08] bg-[#0C0C0E] sm:grid-cols-4 sm:divide-x";

/** "sha256: 84bc32b9…5b0224a": the first and last 8 hex digits; the full value is in the tooltip and the copy. */
export function shortSha(sha: string): string {
  return sha.length > 20 ? `sha256: ${sha.slice(0, 8)}…${sha.slice(-8)}` : `sha256: ${sha}`;
}

const MENU_ITEM = "block w-full px-3 py-1.5 text-left text-xs text-zinc-200 hover:bg-white/[0.05] focus:bg-white/[0.06] focus:outline-none";

/** The offline check for this resurrection: the .dbf it came from and its verified SQL export. */
export function verifyCommand(sourceFilename: string, table: string): string {
  const arg = (s: string) => (/[\s"'$`\\]/.test(s) ? `"${s.replace(/(["$`\\])/g, "\\$1")}"` : s);
  return `python verify.py ${arg(sourceFilename)} ${arg(`${table}-verified.sql`)}`;
}

/**
 * One "Export ▾" menu: Verified SQL and Parquet (verified certificates only), Manifest (unsigned),
 * Offline verifier (verify.py), Copy proof.
 * A real menu button: Enter, Space or ArrowDown opens it on the first item, arrows move, Esc closes
 * and returns focus, a click outside closes it.
 */
export function ExportMenu({ id, proof, verified, sourceFilename }: { id: string; proof: Proof; verified: boolean; sourceFilename: string }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState<"idle" | "copied" | "failed">("idle");
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const items = () => [...(wrap.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])') ?? [])];
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);
  useEffect(() => {
    if (copied === "idle") return;
    const t = window.setTimeout(() => setCopied("idle"), 2000);
    return () => window.clearTimeout(t);
  }, [copied]);
  const close = (focusButton = true) => {
    setOpen(false);
    if (focusButton) button.current?.focus();
  };
  const onButtonKey = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      setOpen(true);
      window.setTimeout(() => items()[0]?.focus(), 0);
    }
  };
  const onMenuKey = (e: KeyboardEvent) => {
    const list = items();
    const at = list.indexOf(document.activeElement as HTMLElement);
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = e.key === "ArrowDown" ? (at + 1) % list.length : (at - 1 + list.length) % list.length;
      list[next]?.focus();
    } else if (e.key === "Tab") {
      setOpen(false);
    }
  };
  const copyProof = async () => {
    try {
      if (!navigator.clipboard) throw new Error("no clipboard");
      await navigator.clipboard.writeText(JSON.stringify(proof, null, 2));
      setCopied("copied");
    } catch {
      setCopied("failed");
    }
    close();
  };
  return (
    <div ref={wrap} className="relative shrink-0" data-testid="export-menu">
      <button
        ref={button}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={onButtonKey}
        className="flex h-7 items-center gap-1.5 rounded-md border border-emerald-400/40 px-2.5 text-xs text-ghost hover:bg-emerald-500/10"
      >
        {copied === "copied" ? "Proof copied" : copied === "failed" ? "Copy failed" : "Export"}
        <span aria-hidden="true" className={`transition-transform ${open ? "rotate-180" : ""}`}>
          ▾
        </span>
      </button>
      {open && (
        <div
          id={menuId}
          role="menu"
          aria-label="Export"
          onKeyDown={onMenuKey}
          className="absolute right-0 top-full z-50 mt-1 w-56 overflow-hidden rounded-md border border-white/10 bg-panel py-1 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.05)]"
        >
          {verified ? (
            <a
              role="menuitem"
              href={exportSqlUrl(id)}
              download
              onClick={() => close(false)}
              title="CREATE TABLE with the same column types, the original .dbf types as column comments, and the data as COPY"
              className={MENU_ITEM}
            >
              Verified SQL
            </a>
          ) : (
            <span role="menuitem" aria-disabled="true" title="Only a verified resurrection can be exported as verified SQL" className={`${MENU_ITEM} cursor-not-allowed text-zinc-500 hover:bg-transparent`}>
              Verified SQL
            </span>
          )}
          {verified ? (
            <a
              role="menuitem"
              href={exportParquetUrl(id)}
              download
              onClick={() => close(false)}
              title="Exact column types (decimal, date32, bool, string); source, SHA-256, checksum and certificate in the file metadata; not signed"
              className={MENU_ITEM}
            >
              Parquet
            </a>
          ) : (
            <span role="menuitem" aria-disabled="true" title="Only a verified resurrection can be exported as Parquet" className={`${MENU_ITEM} cursor-not-allowed text-zinc-500 hover:bg-transparent`}>
              Parquet
            </span>
          )}
          <a role="menuitem" href={manifestUrl(id)} download onClick={() => close(false)} title="W3C PROV-style JSON-LD, unsigned" className={MENU_ITEM}>
            Manifest (unsigned)
          </a>
          <a
            role="menuitem"
            href={offlineVerifierUrl}
            download="verify.py"
            onClick={() => close(false)}
            title={verifyCommand(sourceFilename, proof.table)}
            className={MENU_ITEM}
          >
            Offline verifier (verify.py)
          </a>
          <button type="button" role="menuitem" onClick={() => void copyProof()} className={MENU_ITEM}>
            Copy proof
          </button>
        </div>
      )}
    </div>
  );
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
    <section aria-labelledby="ghost-cert-heading" data-testid="ghost-certificate" data-state={`pending-${state.kind}`} aria-busy={state.kind === "loading"} className="panel space-y-3 p-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h2 id="ghost-cert-heading" className="text-base font-medium tracking-tight text-bone" title="Resurrection Certificate">
          Certificate
        </h2>
        <Skeleton w="w-20" />
        <Skeleton w="w-24" />

      </div>
      <div className="flex flex-wrap items-center gap-4">
        <dl className={STRIP}>
          <Stat label="Rows"><Skeleton /></Stat>
          <Stat label="Columns"><Skeleton /></Stat>
          <Stat label="Property tests"><Skeleton /></Stat>
          <Stat label="Dormant" title={dormant(facts).title}>{dormant(facts).text}</Stat>
        </dl>
        <div className="flex h-10 w-[13rem] shrink-0 items-center justify-center" data-testid="stamp-slot">
          {state.kind === "loading" && <PendingDots />}
        </div>
      </div>
      <div className="flex h-8 items-center gap-2 rounded-md border border-white/[0.08] bg-[#0C0C0E] px-3">
        <span className="shrink-0 text-xs text-zinc-400">Table checksum</span>
        <Skeleton w="w-full max-w-[32rem]" />
      </div>
      <div className="flex min-h-[1.75rem] flex-wrap items-center justify-end gap-3">
        {state.kind === "loading" && <VerifyingLine records={records} fields={fields} elapsedMs={elapsedMs} />}
        {state.kind === "error" && <VerifyError message={state.message} onRetry={onRetry} />}
        {state.kind === "unavailable" && (
          <p role="alert" className="text-sm text-ash" data-testid="verify-unavailable">
            {state.message}
          </p>
        )}
      </div>
      <div className="flex h-8 items-center gap-3 rounded-md border border-white/[0.08] px-3" data-testid="proof-grid-skeleton">
        <span className="label-caps">Column proof</span>
        <Skeleton w="w-32" />
      </div>
    </section>
  );
}

/** "Column proof · n/n ✓ ▾": collapsed when every column matches, open and red otherwise. */
function ColumnProof({ proof }: { proof: Proof }) {
  const total = proof.columns.length;
  const matched = proof.columns.filter((c) => c.all_match).length;
  const allOk = matched === total;
  const [open, setOpen] = useState(!allOk);
  useEffect(() => {
    if (!allOk) setOpen(true); // a failure is never hidden behind a click
  }, [allOk]);
  const panel = useId();
  return (
    <div data-testid="column-proof" data-state={allOk ? "pass" : "fail"}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panel}
        onClick={() => setOpen((o) => !o)}
        className={`flex h-8 w-full items-center justify-between gap-3 rounded-md border px-3 text-left text-sm hover:bg-white/[0.03] ${
          allOk ? "border-white/[0.08]" : "border-rose-500/30 bg-rose-500/[0.06]"
        }`}
      >
        <span>
          <span className="label-caps">Column proof</span>
          <span className="text-zinc-500"> · </span>
          <span
            className={`font-mono tabular-nums ${allOk ? "text-zinc-100" : "text-rose-300"}`}
            data-testid="column-proof-summary"
            title={`${n(matched)} of ${n(total)} columns match the source on every metric`}
          >
            {n(matched)}/{n(total)} {allOk ? <span className="text-ghost">✓</span> : <span className="text-blood">✕</span>}
          </span>
        </span>
        <span aria-hidden="true" className={`text-zinc-400 transition-transform ${open ? "rotate-180" : ""}`}>
          ▾
        </span>
      </button>
      {open && (
        <div id={panel} className="mt-2">
          <ProofGrid proof={proof} />
        </div>
      )}
    </div>
  );
}

export function CertificateCard({
  id,
  proof,
  facts,
  cracked,
  footer,
  sourceFilename,
}: {
  id: string;
  proof: Proof;
  facts: HeaderFacts;
  cracked: boolean;
  /** The source .dbf's name, for the offline verifier's command. */
  sourceFilename: string;
  /** The footer row's controls (re-verify, rewrite history), given the chain status to place at its end. */
  footer?: (chain: ReactNode) => ReactNode;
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
  const checks = proof.check_results ?? [];
  const passed = checks.filter((c) => c.passed).length;
  const chainNode = (
    <span data-testid="ghost-chain" className={`text-xs ${chain?.chain_intact ? "text-ghost" : "text-blood"}`} title={chain?.note}>
      {cert ? `Audit #${cert.seq}` : "No certificate"}
      {" · "}
      {chain ? (chain.chain_intact ? "chain intact ✓" : `chain broken at seq ${chain.first_broken_seq}`) : "chain not checked"}
    </span>
  );
  return (
    <section
      aria-labelledby="ghost-cert-heading"
      data-testid="ghost-certificate"
      data-state={cracked ? "cracked" : ok ? "verified" : "mismatch"}
      className={`panel relative space-y-3 overflow-hidden border-t p-4 ${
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

      {/* Header: one line from 1366 px up: title · pill · n/n checks + dots, and one Export menu on the right. */}
      <div className="relative flex flex-wrap items-center justify-between gap-x-3 gap-y-2 lg:flex-nowrap" data-testid="cert-header">
        <div className="flex min-w-0 items-center gap-x-3 lg:flex-nowrap">
          <h2 id="ghost-cert-heading" className="shrink-0 whitespace-nowrap text-base font-medium tracking-tight text-bone" title="Resurrection Certificate">
            Certificate
          </h2>
          <Badge tone={verified ? "pass" : "fail"} testId="cert-status" state={verified ? "verified" : "failed"}>
            {verified ? "✓ Verified" : "✕ Failed"}
          </Badge>
          <span className="flex shrink-0 items-center gap-1.5">
            <span className="whitespace-nowrap font-mono text-xs tabular-nums text-zinc-300" data-testid="cert-checks">
              {passed}/{checks.length} checks
            </span>
            {/* Labelled for assistive tech; each dot has its own tooltip naming the check and its result. */}
            <CheckDotsButton checks={proof.check_results ?? null} open={open} onToggle={toggle} panelId={panelId} />
          </span>
          <Badge tone="neutral" title="Hash-based verification: record counts, SHA-256 checksums and a DBF round-trip export">
            hash-based
          </Badge>
        </div>
        <ExportMenu id={id} proof={proof} verified={verified} sourceFilename={sourceFilename} />
      </div>
      <CheckPanel checks={proof.check_results ?? null} open={open} id={panelId} />

      {/* Body row: the stat strip, and the stamp at ~60% (same component, still thumping in). */}
      <div className="flex flex-wrap items-center gap-4" data-testid="cert-body">
        <dl className={STRIP} data-testid="stat-strip">
          <Stat label="Rows" testId="table-records" title="Header record count / rows in the table">
            {n(proof.header_record_count)} / {n(proof.table_record_count)}
          </Stat>
          <Stat label="Columns">{n(proof.columns.length)}</Stat>
          <Stat label="Property tests">{cert?.property_test_example_count != null ? n(cert.property_test_example_count) : "not recorded"}</Stat>
          <Stat label="Dormant" testId="ghost-dormant" title={dormant(facts).title}>
            {dormant(facts).text}
          </Stat>
        </dl>
        <div className="flex h-10 w-[13rem] shrink-0 items-center justify-center" data-testid="stamp-slot">
          <div className="shrink-0 scale-[0.6]" data-testid="stamp-scale">
            <Stamp outcome={outcome} thump={!prefersReducedMotion()} onClick={toggle} />
          </div>
        </div>
      </div>

      {/* The table checksum: one slim recessed mono line. */}
      <div className="flex h-8 items-center gap-2 rounded-md border border-white/[0.08] bg-[#0C0C0E] px-3" data-testid="checksum-line">
        <span className="shrink-0 text-xs text-zinc-400" title="SHA-256 of the normalised values">Table checksum</span>
        <span className="min-w-0 flex-1 truncate font-mono text-xs tabular-nums text-zinc-100" data-testid="ghost-table-checksum" title={proof.table_checksum}>
          {shortSha(proof.table_checksum)}
        </span>
        <CopyButton text={proof.table_checksum} label="Copy checksum" className="shrink-0" />
      </div>

      {/* Spec 11 Task F: where a pasted link's bytes really came from. */}
      {proof.provenance?.kind === "url" && (
        <div className="flex h-8 items-center gap-2 rounded-md border border-white/[0.08] bg-[#0C0C0E] px-3" data-testid="provenance-url">
          <span className="shrink-0 text-xs text-zinc-400" title="Fetched by the server from this link; the address is the one it connected to">
            Retrieved from
          </span>
          <span className="min-w-0 flex-1 truncate font-mono text-xs text-zinc-300" title={String(proof.provenance.final_url ?? proof.provenance.url)}>
            {String(proof.provenance.final_url ?? proof.provenance.url)}
          </span>
          <span className="shrink-0 font-mono text-xs tabular-nums text-zinc-100" title="Resolved IP address">
            {String(proof.provenance.resolved_ip)}
          </span>
        </div>
      )}
      {/* Spec 11: each sidecar kept with the source, by SHA-256. */}
      {(proof.sidecars ?? []).map((s) => (
        <div key={s.sha256} className="flex h-8 items-center gap-2 rounded-md border border-white/[0.08] bg-[#0C0C0E] px-3" data-testid={`sidecar-${s.kind}`}>
          <span className="shrink-0 text-xs text-zinc-400" title={s.kind === "cpg" ? "Code page sidecar kept with the source" : "Memo sidecar kept with the source"}>
            Sidecar .{s.kind}
          </span>
          <span className="min-w-0 shrink truncate font-mono text-xs text-zinc-300" title={s.filename}>
            {s.filename}
            {s.declares ? ` · declares ${s.declares}` : ""}
            {s.used ? "" : " · not used (encoding override)"}
          </span>
          <span className="min-w-0 flex-1 truncate font-mono text-xs tabular-nums text-zinc-100" title={s.sha256}>
            {shortSha(s.sha256)}
          </span>
          <CopyButton text={s.sha256} label={`Copy .${s.kind} SHA-256`} className="shrink-0" />
        </div>
      ))}

      <ColumnProof proof={proof} />

      {footer ? (
        footer(chainNode)
      ) : (
        <div className="flex items-center justify-end border-t border-white/5 pt-3" data-testid="cert-footer">
          {chainNode}
        </div>
      )}
    </section>
  );
}
