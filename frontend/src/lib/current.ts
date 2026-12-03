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
