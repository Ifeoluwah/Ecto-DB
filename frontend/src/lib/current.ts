// The current resurrection: the one the user is working on, kept across tabs.
//
// The URL hash is the source of truth when it names one (#/xray/<id>,
// #/ghost-diff/<id>); the id is mirrored to sessionStorage so it survives a
// reload and so tabs without an id in their URL (Ghost Diff, Séance, the Nav's
// X-Ray tab) can use it. Every change is broadcast, so every page follows.
import { useEffect, useState } from "react";

const KEY = "lazarus:current-resurrection";
const EVENT = "lazarus:current-resurrection";

export function getCurrent(): string | null {
  try {
    return sessionStorage.getItem(KEY) || null;
  } catch {
    return null; // storage unavailable: no current resurrection
  }
}

export function setCurrent(id: string | null): void {
  if (getCurrent() === id) return;
  try {
    if (id) sessionStorage.setItem(KEY, id);
    else sessionStorage.removeItem(KEY);
  } catch {
    // storage unavailable: the id still lives for this page via the event below
  }
  window.dispatchEvent(new CustomEvent<string | null>(EVENT, { detail: id }));
}

/** The current resurrection id, updated whenever any page changes it. */
export function useCurrentResurrection(): [string | null, (id: string | null) => void] {
  const [current, setState] = useState<string | null>(getCurrent);
  useEffect(() => {
    const onChange = (e: Event) => setState((e as CustomEvent<string | null>).detail ?? null);
    window.addEventListener(EVENT, onChange);
    return () => window.removeEventListener(EVENT, onChange);
  }, []);
  return [current, setCurrent];
}
