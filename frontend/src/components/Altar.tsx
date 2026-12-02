import { useRef, useState, type DragEvent, type FormEvent } from "react";
import { ApiError, resurrect } from "../api";

export const ENCODING_OPTIONS = ["cp437", "cp850", "cp1252", "cp852", "cp866", "cp1250", "utf-8"];
const MAX_BYTES = 50 * 1024 * 1024;

type Status = { kind: "idle" } | { kind: "uploading" } | { kind: "error"; message: string; hint?: string };

function describe(err: unknown): { message: string; hint?: string } {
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
    return { message: `The server could not resurrect this file (HTTP ${err.status}). ${err.detail}` };
  }
  return { message: "Could not reach the Lazarus DB API. Check that the backend is running." };
}

export function Altar({ onResurrected }: { onResurrected: (id: string) => void }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [encoding, setEncoding] = useState("");
  const [dragging, setDragging] = useState(false);
  const [status, setStatus] = useState<Status>({ kind: "idle" });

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
    choose(e.dataTransfer.files?.[0]);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!file || status.kind === "uploading") return;
    setStatus({ kind: "uploading" });
    try {
      const result = await resurrect(file, encoding || null);
      setStatus({ kind: "idle" });
      onResurrected(result.resurrection_id);
    } catch (err) {
      setStatus({ kind: "error", ...describe(err) });
    }
  };

  const uploading = status.kind === "uploading";

  return (
    <section aria-labelledby="altar-heading" className="panel p-6">
      <h1 id="altar-heading" className="text-2xl font-bold text-bone">
        The Altar
      </h1>
      <p className="mt-2 max-w-prose text-ash">
        Lay a dBASE or FoxPro <span className="font-mono">.dbf</span> file here. It is parsed, loaded into
        Postgres and verified, then opened in the Hex X-Ray.
      </p>

      <form onSubmit={submit} className="mt-6 space-y-5">
        <div
          data-testid="drop-zone"
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          className={`flex flex-col items-center justify-center gap-3 rounded-panel border border-dashed px-6 py-10 text-center ${
            dragging ? "border-ghost shadow-glow" : "border-edge"
          }`}
        >
          <p className="text-bone">{file ? <span className="font-mono">{file.name}</span> : "Drop a .dbf file here"}</p>
          <p className="text-sm text-dust">or</p>
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            className="rounded-md border border-edge px-4 py-2 text-sm text-bone hover:border-ghost/60"
          >
            Choose a file
          </button>
          <input
            ref={inputRef}
            type="file"
            accept=".dbf"
            aria-label="DBF file"
            className="hidden"
            onChange={(e) => choose(e.target.files?.[0])}
          />
        </div>

        <div className="flex flex-wrap items-end gap-4">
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

        <p aria-live="polite" className="text-sm text-ash">
          {uploading && file ? `Parsing, loading and verifying ${file.name}…` : ""}
        </p>

        {status.kind === "error" && (
          <div role="alert" className="rounded-md border border-blood/50 bg-crypt p-4 text-sm">
            <p className="font-medium text-blood">Resurrection failed</p>
            <p className="mt-1 break-words font-mono text-bone">{status.message}</p>
            {status.hint && <p className="mt-2 text-ash">{status.hint}</p>}
          </div>
        )}
      </form>
    </section>
  );
}
