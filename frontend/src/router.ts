import { useEffect, useState } from "react";

export type Route =
  | { view: "altar" }
  | { view: "xray"; id: string }
  | { view: "ghost-diff"; id?: string }
  | { view: "seance" }
  | { view: "graveyard" };

export function parseHash(hash: string): Route {
  const path = hash.replace(/^#\/?/, "");
  const [head, ...rest] = path.split("/");
  if (head === "xray" && rest[0]) return { view: "xray", id: decodeURIComponent(rest[0]) };
  if (head === "ghost-diff") return rest[0] ? { view: "ghost-diff", id: decodeURIComponent(rest[0]) } : { view: "ghost-diff" };
  if (head === "seance") return { view: "seance" };
  if (head === "graveyard") return { view: "graveyard" };
  return { view: "altar" };
}

export function xrayHref(id: string): string {
  return `#/xray/${encodeURIComponent(id)}`;
}

export function ghostHref(id: string): string {
  return `#/ghost-diff/${encodeURIComponent(id)}`;
}

export function navigate(hash: string): void {
  window.location.hash = hash;
}

export function useHashRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parseHash(window.location.hash));
  useEffect(() => {
    const onChange = () => setRoute(parseHash(window.location.hash));
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return route;
}
