/** "Lazarus refused this file": one line per field Lazarus cannot load without losing data. */
export function RefusalCard({ reasons, filename }: { reasons: string[]; filename?: string }) {
  return (
    <div role="alert" data-testid="refusal-card" className="w-full max-w-2xl rounded-md border border-blood/60 bg-crypt p-4 text-sm">
      <p className="font-medium text-blood">Lazarus refused this file{filename ? `: ${filename}` : ""}</p>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-bone">
        {reasons.map((r) => (
          <li key={r} data-testid="refusal-reason">
            {r}
          </li>
        ))}
      </ul>
      <p className="mt-2 text-xs text-ash">
        Nothing was loaded. Lazarus refuses a file rather than load part of it or decode binary fields as text.
      </p>
    </div>
  );
}
