import { useState } from "react";
import { Altar } from "./components/Altar";
import { Header } from "./components/Header";
import { Nav } from "./components/Nav";
import { Placeholder } from "./components/Placeholder";
import { ResurrectionList } from "./components/ResurrectionList";
import { navigate, useHashRoute, xrayHref } from "./router";

export default function App() {
  const route = useHashRoute();
  const [listKey, setListKey] = useState(0);

  const onResurrected = (id: string) => {
    setListKey((k) => k + 1);
    navigate(xrayHref(id));
  };

  return (
    <div className="min-h-screen">
      <Header />
      <Nav route={route} />
      <div className="mx-auto flex max-w-[1600px] flex-col gap-6 p-6 lg:flex-row">
        <aside className="w-full shrink-0 lg:w-72">
          <ResurrectionList refreshKey={listKey} activeId={route.view === "xray" ? route.id : null} />
        </aside>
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
          {route.view === "xray" && (
            <Placeholder title="Hex X-Ray" spec="spec 05, Task 6" summary={`Resurrection ${route.id}`} />
          )}
        </main>
      </div>
    </div>
  );
}
