export function Placeholder({ title, spec, summary }: { title: string; spec: string; summary: string }) {
  return (
    <section className="panel p-8" aria-labelledby="placeholder-heading">
      <h1 id="placeholder-heading" className="text-2xl font-medium tracking-tight text-bone">
        {title}
      </h1>
      <p className="mt-3 max-w-prose text-ash">{summary}</p>
      <p className="mt-4 text-sm text-dust">Arrives in {spec}.</p>
    </section>
  );
}
