// Projects this browser created or opened (spec 10 R4.5). Projects are
// unlisted: the server never lists them, so the History drawer shows only these.
// Kept in localStorage (id and name only) and broadcast on change.
import { useEffect, useState } from "react";

const KEY = "lazarus:projects";
const EVENT = "lazarus:projects";
const MAX = 20;

export type RememberedProject = { id: string; name: string };

export function rememberedProjects(): RememberedProject[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(raw)
      ? raw.filter((p): p is RememberedProject => typeof p?.id === "string" && typeof p?.name === "string")
      : [];
  } catch {
    return [];
  }
}

/** Remember a project (most recent first); a known id moves to the top with its current name. */
export function rememberProject(id: string, name: string): void {
  const list = [{ id, name }, ...rememberedProjects().filter((p) => p.id !== id)].slice(0, MAX);
  const before = JSON.stringify(rememberedProjects());
  if (before === JSON.stringify(list)) return;
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    // storage unavailable: the project is simply not remembered
  }
  window.dispatchEvent(new Event(EVENT));
}

export function useRememberedProjects(): RememberedProject[] {
  const [list, setList] = useState(rememberedProjects);
  useEffect(() => {
    const onChange = () => setList(rememberedProjects());
    window.addEventListener(EVENT, onChange);
    return () => window.removeEventListener(EVENT, onChange);
  }, []);
  return list;
}
