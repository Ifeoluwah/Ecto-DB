import { useEffect, useRef, useState, type DragEvent, type FormEvent } from "react";
import {
  ApiError,
  createProject,
  demoResurrect,
  getDemoProject,
  getDemoSamples,
  getIngestFeatures,
  importZip,
  resurrect,
  resurrectUrl,
  type DemoSample,
  type IngestFeatures,
  type ZipImportResult,
} from "../api";
import { declaredText, peekFile, UNREADABLE, type Peek } from "../lib/peek";
import { setCurrent, setCurrentProject } from "../lib/current";
import { rememberProject } from "../lib/projects";
import { formatHeaderDate } from "../lib/time";
import { navigate, projectHref } from "../router";
import { RefusalCard } from "./RefusalCard";
import { Sigil } from "./Sigil";

export const ENCODING_OPTIONS = ["cp437", "cp850", "cp1252", "cp852", "cp866", "cp1250", "utf-8"];
const MAX_BYTES = 50 * 1024 * 1024;
/** backend/app/ingest/limits.py CPG_MAX_BYTES: a .cpg holds one code page name. */
export const CPG_MAX_BYTES = 64;
/** backend/app/ingest/limits.py DBT_MAX_BYTES. */
export const DBT_MAX_BYTES = 50 * 1024 * 1024;

const lower = (f: File) => f.name.toLowerCase();
/** The case-folded stem of a file name ("PARISH.CPG" -> "parish"). */
export const stemOf = (name: string) => {
  const base = name.split(/[\\/]/).pop() ?? name;
  const dot = base.lastIndexOf(".");
  return (dot > 0 ? base.slice(0, dot) : base).toLowerCase();
};

/** Which spec 11 inputs the server accepts; null until known (nothing optional is offered meanwhile). */
export function useIngestFeatures(): IngestFeatures | null {
  const [features, setFeatures] = useState<IngestFeatures | null>(null);
  useEffect(() => {
    let cancelled = false;
    getIngestFeatures()
      .then((f) => !cancelled && setFeatures(f))
      .catch(() => {}); // unknown: offer only the plain .dbf upload
    return () => {
      cancelled = true;
    };
  }, []);
  return features;
}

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
  // Every chip's row count and encoding come from GET /api/demo/samples (read from the file), never from here.
  { name: "graveyard:Scheduled_Monuments.dbf", label: "Historic England monuments", file: "graveyard/Scheduled_Monuments.dbf" },
] as const;

/**
 * The Altar's own chips (landing de-clutter): three, short labels, one row. The
 * Census sample stays reachable from the Ghost Diff and the Séance.
 */
export const ALTAR_SAMPLES = [
  { name: "graveyard:Scheduled_Monuments.dbf", label: "Historic England", file: "graveyard/Scheduled_Monuments.dbf" },
  { name: "countries", label: "Natural Earth", file: "ne_10m_admin_0_countries.dbf" },
  { name: "injection", label: "Haunted file", file: "injection_fixture.dbf" },
] as const;

type Sample = (typeof SAMPLES)[number] | (typeof ALTAR_SAMPLES)[number];

/** A sample chip: its short name, and "N rows" read from the file's header (nothing when unknown). */
export function sampleChipText(s: Sample, samples: DemoSample[]): { label: string; facts: string | null } {
  const f = samples.find((x) => x.name === s.name && !x.error);
  if (!f || f.record_count === undefined) return { label: s.label, facts: null };
  return { label: s.label, facts: `${f.record_count.toLocaleString("en-GB")} ${f.record_count === 1 ? "row" : "rows"}` };
}

/** Facts for every sample chip, from the files; empty until loaded or if unavailable. */
function useSampleFacts(): DemoSample[] {
  const [samples, setSamples] = useState<DemoSample[]>([]);
  useEffect(() => {
    let cancelled = false;
    getDemoSamples()
      .then((r) => !cancelled && setSamples(r.samples))
      .catch(() => {}); // the chips still work; they just show no file facts
    return () => {
      cancelled = true;
    };
  }, []);
  return samples;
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
    <div className="flex flex-col items-center gap-1 text-xs" data-testid="project-start">
      {!open ? (
        <p className="text-center text-zinc-400" data-testid="project-link">
          Several related files?{" "}
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="text-zinc-300 underline decoration-white/20 underline-offset-2 hover:text-emerald-300"
          >
            Create a project
          </button>
          {demo && (
            <>
              <span aria-hidden="true">{" · "}</span>
              <a href={projectHref(demo.id)} className="text-zinc-300 underline decoration-white/20 underline-offset-2 hover:text-emerald-300">
                Open the demo project →
              </a>
            </>
          )}
        </p>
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

/** The instant header peek in the drop circle (spec 11 Task A): read from the file's header in the browser. */
function HeaderPeek({ peek }: { peek: Peek | "reading" }) {
  if (peek === "reading") return <p className="text-[11px] text-zinc-400">Reading the header…</p>;
  if (!peek.ok)
    return (
      <div data-testid="header-peek" data-ok="false" className="text-xs">
        <p className="font-medium text-rose-300">{UNREADABLE}</p>
        <p className="mt-0.5 text-[11px] text-zinc-400">{peek.reason}</p>
      </div>
    );
  return (
    <dl data-testid="header-peek" data-ok="true" title="Header-Extracted: read in your browser from the file's first bytes" className="space-y-0.5 text-[11px] leading-4 text-zinc-400">
      <div>
        <dt className="sr-only">Rows and columns</dt>
        <dd className="font-mono tabular-nums text-zinc-100" data-testid="peek-shape">
          {peek.rows.toLocaleString("en-GB")} {peek.rows === 1 ? "row" : "rows"} · {peek.columns} {peek.columns === 1 ? "column" : "columns"}
        </dd>
      </div>
      <div>
        <dt className="sr-only">Dialect and last updated</dt>
        <dd data-testid="peek-dialect">
          {peek.dialect} · {peek.lastUpdated ? formatHeaderDate(peek.lastUpdated) : "no valid date"}
        </dd>
      </div>
      <div>
        <dt className="sr-only">Encoding</dt>
        <dd className="font-mono" data-testid="peek-encoding">
          {declaredText(peek)}
        </dd>
      </div>
    </dl>
  );
}

/**
 * After a zip import (uploaded or from a link): the new project becomes current, and so does
 * its first resurrected and verified file, so Ghost Diff and the Séance follow it. With no
 * verified file, only the project is set and those pages show the project's file picker.
 */
export function followImport(result: ZipImportResult): void {
  setCurrentProject(result.project_id);
  const first = result.results.find((r) => r.status === "resurrected" && r.verification.round_trip_verified);
  setCurrent(first && first.status === "resurrected" ? first.resurrection_id : null);
}

/** The zip import's outcome: "n of m verified", every per-file failure and every ignored entry, then the project. */
function ZipImported({ result }: { result: ZipImportResult }) {
  const failed = result.results.filter((r) => r.status === "refused" || (r.status === "resurrected" && !r.verification.round_trip_verified));
  const all = result.files > 0 && result.verified === result.files;
  return (
    <div role="status" data-testid="zip-result" className="w-full max-w-xl rounded-md border border-white/[0.08] bg-[#111114] p-4 text-sm shadow-[inset_0_1px_0_0_rgba(255,255,255,0.05)]">
      <p className="text-zinc-100">
        <span className="font-medium">{result.name}</span>
        {" · "}
        <span data-testid="zip-summary" className={`font-mono tabular-nums ${all ? "text-emerald-300" : "text-amber-300"}`}>
          {result.summary}
        </span>
      </p>
      {failed.length > 0 && (
        <ul className="mt-2 space-y-1" data-testid="zip-failures">
          {failed.map((r) => (
            <li key={r.filename} className="text-xs text-rose-300">
              <span className="font-mono">{r.filename}</span>
              {": "}
              {r.status === "refused" ? (r.reasons && r.reasons.length > 0 ? r.reasons.join("; ") : r.detail) : "not verified"}
            </li>
          ))}
        </ul>
      )}
      {result.ignored.length > 0 && (
        <details className="mt-2 text-xs text-zinc-400" data-testid="zip-ignored">
          <summary className="cursor-pointer">
            {result.ignored.length} {result.ignored.length === 1 ? "entry" : "entries"} ignored
          </summary>
          <ul className="mt-1 space-y-0.5">
            {result.ignored.map((i) => (
              <li key={i.name}>
                <span className="font-mono text-zinc-300">{i.name}</span> · {i.reason}
              </li>
            ))}
          </ul>
        </details>
      )}
      <a href={projectHref(result.project_id)} className="mt-3 inline-block rounded-md bg-ghost px-4 py-1.5 text-sm font-medium text-crypt">
        Open project →
      </a>
    </div>
  );
}

/** What a resurrection does, in exactly three claims (the bottom of the hero card). */
export const PROOF_STRIP = [
  { n: "01", title: "Byte-level X-Ray", text: "Header, encoding and raw bytes, field by field" },
  { n: "02", title: "Verified load", text: "Deleted records kept and flagged; every value typed exactly" },
  { n: "03", title: "Hash-based proof", text: "Checksum, round trip and an append-only audit chain" },
] as const;

function ProofStrip() {
  return (
    <ul
      data-testid="proof-strip"
      className="-mx-6 -mb-6 mt-5 grid grid-cols-3 divide-x divide-white/[0.06] rounded-b-2xl border-t border-white/[0.06] bg-white/[0.015]"
    >
      {PROOF_STRIP.map((c) => (
        <li key={c.n} data-testid="proof-claim" className="px-5 py-3">
          <p className="text-[11px] uppercase tracking-wider text-zinc-400">
            <span className="font-mono text-emerald-300/80">{c.n}</span> · {c.title}
          </p>
          <p className="mt-0.5 text-xs text-zinc-300">{c.text}</p>
        </li>
      ))}
    </ul>
  );
}

export function Altar({ onResurrected }: { onResurrected: (id: string) => void }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [cpg, setCpg] = useState<File | null>(null);
  const [dbt, setDbt] = useState<File | null>(null);
  const [zip, setZip] = useState<File | null>(null);
  const [imported, setImported] = useState<ZipImportResult | null>(null);
  const features = useIngestFeatures();
  const [encoding, setEncoding] = useState("");
  const [dragging, setDragging] = useState(false);
  const [flare, setFlare] = useState(0); // bumps on each drop; restarts the flare
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [peek, setPeek] = useState<Peek | "reading" | null>(null);
  const peekFor = useRef<File | null>(null); // only the latest file's peek is shown
  const sampleFacts = useSampleFacts();

  useEffect(() => {
    if (!flare) return;
    const timer = window.setTimeout(() => setFlare(0), 800);
    return () => window.clearTimeout(timer);
  }, [flare]);

  const refuse = (message: string) => {
    setFile(null);
    setCpg(null);
    setDbt(null);
    setZip(null);
    setImported(null);
    setPeek(null);
    setStatus({ kind: "error", message });
  };

  /**
   * One .dbf, optionally with its .cpg code page and its dBASE III .dbt memo file (same name;
   * spec 11 Tasks B and D), each only when the server accepts it. Anything else is refused, never guessed.
   */
  const choose = (list: FileList | File[] | undefined | null) => {
    const files = Array.from(list ?? []);
    if (files.length === 0) return;
    const ext = (x: File, e: string) => lower(x).endsWith(e);
    // A .zip becomes a project (spec 11 Task E), on its own and only when the server accepts zips.
    const zips = files.filter((x) => ext(x, ".zip"));
    if (zips.length > 0) {
      if (!features?.zip) return refuse("Zip archives are not accepted on this server.");
      if (files.length > 1) return refuse("Drop the .zip on its own; it may hold up to 20 .dbf files with their sidecars.");
      if (zips[0].size > MAX_BYTES) return refuse("The zip is larger than the 50 MB upload limit.");
      setFile(null);
      setCpg(null);
      setDbt(null);
      setPeek(null);
      setImported(null);
      setZip(zips[0]);
      setStatus({ kind: "idle" });
      return;
    }
    setZip(null);
    setImported(null);
    const dbfs = files.filter((x) => ext(x, ".dbf"));
    const cpgs = files.filter((x) => ext(x, ".cpg"));
    const dbts = files.filter((x) => ext(x, ".dbt"));
    const fpt = files.find((x) => ext(x, ".fpt"));
    const others = files.filter((x) => ![".dbf", ".cpg", ".dbt", ".fpt"].some((e) => ext(x, e)));
    if (fpt) return refuse(`${fpt.name}: FoxPro .fpt memo files are not supported; Lazarus reads only dBASE III .dbt memo files.`);
    if (cpgs.length > 0 && !features?.cpg) return refuse(".cpg sidecars are not accepted on this server.");
    if (dbts.length > 0 && !features?.memo_dbt) return refuse(".dbt memo files are not accepted on this server.");
    if (dbfs.length === 0) return refuse(cpgs.length + dbts.length > 0 ? "Choose the .dbf together with its sidecar files." : `${files[0].name} is not a .dbf file.`);
    if (others.length > 0) return refuse(`${others[0].name} is not a .dbf or one of its sidecar files.`);
    if (dbfs.length > 1) return refuse("Choose one .dbf at a time, or create a project for several files.");
    if (cpgs.length > 1) return refuse("Choose at most one .cpg with the .dbf.");
    if (dbts.length > 1) return refuse("Choose at most one .dbt with the .dbf.");
    const f = dbfs[0];
    const c = cpgs[0] ?? null;
    const m = dbts[0] ?? null;
    for (const side of [c, m]) {
      if (side && stemOf(side.name) !== stemOf(f.name)) return refuse(`${side.name} does not belong to ${f.name}: a sidecar must have the same name as its .dbf.`);
    }
    if (c && c.size > CPG_MAX_BYTES) return refuse(`${c.name} is ${c.size.toLocaleString("en-GB")} bytes; a .cpg holds one code page name and is at most ${CPG_MAX_BYTES} bytes.`);
    if (m && m.size > DBT_MAX_BYTES) return refuse(`${m.name} is larger than the 50 MB .dbt limit.`);
    if (f.size > MAX_BYTES) return refuse("The file is larger than the 50 MB upload limit.");
    setFile(f);
    setCpg(c);
    setDbt(m);
    setStatus({ kind: "idle" });
    peekFor.current = f;
    setPeek("reading");
    void peekFile(f).then((p) => {
      if (peekFor.current === f) setPeek(p);
    });
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    setFlare((n) => n + 1);
    choose(e.dataTransfer.files);
  };

  const unreadable = peek !== null && peek !== "reading" && !peek.ok;
  const upload = async (force: boolean) => {
    if (!file || status.kind === "uploading" || unreadable) return;
    setStatus({ kind: "uploading", message: `Parsing, loading and verifying ${file.name}…` });
    try {
      const result = await resurrect(file, encoding || null, force, cpg, dbt);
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

  const [link, setLink] = useState("");
  const fetchLink = async (e?: { preventDefault(): void }) => {
    e?.preventDefault();
    const url = link.trim();
    if (!url || status.kind === "uploading") return;
    setFile(null);
    setCpg(null);
    setDbt(null);
    setZip(null);
    setPeek(null);
    setImported(null);
    setStatus({ kind: "uploading", message: "Fetching the link, then parsing, loading and verifying…" });
    try {
      const result = await resurrectUrl(url);
      setStatus({ kind: "idle" });
      if (result.kind === "file") {
        onResurrected(result.resurrection_id);
      } else {
        rememberProject(result.project_id, result.name);
        followImport(result);
        setImported(result);
      }
    } catch (err) {
      setStatus({ kind: "error", ...describe(err) });
    }
  };

  const importAsProject = async () => {
    if (!zip || status.kind === "uploading") return;
    setStatus({ kind: "uploading", message: `Opening ${zip.name}, then resurrecting and verifying each .dbf…` });
    try {
      const result = await importZip(zip);
      rememberProject(result.project_id, result.name);
      followImport(result);
      setImported(result);
      setStatus({ kind: "idle" });
    } catch (err) {
      setStatus({ kind: "error", ...describe(err) });
    }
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

      <form onSubmit={submit} className="mt-4 flex flex-col items-center gap-3">
        <div
          data-testid="drop-zone"
          data-dragging={dragging ? "true" : "false"}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          className="relative flex h-[300px] w-[300px] max-w-full items-center justify-center rounded-full"
        >
          {/* A slow emerald sweep inside the circle; faster while a file is held over it. No sweep with reduced motion. */}
          <div
            aria-hidden="true"
            data-testid="altar-sweep"
            data-speed={dragging ? "fast" : "slow"}
            className={`altar-sweep pointer-events-none absolute inset-[13%] rounded-full ${dragging ? "altar-sweep-fast" : ""}`}
          />
          <div key={flare} className={`absolute inset-0 ${sigilState}`}>
            <Sigil className="h-full w-full" />
          </div>
          <div className="relative flex w-[200px] flex-col items-center gap-2 text-center">
            <p className={`max-w-full truncate ${dragging ? "text-emerald-200" : "text-bone"}`} title={file?.name}>
              {dragging ? (
                "Release to resurrect"
              ) : file ? (
                <span className="font-mono" data-testid="peek-name">{file.name}</span>
              ) : zip ? (
                <span className="font-mono" data-testid="zip-name">{zip.name}</span>
              ) : (
                "Drop a .dbf file here"
              )}
            </p>
            {zip && !dragging && <p className="text-[11px] text-zinc-400">Zip archive · each .dbf inside becomes a file in a new project</p>}
            {file && !dragging && peek && <HeaderPeek peek={peek} />}
            {file && !dragging && cpg && (
              <p data-testid="peek-cpg" className="max-w-full truncate font-mono text-[11px] text-zinc-300" title={`${cpg.name}: its code page outranks the header byte`}>
                + {cpg.name} · .cpg sidecar
              </p>
            )}
            {file && !dragging && dbt && (
              <p data-testid="peek-dbt" className="max-w-full truncate font-mono text-[11px] text-zinc-300" title={`${dbt.name}: the memo text for ${file.name}`}>
                + {dbt.name} · .dbt memo
              </p>
            )}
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
            accept={[".dbf", ...(features?.cpg ? [".cpg"] : []), ...(features?.memo_dbt ? [".dbt"] : []), ...(features?.zip ? [".zip"] : [])].join(",")}
            multiple={features?.cpg === true || features?.memo_dbt === true}
            aria-label="DBF file"
            className="hidden"
            onChange={(e) => choose(e.target.files)}
          />
        </div>

        <div className="flex flex-wrap items-center justify-center gap-2 text-xs lg:flex-nowrap" data-testid="sample-chips">
          <span className="shrink-0 text-zinc-400">Try a sample:</span>
          {ALTAR_SAMPLES.map((s) => {
            const { label, facts } = sampleChipText(s, sampleFacts);
            return (
              <button
                key={s.name}
                type="button"
                onClick={() => void trySample(s)}
                disabled={uploading}
                title={`sample-data/${s.file}`}
                className="shrink-0 whitespace-nowrap rounded-full border border-white/10 bg-white/[0.03] px-2.5 py-1 text-zinc-300 hover:border-ghost/50 hover:text-bone disabled:cursor-not-allowed disabled:opacity-40"
              >
                {label}
                {facts && (
                  <span data-testid="chip-facts" className="font-mono tabular-nums text-zinc-400">
                    {" \u00b7 "}
                    {facts}
                  </span>
                )}
              </button>
            );
          })}
        </div>


        {features?.url && (
          // A group, not a form: it sits inside the Altar's upload form, and forms cannot nest.
          <div role="group" aria-label="Paste a link" className="flex w-full max-w-md items-center gap-2 text-xs" data-testid="paste-link">
            <label htmlFor="altar-link" className="shrink-0 text-zinc-400">
              or paste a link
            </label>
            <input
              id="altar-link"
              type="url"
              inputMode="url"
              value={link}
              maxLength={2048}
              spellCheck={false}
              autoComplete="off"
              placeholder="https://www2.census.gov/…/file.dbf"
              onChange={(e) => setLink(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Enter") return;
                e.preventDefault(); // never submits the upload form around it
                void fetchLink(e);
              }}
              title="https links to .dbf or .zip files on this server's allowlist of hosts"
              className="h-7 min-w-0 flex-1 rounded-md border border-edge bg-crypt px-2 font-mono text-xs text-bone placeholder:text-zinc-500"
            />
            <button
              type="button"
              onClick={(e) => void fetchLink(e)}
              disabled={!link.trim() || uploading}
              className="h-7 shrink-0 rounded-md border border-emerald-400/30 bg-emerald-500/10 px-3 text-emerald-200 hover:bg-emerald-500/20 disabled:opacity-40"
            >
              Fetch
            </button>
          </div>
        )}

        <ProjectStart />

        {/* Progressive disclosure: the encoding override and Resurrect appear once there is a file. */}
        {file && (
        <div className="fade-in flex flex-wrap items-center justify-center gap-x-4 gap-y-2" data-testid="upload-controls">
          <label className="flex items-center gap-2 text-sm">
            <span className="text-ash">Encoding override</span>
            <select
              value={encoding}
              onChange={(e) => setEncoding(e.target.value)}
              className="rounded-md border border-edge bg-crypt px-3 py-1.5 font-mono text-bone"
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
            disabled={!file || uploading || unreadable}
            title={unreadable ? UNREADABLE : undefined}
            className="rounded-md bg-ghost px-5 py-1.5 text-sm font-medium text-crypt disabled:cursor-not-allowed disabled:opacity-40"
          >
            {uploading ? "Resurrecting…" : "Resurrect"}
          </button>
        </div>
        )}

        {zip && !imported && (
          <button
            type="button"
            data-testid="import-zip"
            onClick={() => void importAsProject()}
            disabled={uploading}
            className="fade-in rounded-md bg-ghost px-5 py-1.5 text-sm font-medium text-crypt disabled:cursor-not-allowed disabled:opacity-40"
          >
            {uploading ? "Resurrecting…" : "Resurrect as project"}
          </button>
        )}
        {imported && <ZipImported result={imported} />}

        <p aria-live="polite" className="text-sm text-ash">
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
      <ProofStrip />
    </section>
    </>
  );
}
