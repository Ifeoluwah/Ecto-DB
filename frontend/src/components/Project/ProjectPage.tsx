import { useEffect, useRef, useState, type DragEvent } from "react";
import { ApiError, getProject, uploadProjectFile, type Project, type ProjectFile } from "../../api";
import { rememberProject } from "../../lib/projects";
import { formatHeaderDate } from "../../lib/time";
import { navigate, projectFileHref } from "../../router";
import { EncodingSourceBadge } from "../Badge";

const MAX_BYTES = 50 * 1024 * 1024;
const POLL_MS = 3000;

type UploadState = "waiting" | "uploading" | "resurrected" | "already" | "refused" | "error";
type UploadRow = { key: string; name: string; state: UploadState; detail?: string };

function message(err: unknown): string {
  if (err instanceof ApiError) return err.status === 429 ? err.detail : `HTTP ${err.status}: ${err.detail}`;
  return "Could not reach the Lazarus DB API.";
}

const n = (v: number) => v.toLocaleString("en-GB");
const plural = (v: number, one: string, many = `${one}s`) => `${n(v)} ${v === 1 ? one : many}`;

/** "N files · R records · V of N verified · tools would have altered T values · Lazarus 0", all from the API. */
export function TotalsStrip({ project }: { project: Project }) {
  const t = project.totals;
  const parts: { text: string; tone?: string; testid: string }[] = [
    { text: plural(t.files, "file"), testid: "total-files" },
    { text: plural(t.records, "record"), testid: "total-records" },
    {
      text: `${n(t.verified)} of ${n(t.files)} verified`,
      tone: t.files > 0 && t.verified === t.files ? "text-emerald-300" : t.files > 0 ? "text-amber-300" : undefined,
      testid: "total-verified",
    },
  ];
  if (t.files > 0) {
    parts.push(
      t.tools_pending > 0
        ? { text: `comparing standard tools on ${plural(t.tools_pending, "file")}…`, testid: "total-tools" }
        : { text: `tools would have altered ${plural(t.tools_altered ?? 0, "value")}`, tone: "text-rose-300", testid: "total-tools" },
    );
    parts.push(
      t.lazarus_altered === 0
        ? { text: "Lazarus 0", tone: "text-emerald-300", testid: "total-lazarus" }
        : { text: "Lazarus: not every file verified", tone: "text-amber-300", testid: "total-lazarus" },
    );
  }
  return (
    <p data-testid="project-totals" className="font-mono text-sm tabular-nums text-zinc-100">
      {parts.map((p, i) => (
        <span key={p.testid}>
          {i > 0 && <span className="text-zinc-500">{" · "}</span>}
          <span data-testid={p.testid} className={p.tone}>
            {p.text}
          </span>
        </span>
      ))}
    </p>
  );
}

function Dot({ ok, label, testid }: { ok: boolean | null; label: string; testid: string }) {
  const tone = ok === null ? "bg-dust" : ok ? "bg-ghost" : "bg-blood";
  const state = ok === null ? "unknown" : ok ? "pass" : "fail";
  return (
    <span
      data-testid={testid}
      data-state={state}
      title={`${label}: ${ok === null ? "not recorded" : ok ? "passed" : "failed"}`}
      className={`inline-block h-2 w-2 rounded-full ${tone}`}
    />
  );
}

/** Records (header = loaded), Certificate (round trip verified), Chain (certificate log intact). */
export function VerificationDots({ file, chainIntact }: { file: ProjectFile; chainIntact: boolean }) {
  const c = file.certificate;
  const label = c.verified ? "verified" : c.present ? "not verified" : "no certificate";
  return (
    <span className="inline-flex items-center gap-1" aria-label={`Verification: ${label}`} data-testid="verification-dots">
      <Dot ok={c.present ? c.records_match : null} label="Records" testid="dot-records" />
      <Dot ok={c.present ? c.verified : null} label="Certificate" testid="dot-certificate" />
      <Dot ok={chainIntact} label="Chain" testid="dot-chain" />
    </span>
  );
}

function toolsCell(f: ProjectFile) {
  if (f.real_tools_status === "pending") return <span className="text-zinc-400">comparing…</span>;
  if (f.real_tool_total === null) return <span className="text-zinc-400" title="No standard tool could read this file">tools failed</span>;
  const worst = f.real_tools?.find((t) => t.tool === f.worst_tool);
  return (
    <span className={f.real_tool_total > 0 ? "text-rose-300" : "text-zinc-100"} title={worst ? `${worst.name} (default settings)` : undefined}>
      {n(f.real_tool_total)}
    </span>
  );
}

function FileTable({ project }: { project: Project }) {
  if (project.files.length === 0) {
    return <p className="px-4 py-6 text-sm text-zinc-400">No files yet. Drop .dbf files above to resurrect them into this project.</p>;
  }
  return (
    <table className="w-full text-sm" data-testid="project-files">
      <thead>
        <tr className="border-b border-white/5 text-left text-xs text-zinc-400">
          <th className="px-4 py-2 font-normal">File</th>
          <th className="px-3 py-2 text-right font-normal">Records</th>
          <th className="px-3 py-2 font-normal">Encoding</th>
          <th className="px-3 py-2 font-normal">Verification</th>
          <th className="px-3 py-2 font-normal" title="The header's last-update date (Header-Extracted)">Time of death</th>
          <th className="px-4 py-2 text-right font-normal" title="Values the worst standard tool altered (default settings)">Tools altered</th>
        </tr>
      </thead>
      <tbody>
        {project.files.map((f) => {
          const href = projectFileHref(project.id, f.resurrection_id);
          return (
            <tr
              key={f.resurrection_id}
              data-testid="project-file-row"
              onClick={(e) => {
                if (!(e.target as HTMLElement).closest("a")) navigate(href);
              }}
              className="h-8 cursor-pointer border-b border-white/5 last:border-0 hover:bg-white/[0.03]"
            >
              <td className="max-w-[22rem] truncate px-4 font-mono text-zinc-100">
                <a href={href} className="hover:text-emerald-300" title={f.filename}>
                  {f.filename}
                </a>
              </td>
              <td className="px-3 text-right font-mono tabular-nums text-zinc-100">{f.records === null ? "—" : n(f.records)}</td>
              <td className="px-3 font-mono text-zinc-100">
                <span className="inline-flex items-center gap-2">
                  {f.encoding} <EncodingSourceBadge source={f.encoding_source} />
                </span>
              </td>
              <td className="px-3">
                <VerificationDots file={f} chainIntact={project.certificate_chain_intact} />
              </td>
              <td className="px-3 font-mono tabular-nums text-zinc-100">{f.header_date ? formatHeaderDate(f.header_date) : "—"}</td>
              <td className="px-4 text-right font-mono tabular-nums">{toolsCell(f)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

const STATE_TEXT: Record<UploadState, string> = {
  waiting: "waiting",
  uploading: "resurrecting and verifying…",
  resurrected: "resurrected",
  already: "already in this project",
  refused: "refused",
  error: "failed",
};

export function ProjectPage({ id }: { id: string }) {
  const [project, setProject] = useState<Project | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [uploads, setUploads] = useState<UploadRow[]>([]);
  const [dragging, setDragging] = useState(false);
  const busy = uploads.some((u) => u.state === "waiting" || u.state === "uploading");
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let cancelled = false;
    getProject(id)
      .then((p) => {
        if (cancelled) return;
        setProject(p);
        setError(null);
        rememberProject(p.id, p.name);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof ApiError && err.status === 404 ? "No project with this link." : message(err));
      });
    return () => {
      cancelled = true;
    };
  }, [id, version]);

  // While standard tools are still being compared, look again shortly.
  const pending = project?.totals.tools_pending ?? 0;
  useEffect(() => {
    if (pending === 0) return;
    const timer = window.setTimeout(() => setVersion((v) => v + 1), POLL_MS);
    return () => window.clearTimeout(timer);
  }, [pending, project]);

  const setRow = (key: string, patch: Partial<UploadRow>) =>
    setUploads((rows) => rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const addFiles = async (list: FileList | File[] | null | undefined) => {
    const files = [...(list ?? [])];
    if (files.length === 0 || busy) return;
    const rows: UploadRow[] = files.map((f, i) => {
      const key = `${Date.now()}-${i}-${f.name}`;
      if (!f.name.toLowerCase().endsWith(".dbf")) return { key, name: f.name, state: "refused", detail: "not a .dbf file" };
      if (f.size > MAX_BYTES) return { key, name: f.name, state: "refused", detail: "larger than the 50 MB upload limit" };
      return { key, name: f.name, state: "waiting" };
    });
    setUploads(rows);
    // One request per file, in order, so each stays under the upload limit.
    for (const [i, row] of rows.entries()) {
      if (row.state !== "waiting") continue;
      setRow(row.key, { state: "uploading" });
      try {
        const r = await uploadProjectFile(id, files[i]);
        if (r.status === "resurrected") {
          const ok = r.verification.round_trip_verified;
          setRow(row.key, { state: ok ? "resurrected" : "error", detail: ok ? `${n(r.row_count)} records · verified` : "not verified" });
        } else if (r.status === "already_in_project") {
          setRow(row.key, { state: "already" });
        } else {
          setRow(row.key, { state: "refused", detail: r.reasons?.length ? r.reasons.join("; ") : r.detail });
        }
      } catch (err) {
        setRow(row.key, { state: "error", detail: message(err) });
      }
      setVersion((v) => v + 1);
    }
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    void addFiles(e.dataTransfer.files);
  };

  if (error) {
    return (
      <p className="panel p-6 text-sm text-zinc-300" role="alert">
        {error}
      </p>
    );
  }
  if (!project) {
    return (
      <p className="panel p-6 text-sm text-zinc-400" role="status">
        Opening the project…
      </p>
    );
  }
  return (
    <div className="space-y-4" data-testid="project-page">
      <header className="space-y-2">
        <p className="label-caps">Project</p>
        <h1 className="break-words text-2xl font-medium tracking-tight text-bone">{project.name}</h1>
        <TotalsStrip project={project} />
      </header>

      {/* Spec 10 R6.1: say exactly what "unlisted" means; there are no accounts. */}
      <p
        role="note"
        data-testid="unlisted-note"
        className="rounded-md border border-amber-500/20 bg-amber-500/10 px-3 py-2 text-xs text-amber-200"
      >
        Projects are unlisted, not private: anyone with this link can view them. Their tables can also be read through
        the public read-only GraphQL API.
      </p>

      <div
        data-testid="project-drop-zone"
        data-dragging={dragging ? "true" : "false"}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed px-5 py-4 ${
          dragging ? "border-emerald-400/60 bg-emerald-500/[0.06]" : "border-white/15 bg-white/[0.02]"
        }`}
      >
        <p className="text-sm text-zinc-300">
          Drop several <span className="font-mono text-bone">.dbf</span> files here. Each is resurrected and verified on its own, up to 50 MB.
        </p>
        <button
          type="button"
          disabled={busy}
          onClick={() => input.current?.click()}
          className="rounded-md border border-emerald-400/30 bg-emerald-500/10 px-3 py-1.5 text-sm text-emerald-200 hover:bg-emerald-500/20 disabled:opacity-40"
        >
          Choose files
        </button>
        <input
          ref={input}
          type="file"
          accept=".dbf"
          multiple
          aria-label="DBF files"
          className="hidden"
          onChange={(e) => {
            void addFiles(e.target.files);
            e.target.value = "";
          }}
        />
      </div>

      {uploads.length > 0 && (
        <ul className="panel divide-y divide-white/5 text-sm" aria-label="Uploads" data-testid="project-uploads">
          {uploads.map((u) => (
            <li key={u.key} data-testid="upload-row" data-state={u.state} className="flex h-8 items-center justify-between gap-3 px-4">
              <span className="truncate font-mono text-zinc-100">{u.name}</span>
              <span
                className={`shrink-0 text-xs ${
                  u.state === "resurrected" ? "text-emerald-300" : u.state === "refused" || u.state === "error" ? "text-rose-300" : "text-zinc-400"
                }`}
              >
                {STATE_TEXT[u.state]}
                {u.detail ? `: ${u.detail}` : ""}
              </span>
            </li>
          ))}
        </ul>
      )}

      <section className="panel overflow-x-auto" aria-label="Files in this project">
        <FileTable project={project} />
      </section>
    </div>
  );
}
