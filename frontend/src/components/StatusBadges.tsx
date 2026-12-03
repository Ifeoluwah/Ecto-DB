import { useEffect, useId, useState, type KeyboardEvent } from "react";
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
type CheckState = "checking" | "live" | "down";

function checkState(state: State, check: Check): CheckState {
  if (state.kind === "checking") return "checking";
  return state.kind === "ok" && check.ok(state.health) ? "live" : "down";
}

/**
 * The live checks as one compact pill, "● n/3 checks live": emerald when all
 * pass, amber when some fail, rose when none pass or the API is unreachable.
 * Hover or keyboard focus (or a click/Enter) opens the list of the three checks
 * with each one's state in text, so colour is never the only signal. Esc closes it.
 */
export function StatusBadges() {
  const [state, setState] = useState<State>({ kind: "checking" });
  const [open, setOpen] = useState(false);
  const panelId = useId();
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

  const states = CHECKS.map((c) => checkState(state, c));
  const live = states.filter((s) => s === "live").length;
  const overall = state.kind === "checking" ? "checking" : live === CHECKS.length ? "live" : live === 0 ? "down" : "partial";
  const tone = {
    checking: "border-white/10 bg-white/[0.03] text-zinc-400",
    live: "border-emerald-500/20 bg-emerald-500/10 text-emerald-300",
    partial: "border-amber-500/30 bg-amber-500/10 text-amber-300",
    down: "border-rose-500/30 bg-rose-500/10 text-rose-300",
  }[overall];
  const dot = { checking: "bg-zinc-500", live: "bg-ghost", partial: "bg-amber-400", down: "bg-blood" }[overall];
  const text = state.kind === "checking" ? "checking…" : `${live}/${CHECKS.length} checks live`;
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape" && open) {
      e.stopPropagation();
      setOpen(false);
    }
  };

  return (
    <div className="group relative" data-testid="status-pill-wrap" onKeyDown={onKeyDown} onMouseLeave={() => setOpen(false)}>
      <button
        type="button"
        data-testid="status-pill"
        data-state={overall}
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={`System status: ${text}. ${open ? "Hide" : "Show"} the checks`}
        onClick={() => setOpen((o) => !o)}
        className={`flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-[11px] font-medium uppercase tracking-wider tabular-nums ${tone}`}
      >
        <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${dot}`} />
        {text}
      </button>
      {/* Always in the DOM (read by assistive tech); shown on hover, on keyboard focus, or when opened. */}
      <div
        id={panelId}
        role="region"
        aria-label="System status checks"
        className={`absolute right-0 top-full z-50 mt-1.5 w-max max-w-[20rem] rounded-md border border-white/10 bg-panel p-1.5 text-xs shadow-[inset_0_1px_0_0_rgba(255,255,255,0.05)] ${
          open ? "block" : "hidden group-hover:block group-focus-within:block"
        }`}
        data-testid="status-panel"
      >
        <ul aria-label="System status" className="divide-y divide-white/5">
          {CHECKS.map((check, i) => {
            const status = states[i];
            const reason = state.kind === "unreachable" ? "API unreachable" : check.explains;
            const mark = status === "live" ? "bg-ghost" : status === "down" ? "bg-blood" : "bg-zinc-500";
            const word = status === "live" ? "text-emerald-300" : status === "down" ? "text-rose-300" : "text-zinc-400";
            return (
              <li
                key={check.key}
                data-testid={`status-${check.key}`}
                data-state={status}
                title={`${check.name}: ${reason}`}
                aria-label={`${check.name}: ${status}. ${reason}`}
                className="flex items-start gap-2 px-2 py-1.5"
              >
                <span aria-hidden="true" className={`mt-1 h-1.5 w-1.5 shrink-0 rounded-full ${mark}`} />
                <span>
                  <span className="text-bone">{check.name}</span>
                  <span className={`ml-1.5 font-medium ${word}`}>{status}</span>
                  <span className="mt-0.5 block text-zinc-400">{reason}</span>
                </span>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
