// Which answer engine produced a Séance result, and why (shared by the badge and the Report).
import type { SeanceResult } from "../api";

type EngineFields = Pick<SeanceResult, "engine" | "mode" | "fallback_reason" | "model" | "attempts" | "retry_reason">;

/** "Groq · Kiro off": the engine that answered, then each one skipped, short. */
export function engineLabel(result: EngineFields): string {
  if (!result.engine) return result.mode === "preset" ? "No engine · preset" : "No engine · your SQL";
  const skipped = (result.fallback_reason ?? "")
    .split("; ")
    .filter(Boolean)
    .map((part) => {
      const [name, ...rest] = part.split(": ");
      return rest.join(": ") === "disabled" ? `${name} off` : `${name} unavailable`;
    });
  return [result.engine, ...skipped].join(" · ");
}

/** The full reason: model, engines skipped and why, and a Ring 1 retry if there was one. */
export function engineTitle(result: EngineFields): string {
  if (!result.engine) {
    return result.mode === "preset"
      ? "Pre-written preset query; no answer engine used."
      : "Your SQL, run as typed through the rings; no answer engine used.";
  }
  const parts = [`Answered by ${result.engine}${result.model ? ` (model ${result.model})` : ""}.`];
  if (result.fallback_reason) parts.push(`Skipped first: ${result.fallback_reason}.`);
  if (result.attempts === 2 && result.retry_reason) parts.push(`Second attempt; Ring 1 rejected the first: ${result.retry_reason}.`);
  return parts.join(" ");
}
