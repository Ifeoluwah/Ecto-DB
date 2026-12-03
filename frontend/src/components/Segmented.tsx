import { useRef, type KeyboardEvent } from "react";

export type SegmentOption<T extends string> = { value: T; label: string; count?: number };

/**
 * The shared segmented switch (design.md: "segmented switch"). A radio group:
 * one option selected, arrow keys move between options.
 */
export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  testId,
}: {
  label: string;
  options: SegmentOption<T>[];
  value: T;
  onChange: (value: T) => void;
  testId?: string;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const onKey = (e: KeyboardEvent, i: number) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = (i + step + options.length) % options.length;
    onChange(options[next].value);
    refs.current[next]?.focus();
  };
  return (
    <div
      role="radiogroup"
      aria-label={label}
      data-testid={testId}
      className="inline-flex rounded-md border border-white/[0.06] bg-well p-0.5"
    >
      {options.map((o, i) => {
        const selected = o.value === value;
        return (
          <button
            key={o.value}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(o.value)}
            onKeyDown={(e) => onKey(e, i)}
            className={`h-6 rounded px-2.5 text-xs ${
              selected ? "bg-white/[0.08] text-bone shadow-[inset_0_1px_0_0_rgba(255,255,255,0.05)]" : "text-zinc-400 hover:text-bone"
            }`}
          >
            {o.label}
            {o.count !== undefined && <span className="ml-1 font-mono tabular-nums text-zinc-400">{o.count.toLocaleString("en-US")}</span>}
          </button>
        );
      })}
    </div>
  );
}
