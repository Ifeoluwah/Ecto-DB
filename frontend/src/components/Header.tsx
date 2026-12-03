import { forwardRef } from "react";
import type { Route } from "../router";
import { Nav } from "./Nav";
import { StatusBadges } from "./StatusBadges";

function ClockIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.5">
      <circle cx="8" cy="8" r="6.25" />
      <path d="M8 4.5V8l2.5 1.5" strokeLinecap="round" />
    </svg>
  );
}

/**
 * The one top bar (56px): wordmark · the four tabs · live status dots and the
 * History button. On narrow screens the tabs scroll sideways; nothing is clipped, and the status tooltips drop below the bar.
 */
export const Header = forwardRef<HTMLButtonElement, {
  route: Route;
  current: string | null;
  historyCount: number | null;
  historyOpen: boolean;
  onHistory: () => void;
}>(function Header({ route, current, historyCount, historyOpen, onHistory }, historyRef) {
  return (
    <header className="sticky top-0 z-30 border-b border-white/[0.08] bg-crypt/90 backdrop-blur">
      <div className="mx-auto flex h-14 max-w-[1680px] items-center gap-6 px-6">
        <a href="#/altar" className="shrink-0 whitespace-nowrap font-sans text-base font-bold tracking-[0.3em] text-bone">
          LAZARUS <span className="text-ghost">DB</span>
        </a>
        <div className="flex min-w-0 flex-1 justify-center overflow-x-auto">
          <Nav route={route} current={current} />
        </div>
        <div className="flex shrink-0 items-center gap-3">
          <StatusBadges />
          <button
            ref={historyRef}
            type="button"
            aria-label="History"
            aria-haspopup="dialog"
            aria-expanded={historyOpen}
            aria-controls="history-drawer"
            onClick={onHistory}
            className="flex h-8 items-center gap-1.5 rounded-md border border-white/10 px-2.5 text-xs text-zinc-300 hover:bg-white/[0.04] hover:text-bone"
          >
            <ClockIcon />
            <span>History</span>
            {historyCount !== null && (
              <span
                aria-hidden="true"
                data-testid="history-count"
                className="rounded-full bg-white/[0.08] px-1.5 font-mono text-[10px] tabular-nums text-zinc-300"
              >
                {historyCount}
              </span>
            )}
          </button>
        </div>
      </div>
    </header>
  );
});
