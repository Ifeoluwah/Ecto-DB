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
    <ul aria-label="System status" className="flex flex-wrap gap-2">
      {CHECKS.map((check) => {
        const status =
          state.kind === "checking"
            ? "checking"
            : state.kind === "ok" && check.ok(state.health)
              ? "live"
              : "down";
        const reason = state.kind === "unreachable" ? "API unreachable" : check.explains;
        const colour =
          status === "live"
            ? "border-ghost/40 text-ghost"
            : status === "down"
              ? "border-blood/50 text-blood"
              : "border-edge text-dust";
        const dot = status === "live" ? "bg-ghost" : status === "down" ? "bg-blood" : "bg-dust";
        return (
          <li
            key={check.key}
            data-testid={`status-${check.key}`}
            data-state={status}
            title={`${check.name}: ${reason}`}
            className={`flex items-center gap-2 rounded-full border bg-panel px-3 py-1 text-xs font-medium ${colour}`}
          >
            <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${dot}`} />
            <span className="text-bone">{check.name}</span>
            <span>{status}</span>
          </li>
        );
      })}
    </ul>
  );
}
