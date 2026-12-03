import { useEffect, useRef, useState, type DragEvent, type FormEvent } from "react";
import { ApiError, createProject, demoResurrect, getDemoProject, getGraveyard, resurrect, type GraveyardArchive } from "../api";
import { rememberProject } from "../lib/projects";
import { navigate, projectHref } from "../router";
import { formatHeaderDate } from "../lib/time";
import { RefusalCard } from "./RefusalCard";
import { Sigil } from "./Sigil";

export const ENCODING_OPTIONS = ["cp437", "cp850", "cp1252", "cp852", "cp866", "cp1250", "utf-8"];
const MAX_BYTES = 50 * 1024 * 1024;

type Status =
  | { kind: "idle" }
  | { kind: "uploading"; message: string }
  | { kind: "already"; id: string; createdAt: string | null; verified: boolean }
  | { kind: "error"; message: string; hint?: string; reasons?: string[] };

function describe(err: unknown): { message: string; hint?: string; reasons?: string[] } {
  if (err instanceof ApiError && err.reasons && err.reasons.length > 0) {
    return { message: err.detail, reasons: err.reasons };
  }
  if (err instanceof ApiError) {
    if (err.status === 413) return { message: "The file is larger than the 50 MB upload limit." };
    if (err.status === 422) {
      const encodingProblem = /decode|encoding/i.test(err.detail);
      return {
        message: err.detail,
        hint: encodingProblem
          ? "If you know the file's code page, choose it in the encoding override and try again."
          : undefined,
      };
    }
    if (err.status === 429) return { message: err.detail };
    return { message: `The server could not resurrect this file (HTTP ${err.status}). ${err.detail}` };
  }
  return { message: "Could not reach the Lazarus DB API. Check that the backend is running." };
}

/** One-click samples: the existing demo endpoint and its allowlist (backend demo/router.py DEMO_FILES). */
export const SAMPLES = [
  { name: "census", label: "Census counties", file: "tl_2019_us_county.dbf" },
  { name: "countries", label: "Natural Earth countries", file: "ne_10m_admin_0_countries.dbf" },
  { name: "injection", label: "Haunted file", file: "injection_fixture.dbf" },
  // A real archive in sample-data/graveyard/ (Open Government Licence v3.0, see ATTRIBUTION.md there).
  // Its row count, encoding and header facts come from GET /api/graveyard, never from here.
  { name: "graveyard:Scheduled_Monuments.dbf", label: "Historic England monuments", file: "graveyard/Scheduled_Monuments.dbf" },
] as const;

type Sample = (typeof SAMPLES)[number];

/** Label and subtitle for a sample chip; graveyard samples add facts read from the file. */
export function sampleChipText(s: Sample, archives: GraveyardArchive[]): { label: string; subtitle: string | null } {
  const a = archives.find((x) => x.demo_name === s.name && !x.error);
  if (!a || a.record_count === undefined || !a.encoding) return { label: s.label, subtitle: null };
  const label = `${s.label} \u00b7 ${a.record_count.toLocaleString("en-GB")} rows \u00b7 ${a.encoding}`;
  const parts = [a.fields !== undefined ? `${a.fields} fields` : null, a.era ? `header date ${formatHeaderDate(a.era)}` : null];
  const subtitle = parts.filter(Boolean).join(" \u00b7 ");
  return { label, subtitle: subtitle || null };
}

/** The Graveyard archives behind graveyard samples; empty until loaded or if unavailable. */
function useGraveyardSamples(): GraveyardArchive[] {
  const [archives, setArchives] = useState<GraveyardArchive[]>([]);
  useEffect(() => {
    if (!SAMPLES.some((s) => s.name.startsWith("graveyard:"))) return;
    let cancelled = false;
    getGraveyard()
      .then((g) => !cancelled && setArchives(g.archives))
      .catch(() => {}); // the chip still works; it just shows no file facts
    return () => {
      cancelled = true;
    };
  }, []);
  return archives;
}

/** "Create a project" (name, then open it) and "Open the demo project" when the seed made one (spec 10 R4.4). */
export function ProjectStart() {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [demo, setDemo] = useState<{ id: string; name: string } | null>(null);
  useEffect(() => {
    let cancelled = false;
    getDemoProject()
      .then((d) => !cancelled && setDemo(d))
      .catch(() => {}); // no demo project: the link is simply not shown
    return () => {
      cancelled = true;
    };
  }, []);
  const create = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const p = await createProject(name);
      rememberProject(p.id, p.name);
      navigate(projectHref(p.id));
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Could not reach the Lazarus DB API.");
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col items-center gap-2 text-xs" data-testid="project-start">
      {!open ? (
        <div className="flex flex-wrap items-center justify-center gap-2">
          <span className="text-zinc-400">Several files that belong together?</span>
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="rounded-full border border-white/10 bg-white/[0.03] px-2.5 py-1 text-zinc-300 hover:border-ghost/50 hover:text-bone"
          >
            Create a project
          </button>
          {demo && (
            <a href={projectHref(demo.id)} className="text-zinc-300 underline decoration-white/20 underline-offset-2 hover:text-emerald-300">
              Open the demo project
            </a>
          )}
        </div>
      ) : (
        // A group, not a form: it sits inside the Altar's upload form, and forms cannot nest.
        <div role="group" aria-label="New project" className="flex flex-wrap items-center justify-center gap-2">
          <input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              e.preventDefault(); // never submits the upload form around it
              void create();
            }}
            maxLength={80}
            placeholder="Project name"
            aria-label="Project name"
            className="w-56 rounded-md border border-edge bg-crypt px-2.5 py-1 text-sm text-bone placeholder:text-zinc-500"
          />
          <button
            type="button"
            onClick={() => void create()}
            disabled={!name.trim() || busy}
            className="rounded-md border border-emerald-400/30 bg-emerald-500/10 px-2.5 py-1 text-sm text-emerald-200 hover:bg-emerald-500/20 disabled:opacity-40"
          >
            {busy ? "Creating…" : "Create"}
          </button>
          <button type="button" onClick={() => setOpen(false)} className="px-1 text-zinc-400 hover:text-bone">
            Cancel
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="text-rose-300">
          {error}
        </p>
      )}
    </div>
  );
}

export function Altar({ onResurrected }: { onResurrected: (id: string) => void }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [encoding, setEncoding] = useState("");
  const [dragging, setDragging] = useState(false);
  const [flare, setFlare] = useState(0); // bumps on each drop; restarts the flare
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const graveyardArchives = useGraveyardSamples();

  useEffect(() => {
    if (!flare) return;
    const timer = window.setTimeout(() => setFlare(0), 800);
    return () => window.clearTimeout(timer);
  }, [flare]);

  const choose = (f: File | undefined | null) => {
    if (!f) return;
    if (!f.name.toLowerCase().endsWith(".dbf")) {
      setFile(null);
      setStatus({ kind: "error", message: `${f.name} is not a .dbf file.` });
      return;
    }
    if (f.size > MAX_BYTES) {
      setFile(null);
      setStatus({ kind: "error", message: "The file is larger than the 50 MB upload limit." });
      return;
    }
    setFile(f);
    setStatus({ kind: "idle" });
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    setFlare((n) => n + 1);
    choose(e.dataTransfer.files?.[0]);
  };

  const upload = async (force: boolean) => {
    if (!file || status.kind === "uploading") return;
    setStatus({ kind: "uploading", message: `Parsing, loading and verifying ${file.name}…` });
    try {
      const result = await resurrect(file, encoding || null, force);
      if (result.already_resurrected) {
        setStatus({
          kind: "already",
          id: result.resurrection_id,
          createdAt: result.created_at ?? null,
          verified: result.verification?.round_trip_verified === true,
        });
        return;
      }
      setStatus({ kind: "idle" });
      onResurrected(result.resurrection_id);
    } catch (err) {
      setStatus({ kind: "error", ...describe(err) });
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void upload(false);
  };

  const trySample = async (sample: Sample) => {
    if (status.kind === "uploading") return;
    setStatus({ kind: "uploading", message: `Raising ${sample.label} from sample-data…` });
    try {
      const result = await demoResurrect(sample.name);
      setStatus({ kind: "idle" });
      onResurrected(result.resurrection_id);
    } catch (err) {
      setStatus({ kind: "error", ...describe(err) });
    }
  };

  const uploading = status.kind === "uploading";
  const sigilState = flare ? "sigil-flare" : dragging ? "sigil-drag" : "";

  return (
    <>
    <div aria-hidden="true" data-testid="altar-canvas" className="altar-canvas pointer-events-none fixed inset-0 -z-10" />
    <section
      aria-labelledby="altar-heading"
      data-testid="altar-card"
      className="altar-card rounded-2xl border border-white/[0.08] px-6 py-6 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.05)]"
    >
      <div className="text-center">
        <h1
          id="altar-heading"
          className="font-sans text-4xl font-bold leading-none tracking-[0.06em] text-zinc-100 md:text-5xl"
        >
          LAZARUS <span className="altar-db bg-gradient-to-r from-emerald-300 to-emerald-400 bg-clip-text text-transparent">DB</span>
        </h1>
        <p className="mx-auto mt-3 max-w-prose text-base text-zinc-400">
          Raise dead <span className="font-mono text-bone">.dbf</span> archives into verified Postgres tables, with
          proof that no record was lost.
        </p>
      </div>

      <form onSubmit={submit} className="mt-6 flex flex-col items-center gap-4">
        <div
          data-testid="drop-zone"
          data-dragging={dragging ? "true" : "false"}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          className="relative flex h-[340px] w-[340px] max-w-full items-center justify-center rounded-full"
        >
          <div key={flare} className={`absolute inset-0 ${sigilState}`}>
            <Sigil className="h-full w-full" />
          </div>
          <div className="relative flex w-[200px] flex-col items-center gap-2 text-center">
            <p className="max-w-full truncate text-bone" title={file?.name}>
              {file ? <span className="font-mono">{file.name}</span> : "Drop a .dbf file here"}
            </p>
            <p className="text-sm text-dust">or</p>
            <button
              type="button"
              onClick={() => inputRef.current?.click()}
              className="rounded-md border border-emerald-400/30 bg-emerald-500/10 px-4 py-2 text-sm text-emerald-200 backdrop-blur-sm hover:bg-emerald-500/20"
            >
              Choose a file
            </button>
          </div>
          <input
            ref={inputRef}
            type="file"
            accept=".dbf"
            aria-label="DBF file"
            className="hidden"
            onChange={(e) => choose(e.target.files?.[0])}
          />
        </div>

        <div className="flex flex-wrap items-center justify-center gap-2 text-xs" data-testid="sample-chips">
          <span className="text-zinc-400">Try a sample:</span>
          {SAMPLES.map((s) => {
            const { label, subtitle } = sampleChipText(s, graveyardArchives);
            return (
              <button
                key={s.name}
                type="button"
                onClick={() => void trySample(s)}
                disabled={uploading}
                title={`sample-data/${s.file}`}
                className={`${subtitle ? "rounded-xl" : "rounded-full"} border border-white/10 bg-white/[0.03] px-2.5 py-1 text-zinc-300 hover:border-ghost/50 hover:text-bone disabled:cursor-not-allowed disabled:opacity-40`}
              >
                <span className="tabular-nums">{label}</span>
                {subtitle && <span className="block text-[11px] text-zinc-400">{subtitle}</span>}
              </button>
            );
          })}
        </div>

        <ProjectStart />

        <div className="flex flex-wrap items-end justify-center gap-4">
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-ash">Encoding override</span>
            <select
              value={encoding}
              onChange={(e) => setEncoding(e.target.value)}
              className="rounded-md border border-edge bg-crypt px-3 py-2 font-mono text-bone"
            >
              <option value="">Auto-detect</option>
              {ENCODING_OPTIONS.map((enc) => (
                <option key={enc} value={enc}>
                  {enc}
                </option>
              ))}
            </select>
          </label>
          <button
            type="submit"
            disabled={!file || uploading}
            className="rounded-md bg-ghost px-5 py-2 text-sm font-medium text-crypt disabled:cursor-not-allowed disabled:opacity-40"
          >
            {uploading ? "Resurrecting…" : "Resurrect"}
          </button>
        </div>

        <p aria-live="polite" className="min-h-[1.25rem] text-sm text-ash">
          {status.kind === "uploading" ? status.message : ""}
        </p>

        {status.kind === "already" && (
          <div
            role="status"
            data-testid="already-resurrected"
            className="w-full max-w-xl rounded-md border border-ghost/50 bg-crypt p-4 text-sm"
          >
            <p className="text-bone">
              Already resurrected
              {status.createdAt ? ` on ${new Date(status.createdAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}` : ""}
              {status.verified ? " · certificate ✓" : ""}
            </p>
            <p className="mt-1 text-ash">These exact bytes (same SHA-256) were already loaded and verified, so nothing new was created.</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => onResurrected(status.id)}
                className="rounded-md bg-ghost px-4 py-1.5 text-sm font-medium text-crypt"
              >
                Open X-Ray
              </button>
              <button
                type="button"
                onClick={() => void upload(true)}
                className="rounded-md border border-edge px-4 py-1.5 text-sm text-bone hover:border-ghost/60"
              >
                Resurrect again
              </button>
            </div>
          </div>
        )}

        {status.kind === "error" && status.reasons && status.reasons.length > 0 && (
          <RefusalCard reasons={status.reasons} filename={file?.name} />
        )}
        {status.kind === "error" && !(status.reasons && status.reasons.length > 0) && (
          <div role="alert" className="w-full max-w-xl rounded-md border border-blood/50 bg-crypt p-4 text-sm">
            <p className="font-medium text-blood">Resurrection failed</p>
            <p className="mt-1 break-words font-mono text-bone">{status.message}</p>
            {status.hint && <p className="mt-2 text-ash">{status.hint}</p>}
          </div>
        )}
      </form>
    </section>
    </>
  );
}
