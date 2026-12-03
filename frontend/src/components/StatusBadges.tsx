import { useEffect, useState } from "react";
import { getHealth, type Health } from "../api";

export const HEALTH_POLL_MS = 10_000;

type Check = {
  key: string;
  name: string;
  ok: (h: Health) => boolean;
  explains: string;
};

const CHECKS: Check[] = [
  {
    key: "vault",
    name: "Read-Only Vault",
    ok: (h) => h.readonly_cannot_write,
    explains: "lazarus_readonly cannot write (checked live)",
  },
  {
    key: "watch",
    name: "PostGraphile Watch",
    ok: (h) => h.postgraphile_reachable,
    explains: "GraphQL endpoint reachable in watch mode",
  },
  {
    key: "audit",
    name: "Hash-Chained Audit",
    ok: (h) => h.chain_intact && h.audit_triggers_present,
    explains: "append-only triggers present and hash chain intact",
  },
];

type State = { kind: "checking" } | { kind: "ok"; health: Health } | { kind: "unreachable" };

/**
 * The three live checks as compact status dots (shared status-dot style). Each
 * dot is focusable and names its check and state, in text and in a tooltip on
 * hover or focus, so colour is never the only signal.
 */
export function StatusBadges() {
  const [state, setState] = useState<State>({ kind: "checking" });

  useEffect(() => {
    let cancelled = false;
    const poll = async () => {
      try {
        const health = await getHealth();
        if (!cancelled) setState({ kind: "ok", health });
      } catch {
        if (!cancelled) setState({ kind: "unreachable" });
      }
    };
    poll();
    const timer = window.setInterval(poll, HEALTH_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  return (
    <ul aria-label="System status" className="flex items-center gap-1">
      {CHECKS.map((check) => {
        const status =
          state.kind === "checking"
            ? "checking"
            : state.kind === "ok" && check.ok(state.health)
              ? "live"
              : "down";
        const reason = state.kind === "unreachable" ? "API unreachable" : check.explains;
        const dot = status === "live" ? "bg-ghost" : status === "down" ? "bg-blood" : "bg-zinc-500";
        const tone = status === "live" ? "text-emerald-300" : status === "down" ? "text-rose-300" : "text-zinc-400";
        return (
          <li
            key={check.key}
            data-testid={`status-${check.key}`}
            data-state={status}
            title={`${check.name}: ${reason}`}
            aria-label={`${check.name}: ${status}. ${reason}`}
            tabIndex={0}
            className="group relative flex h-8 w-6 cursor-default items-center justify-center rounded hover:bg-white/[0.04]"
          >
            <span aria-hidden="true" className={`h-2 w-2 rounded-full ${dot}`} />
            {/* The name and state as text: read by assistive tech, shown as a tooltip on hover or focus. */}
            <span
              role="tooltip"
              className="pointer-events-none absolute right-0 top-full z-50 mt-1.5 hidden w-max max-w-[18rem] rounded-md border border-white/10 bg-panel px-2.5 py-1.5 text-xs shadow-[inset_0_1px_0_0_rgba(255,255,255,0.05)] group-hover:block group-focus:block"
            >
              <span className="text-bone">{check.name}</span>
              <span className={`ml-1.5 font-medium ${tone}`}>{status}</span>
              <span className="mt-0.5 block text-zinc-400">{reason}</span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}
