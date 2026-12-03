import { useEffect, useRef, type KeyboardEvent, type RefObject } from "react";
import { ResurrectionList, type SourceEntry } from "./ResurrectionList";

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * History as a full-height slide-over (aria-modal, focus trapped). Closes on
 * the backdrop, Esc, × or picking an item; focus then returns to the History
 * button. The slide-in is a one-off animation, off with reduced motion.
 */
export function HistoryDrawer({
  open,
  onClose,
  entries,
  failed,
  activeId,
  returnFocus,
}: {
  open: boolean;
  onClose: () => void;
  entries: SourceEntry[] | null;
  failed: boolean;
  activeId: string | null;
  returnFocus: RefObject<HTMLElement>;
}) {
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    panel.current?.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    const back = returnFocus.current;
    return () => back?.focus();
  }, [open, returnFocus]);

  if (!open) return null;

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key !== "Tab" || !panel.current) return;
    const items = [...panel.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
    if (items.length === 0) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  return (
    <div className="fixed inset-0 z-40" onKeyDown={onKeyDown}>
      <div aria-hidden="true" data-testid="history-backdrop" className="drawer-fade absolute inset-0 bg-black/50" onClick={onClose} />
      <div
        ref={panel}
        id="history-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="history-heading"
        className="drawer-in absolute inset-y-0 left-0 flex w-80 max-w-[85vw] flex-col border-r border-white/10 bg-panel/90 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.05)] backdrop-blur"
      >
        <div className="flex h-14 shrink-0 items-center justify-between border-b border-white/[0.08] px-4">
          <h2 id="history-heading" className="label-caps">
            Past resurrections
          </h2>
          <button
            type="button"
            data-autofocus
            onClick={onClose}
            aria-label="Close history"
            className="flex h-7 w-7 items-center justify-center rounded text-lg leading-none text-zinc-400 hover:bg-white/[0.06] hover:text-bone"
          >
            ×
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto py-2">
          <ResurrectionList entries={entries} failed={failed} activeId={activeId} onPick={onClose} />
        </div>
      </div>
    </div>
  );
}
