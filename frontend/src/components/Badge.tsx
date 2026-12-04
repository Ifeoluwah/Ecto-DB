import type { ReactNode } from "react";
import type { EncodingSource } from "../api";

type Tone = "extracted" | "inferred" | "neutral" | "pass" | "fail";

const TONES: Record<Tone, string> = {
  // Text colours all meet 4.5:1 on the panel background.
  extracted: "bg-emerald-500/10 text-emerald-300 border-emerald-500/20",
  inferred: "bg-amber/10 text-amber border-amber/30",
  neutral: "bg-white/5 text-zinc-300 border-white/10",
  pass: "bg-emerald-500/10 text-emerald-300 border-emerald-500/20", // verified
  fail: "bg-rose-500/10 text-rose-300 border-rose-500/30", // altered, failed, blocked
};

export function Badge({
  tone,
  title,
  children,
  testId,
  state,
}: {
  tone: Tone;
  title?: string;
  children: ReactNode;
  testId?: string;
  state?: string;
}) {
  return (
    <span
      title={title}
      data-testid={testId}
      data-state={state}
      className={`inline-flex items-center rounded border px-1.5 py-px text-[11px] font-medium uppercase leading-4 tracking-wider ${TONES[tone]}`}
    >
      {children}
    </span>
  );
}

const ENCODING_EXPLANATION: Record<EncodingSource, string> = {
  "Header-Extracted": "Read from the language-driver byte at offset 29.",
  Detected: "Language-driver byte gave no code page; the record bytes decoded as strict UTF-8.",
  Assumed: "No usable language-driver byte and not valid UTF-8; cp1252 assumed.",
  "User-Specified": "Encoding chosen at upload.",
  "Sidecar-declared (.cpg)": "Declared by the .cpg sidecar uploaded with the file; decoded strictly.",
};

export function EncodingSourceBadge({ source }: { source: EncodingSource }) {
  const tone: Tone = source === "Header-Extracted" || source === "Detected" ? "extracted" : "neutral";
  return (
    <Badge tone={tone} title={ENCODING_EXPLANATION[source] ?? source}>
      {source}
    </Badge>
  );
}
