import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { ApiError, getProjectSummary, type ProjectSummary } from "../api";
import { useRememberedProjects } from "../lib/projects";
import { projectHref } from "../router";
import { ResurrectionList, type SourceEntry } from "./ResurrectionList";

/**
 * Projects this browser created or opened, with their file counts from the server.
 * Projects are unlisted, so nothing else can list them (spec 10 R4.5).
 */
function ProjectList({ onPick, activeProject }: { onPick: () => void; activeProject: string | null }) {
  const remembered = useRememberedProjects();
  const [summaries, setSummaries] = useState<Record<string, ProjectSummary | "gone">>({});
  useEffect(() => {
    let cancelled = false;
    for (const p of remembered) {
      getProjectSummary(p.id)
        .then((s) => !cancelled && setSummaries((m) => ({ ...m, [p.id]: s })))
        .catch((err) => {
          if (!cancelled && err instanceof ApiError && err.status === 404) setSummaries((m) => ({ ...m, [p.id]: "gone" }));
        });
    }
    return () => {
      cancelled = true;
    };
  }, [remembered]);
  const shown = remembered.filter((p) => summaries[p.id] !== "gone");
  if (shown.length === 0) return null;
  return (
    <section aria-labelledby="history-projects" className="pb-2">
      <h3 id="history-projects" className="label-caps px-4 pb-1 pt-1">
        Projects
      </h3>
      <ul data-testid="history-projects">
        {shown.map((p) => {
          const s = summaries[p.id];
          const count = s && s !== "gone" ? s.file_count : null;
          const active = p.id === activeProject;
          return (
            <li key={p.id}>
              <a
                href={projectHref(p.id)}
                onClick={onPick}
                aria-current={active ? "page" : undefined}
                className={`flex h-8 items-center justify-between gap-3 border-l-2 px-4 text-sm hover:bg-white/[0.03] ${
                  active ? "border-ghost bg-emerald-500/[0.06] text-bone" : "border-transparent text-zinc-300"
                }`}
              >
                <span className="truncate">{s && s !== "gone" ? s.name : p.name}</span>
                <span className="shrink-0 font-mono text-xs tabular-nums text-zinc-400">
                  {count === null ? "…" : `${count} ${count === 1 ? "file" : "files"}`}
                </span>
              </a>
            </li>
          );
        })}
      </ul>
      <h3 className="label-caps px-4 pb-1 pt-3">Single files</h3>
    </section>
  );
}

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
  activeProject = null,
  returnFocus,
}: {
  open: boolean;
  onClose: () => void;
  entries: SourceEntry[] | null;
  failed: boolean;
  activeId: string | null;
  activeProject?: string | null;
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
          <ProjectList onPick={onClose} activeProject={activeProject} />
          <ResurrectionList entries={entries} failed={failed} activeId={activeId} onPick={onClose} />
        </div>
      </div>
    </div>
  );
}
