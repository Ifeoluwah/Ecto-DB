import type { ReactNode } from "react";
import type { EncodingSource } from "../api";

type Tone = "extracted" | "inferred" | "neutral";

const TONES: Record<Tone, string> = {
  // Text colours all meet 4.5:1 on the panel background.
  extracted: "bg-emerald-500/10 text-emerald-300 border-emerald-500/20",
  inferred: "bg-amber/10 text-amber border-amber/30",
  neutral: "bg-white/5 text-zinc-300 border-white/10",
};

export function Badge({
  tone,
  title,
  children,
}: {
  tone: Tone;
  title?: string;
  children: ReactNode;
}) {
  return (
    <span
      title={title}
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
};

export function EncodingSourceBadge({ source }: { source: EncodingSource }) {
  const tone: Tone = source === "Header-Extracted" || source === "Detected" ? "extracted" : "neutral";
  return (
    <Badge tone={tone} title={ENCODING_EXPLANATION[source] ?? source}>
      {source}
    </Badge>
  );
}
