import { useEffect, useState } from "react";
import { Altar } from "./components/Altar";
import { Header } from "./components/Header";
import { Nav } from "./components/Nav";
import { Placeholder } from "./components/Placeholder";
import { ResurrectionList } from "./components/ResurrectionList";
import { XRay } from "./components/xray/XRay";
import { forgetReveal } from "./components/xray/useRitual";
import { navigate, useHashRoute, xrayHref } from "./router";

const DRAWER_KEY = "lazarus:drawer-open";

function initialDrawer(): boolean {
  try {
    return localStorage.getItem(DRAWER_KEY) === "1";
  } catch {
    return false;
  }
}

export default function App() {
  const route = useHashRoute();
  const [listKey, setListKey] = useState(0);
  const [drawerOpen, setDrawerOpen] = useState(initialDrawer);

  useEffect(() => {
    try {
      localStorage.setItem(DRAWER_KEY, drawerOpen ? "1" : "0");
    } catch {
      // storage unavailable: the drawer just starts closed next time
    }
  }, [drawerOpen]);

  const onResurrected = (id: string) => {
    // Play the ritual for this resurrection even if it was opened before (a reused demo).
    forgetReveal(id);
    setListKey((k) => k + 1);
    navigate(xrayHref(id));
  };

  return (
    <div className="min-h-screen">
      <Header />
      <Nav route={route} />
      <div className="mx-auto flex max-w-[1680px] gap-4 p-6">
        <div className="flex shrink-0 flex-col items-start gap-2">
          <button
            type="button"
            aria-expanded={drawerOpen}
            aria-controls="past-drawer"
            onClick={() => setDrawerOpen((o) => !o)}
            className="rounded-md border border-edge px-2.5 py-1.5 text-xs text-ash hover:border-ghost/60 hover:text-bone"
          >
            {drawerOpen ? "Hide history" : "History"}
          </button>
          {drawerOpen && (
            <aside id="past-drawer" aria-label="Past resurrections drawer" className="w-[260px] max-w-[260px]">
              <ResurrectionList refreshKey={listKey} activeId={route.view === "xray" ? route.id : null} />
            </aside>
          )}
        </div>
        <main className="min-w-0 flex-1">
          {route.view === "ghost-diff" && (
            <Placeholder
              title="Ghost Diff & Certificate"
              spec="spec 06"
              summary="Before/after view of raw DBF values and normalised Postgres values, with the Resurrection Certificate."
            />
          )}
          {route.view === "seance" && (
            <Placeholder
              title="Séance Console"
              spec="spec 03"
              summary="Plain-English questions over resurrected tables, through three read-only guardrails."
            />
          )}
          {route.view === "altar" && <Altar onResurrected={onResurrected} />}
          {route.view === "xray" && <XRay key={route.id} id={route.id} />}
        </main>
      </div>
    </div>
  );
}
