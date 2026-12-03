import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";
import { resetLabelRequests } from "../api";
import { setCurrent, setCurrentProject } from "../lib/current";

// Node 26 defines its own global localStorage, which is unusable without
// --localstorage-file and shadows jsdom's. Browsers are unaffected; give the
// tests an in-memory Storage when the global one does not work.
function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (k: string) => (data.has(k) ? data.get(k)! : null),
    key: (i: number) => [...data.keys()][i] ?? null,
    removeItem: (k: string) => void data.delete(k),
    setItem: (k: string, v: string) => void data.set(k, String(v)),
  };
}
if (typeof globalThis.localStorage?.clear !== "function") {
  Object.defineProperty(globalThis, "localStorage", { value: memoryStorage(), configurable: true, writable: true });
}

export function setReducedMotion(reduce: boolean): void {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: (query: string) => ({
      matches: reduce && query.includes("prefers-reduced-motion"),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });
}

beforeEach(() => {
  setReducedMotion(false);
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(async () => {
  cleanup();
  setCurrent(null); // the in-memory current resurrection; a new test is a fresh page load
  setCurrentProject(null);
  sessionStorage.clear();
  localStorage.clear();
  resetLabelRequests();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  window.location.hash = "";
  // jsdom delivers the resulting hashchange as a task; let it fire now, not inside the next test
  // (where it would make a freshly rendered app re-read whatever URL that test has set).
  await new Promise((resolve) => setTimeout(resolve, 0));
});
