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
