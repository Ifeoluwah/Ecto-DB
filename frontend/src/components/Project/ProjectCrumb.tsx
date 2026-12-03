import { useEffect, useState } from "react";
import { getProject, type Project } from "../../api";
import { rememberProject } from "../../lib/projects";
import { projectHref } from "../../router";

/** Loads a project for the breadcrumb (and, later, its file switcher); null until loaded or if it fails. */
export function useProject(projectId: string | null): Project | null {
  const [project, setProject] = useState<Project | null>(null);
  useEffect(() => {
    if (!projectId) {
      setProject(null);
      return;
    }
    setProject((p) => (p?.id === projectId ? p : null));
    let cancelled = false;
    getProject(projectId)
      .then((p) => {
        if (cancelled) return;
        setProject(p);
        rememberProject(p.id, p.name);
      })
      .catch(() => !cancelled && setProject(null));
    return () => {
      cancelled = true;
    };
  }, [projectId]);
  return project;
}

/**
 * The project context bar (spec 10 R5.2): the breadcrumb plus a file switcher
 * listing only this project's files. onPick opens the chosen file on the same page.
 */
export function ProjectBar({
  project,
  fileId,
  onPick,
}: {
  project: Project;
  fileId: string | null;
  onPick: (fileId: string) => void;
}) {
  return (
    <div data-testid="project-bar" className="flex flex-wrap items-center justify-between gap-3">
      <ProjectCrumb project={project} fileId={fileId} />
      {project.files.length > 0 && (
        <label className="flex items-center gap-2 text-xs text-zinc-400">
          File
          <select
            aria-label="Project file"
            value={project.files.some((f) => f.resurrection_id === fileId) ? (fileId as string) : ""}
            onChange={(e) => e.target.value && onPick(e.target.value)}
            className="h-7 max-w-[18rem] truncate rounded-md border border-edge bg-well px-2 font-mono text-xs text-zinc-300"
          >
            {!project.files.some((f) => f.resurrection_id === fileId) && (
              <option value="" disabled>
                Choose a file…
              </option>
            )}
            {project.files.map((f) => (
              <option key={f.resurrection_id} value={f.resurrection_id}>
                {f.filename}
              </option>
            ))}
          </select>
        </label>
      )}
    </div>
  );
}

/** "Project › file": the project links back to its page; the file is where you are. */
export function ProjectCrumb({ project, fileId }: { project: Project; fileId: string | null }) {
  const file = project.files.find((f) => f.resurrection_id === fileId);
  return (
    <nav aria-label="Breadcrumb" data-testid="project-crumb" className="flex min-w-0 items-center gap-1.5 text-sm">
      <a href={projectHref(project.id)} className="truncate text-zinc-300 hover:text-emerald-300">
        {project.name}
      </a>
      {file && (
        <>
          <span aria-hidden="true" className="text-zinc-500">
            ›
          </span>
          <span aria-current="page" className="truncate font-mono text-zinc-100">
            {file.filename}
          </span>
        </>
      )}
    </nav>
  );
}
