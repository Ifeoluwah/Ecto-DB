import type { EncodingEvidence, EncodingSource } from "../../api";

function driverMeaning(raw: string): string {
  return /^0x0+$/i.test(raw) ? "none declared" : "not a recognised code page";
}

function bytesPhrase(n: number): string {
  return `${n} non-ASCII byte${n === 1 ? "" : "s"}`;
}

/**
 * Shown when the header did not declare the encoding (Detected or Assumed):
 * what the header byte said, what was decided, and the evidence for it.
 */
export function EncodingCallout({
  source,
  encoding,
  languageDriver,
  evidence,
}: {
  source: EncodingSource;
  encoding: string;
  languageDriver: string;
  evidence: EncodingEvidence | null;
}) {
  if (source !== "Detected" && source !== "Assumed") return null;
  const label = encoding.toLowerCase() === "utf-8" ? "UTF-8" : encoding;

  let finding: string;
  if (source === "Detected") {
    finding = evidence ? `Detected ${label}: ${bytesPhrase(evidence.non_ascii_bytes)}.` : `Detected ${label}.`;
  } else if (!evidence) {
    finding = `Assumed ${label}: the record bytes are not valid UTF-8.`;
  } else if (evidence.non_ascii_bytes === 0) {
    finding = `Assumed ${label}: all record text is ASCII, so the code page changes no value.`;
  } else {
    finding = `Assumed ${label}: the record bytes are not valid UTF-8; ${bytesPhrase(evidence.non_ascii_bytes)}.`;
  }

  return (
    <aside
      role="note"
      aria-label="Encoding evidence"
      data-testid="encoding-callout"
      className="panel border-l-2 border-l-ghost/60 p-4 text-sm"
    >
      <p className="text-ash">
        Header encoding byte: <span className="font-mono text-bone">{languageDriver}</span> ({driverMeaning(languageDriver)}).
      </p>
      <p className="mt-1 text-bone">{finding}</p>
      {evidence?.example && (
        <p className="mt-1 text-ash">
          Example: <span className="font-mono text-bone">{evidence.example}</span>
        </p>
      )}
    </aside>
  );
}
