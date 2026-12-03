// The current resurrection: the one the user is working on, shared by every page.
//
// The URL hash is the source of truth when it names one (#/xray/<id>,
// #/ghost-diff/<id>). Otherwise the id lives only in memory for this page load,
// so tabs without an id in their URL (Ghost Diff, Séance, the Nav's X-Ray tab)
// can use it. Nothing is stored: a full reload with no id in the URL starts
// fresh. Every change is broadcast, so every page follows.
import { useEffect, useState } from "react";

const EVENT = "lazarus:current-resurrection";

let current: string | null = null;

export function getCurrent(): string | null {
  return current;
}

export function setCurrent(id: string | null): void {
  if (current === id) return;
  current = id;
  window.dispatchEvent(new CustomEvent<string | null>(EVENT, { detail: id }));
}

// The current project (spec 10 R5.1): in memory too, set by opening a project or
// one of its files, cleared by a single file, "+ New resurrection" or a reload.
const PROJECT_EVENT = "lazarus:current-project";
let currentProject: string | null = null;

export function getCurrentProject(): string | null {
  return currentProject;
}

export function setCurrentProject(id: string | null): void {
  if (currentProject === id) return;
  currentProject = id;
  window.dispatchEvent(new CustomEvent<string | null>(PROJECT_EVENT, { detail: id }));
}

export function useCurrentProject(): [string | null, (id: string | null) => void] {
  const [value, setState] = useState<string | null>(getCurrentProject);
  useEffect(() => {
    const onChange = (e: Event) => setState((e as CustomEvent<string | null>).detail ?? null);
    window.addEventListener(PROJECT_EVENT, onChange);
    setState(getCurrentProject());
    return () => window.removeEventListener(PROJECT_EVENT, onChange);
  }, []);
  return [value, setCurrentProject];
}

/** The current resurrection id, updated whenever any page changes it. */
export function useCurrentResurrection(): [string | null, (id: string | null) => void] {
  const [value, setState] = useState<string | null>(getCurrent);
  useEffect(() => {
    const onChange = (e: Event) => setState((e as CustomEvent<string | null>).detail ?? null);
    window.addEventListener(EVENT, onChange);
    setState(getCurrent()); // catch a change made between render and subscribe
    return () => window.removeEventListener(EVENT, onChange);
  }, []);
  return [value, setCurrent];
}
