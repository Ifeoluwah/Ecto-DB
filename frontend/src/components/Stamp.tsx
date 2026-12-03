import { memo } from "react";
import type { CheckResult } from "../api";
import type { StampOutcome } from "../lib/ritual";
import { Badge } from "./Badge";
import { CheckDotsButton } from "./CheckDots";

/**
 * The certificate stamp, shared by the X-Ray and the Ghost Diff: tilted,
 * "0 RECORDS LOST · 0 VALUES ALTERED" in emerald or "VERIFICATION FAILED ·
 * <CHECK>" in red, from the real verification result. It lands with the
 * ritual (X-Ray, first visit) or a short thump when results arrive; the
 * reduced-motion rule in index.css makes both instant.
 */
export const Stamp = memo(function Stamp({
  outcome,
  animate = false,
  thump = false,
  onClick,
}: {
  outcome: StampOutcome;
  animate?: boolean; // the X-Ray ritual's own landing
  thump?: boolean; // a short scale+fade when verification results arrive
  onClick?: () => void; // toggles the check details (the dots button is the keyboard control)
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
      data-motion={animate ? "ritual" : thump ? "thump" : "none"}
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

export type SummaryState = "pass" | "fail" | "pending" | "unavailable";

/** The certificate's compact header summary: "✓ VERIFIED · 3/3 checks" plus the ●●● dots button. */
export function CertificateSummary({
  state,
  checks,
  open,
  onToggle,
  panelId,
}: {
  state: SummaryState;
  checks: CheckResult[] | null;
  open: boolean;
  onToggle: () => void;
  panelId: string;
}) {
  const passed = checks?.filter((c) => c.passed).length ?? 0;
  const of = checks && checks.length ? ` · ${passed}/${checks.length} checks` : "";
  const label =
    state === "pass" ? `✓ Verified${of}` : state === "fail" ? `Failed${of}` : state === "pending" ? "Verifying…" : "Not re-checked";
  return (
    <span className="flex items-center gap-2" data-testid="certificate-summary">
      <Badge tone={state === "pass" ? "pass" : state === "fail" ? "fail" : "neutral"} testId="cert-status" state={state === "pass" ? "verified" : state === "fail" ? "failed" : state}>
        {label}
      </Badge>
      {/* Grey dots when not re-checked; hidden only while verifying (the stamp slot shows progress). */}
      {state !== "pending" && <CheckDotsButton checks={checks} open={open} onToggle={onToggle} panelId={panelId} />}
    </span>
  );
}
