import { useEffect, useMemo, useRef, useState } from "react";
import { ApiError, getResurrection, listResurrections, type ResurrectionSummary } from "./api";
import { Altar } from "./components/Altar";
import { Header } from "./components/Header";
import { HistoryDrawer } from "./components/HistoryDrawer";
import { GhostDiffPage } from "./components/GhostDiff/GhostDiffPage";
import { GraveyardPage } from "./components/Graveyard/GraveyardPage";
import { ProjectBar, useProject } from "./components/Project/ProjectCrumb";
import { ProjectPage } from "./components/Project/ProjectPage";
import { latestPerSource } from "./components/ResurrectionList";
import { SeanceConsole } from "./components/Seance/SeanceConsole";
import { XRay } from "./components/xray/XRay";
import { forgetReveal } from "./components/xray/useRitual";
import { setCurrentProject, useCurrentProject, useCurrentResurrection } from "./lib/current";
import { navigate, projectFileHref, useHashRoute, xrayHref } from "./router";

/** A file's X-Ray; inside a project, under "Project › file" with the project's file switcher (spec 10 R4.3, R5.2). */
function ProjectFileView({ projectId, fileId }: { projectId: string | null; fileId: string }) {
  const project = useProject(projectId);
  return (
    <div className="space-y-3">
      {project && project.files.some((f) => f.resurrection_id === fileId) && (
        <ProjectBar project={project} fileId={fileId} onPick={(f) => navigate(projectFileHref(project.id, f))} />
      )}
      <XRay key={fileId} id={fileId} />
    </div>
  );
}

export default function App() {
  const route = useHashRoute();
  const [current, setCurrent] = useCurrentResurrection();
  const [currentProject] = useCurrentProject();
  const [listKey, setListKey] = useState(0);
  const [historyOpen, setHistoryOpen] = useState(false); // default closed
  const historyButton = useRef<HTMLButtonElement>(null);
  const [rows, setRows] = useState<ResurrectionSummary[] | null>(null);
  const [rowsFailed, setRowsFailed] = useState(false);

  // One fetch feeds the History count and the drawer; refreshed after each resurrection.
  useEffect(() => {
    let cancelled = false;
    listResurrections()
      .then((r) => {
        if (!cancelled) {
          setRows(r);
          setRowsFailed(false);
        }
      })
      .catch(() => {
        if (!cancelled) setRowsFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [listKey]);
  const entries = useMemo(() => (rows ? latestPerSource(rows) : null), [rows]);
  const historyCount = entries ? entries.filter((e) => !e.latest.is_test_run).length : null;

  // A resurrection named in the URL (X-Ray, History, the Ghost Diff picker) becomes the current one.
  const routeId =
    route.view === "xray" || route.view === "ghost-diff"
      ? (route.id ?? null)
      : route.view === "project-file"
        ? route.file
        : null;
  useEffect(() => {
    if (routeId) setCurrent(routeId);
  }, [routeId, setCurrent]);
  // The current project follows the URL: a project page or a project file sets it; a file named
  // in the URL sets it to that file's project, or clears it for a single file (spec 10 R5.1).
  const routeProject = route.view === "project" || route.view === "project-file" ? route.id : null;
  const fileInUrl = route.view === "xray" || route.view === "ghost-diff" ? (route.id ?? null) : null;
  useEffect(() => {
    if (routeProject) setCurrentProject(routeProject);
  }, [routeProject]);
  useEffect(() => {
    if (!fileInUrl) return;
    let cancelled = false;
    getResurrection(fileInUrl)
      .then((d) => !cancelled && setCurrentProject(d.project_id ?? null))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [fileInUrl]);
  // A stored id that no longer exists (e.g. after `docker compose down -v`) is dropped quietly.
  useEffect(() => {
    if (!current || current === routeId) return;
    let cancelled = false;
    getResurrection(current).catch((err: unknown) => {
      if (!cancelled && err instanceof ApiError && err.status === 404) setCurrent(null);
    });
    return () => {
      cancelled = true;
    };
  }, [current, routeId, setCurrent]);

  // Changing page closes the drawer (keyed on the page, not the route object, which a repeated hashchange renews).
  const pageKey = `${route.view}:${"id" in route ? (route.id ?? "") : ""}`;
  useEffect(() => setHistoryOpen(false), [pageKey]);

  const onResurrected = (id: string) => {
    // Play the ritual for this resurrection even if it was opened before (a reused demo).
    forgetReveal(id);
    setCurrent(id);
    setCurrentProject(null); // an Altar upload or sample is a single file
    setListKey((k) => k + 1);
    navigate(xrayHref(id));
  };

  return (
    <div className="min-h-screen">
      <Header
        ref={historyButton}
        route={route}
        current={current}
        historyCount={historyCount}
        historyOpen={historyOpen}
        onHistory={() => setHistoryOpen((o) => !o)}
      />
      <HistoryDrawer
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        entries={entries}
        failed={rowsFailed}
        activeId={route.view === "xray" ? route.id : current}
        activeProject={currentProject}
        returnFocus={historyButton}
      />
      <main className="mx-auto min-w-0 max-w-[1680px] p-6">
        {route.view === "ghost-diff" && <GhostDiffPage key={route.id ?? "current"} id={route.id} />}
        {route.view === "seance" && <SeanceConsole />}
        {route.view === "graveyard" && <GraveyardPage />}
        {route.view === "altar" && <Altar onResurrected={onResurrected} />}
        {route.view === "xray" && <ProjectFileView key={route.id} projectId={currentProject} fileId={route.id} />}
        {route.view === "project" && <ProjectPage key={route.id} id={route.id} />}
        {route.view === "project-file" && <ProjectFileView key={route.file} projectId={route.id} fileId={route.file} />}
      </main>
    </div>
  );
}
