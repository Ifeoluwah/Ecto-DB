// Decorative SVG for the Altar's drop zone: concentric rings, tick marks and
// rune-like glyphs in ghost green. Purely visual (aria-hidden).

const GHOST = "#7CF2B0";

function polar(r: number, deg: number): [number, number] {
  const a = ((deg - 90) * Math.PI) / 180;
  return [100 + r * Math.cos(a), 100 + r * Math.sin(a)];
}

const TICKS = Array.from({ length: 72 }, (_, i) => {
  const long = i % 6 === 0;
  const [x1, y1] = polar(long ? 82 : 86, i * 5);
  const [x2, y2] = polar(92, i * 5);
  return { x1, y1, x2, y2, long };
});

// Short stroke sets, drawn in a 10x14 cell, that read as runes without being any real script.
const RUNES = [
  "M5 0 V14 M5 4 L10 0 M5 8 L10 4",
  "M2 0 V14 M2 0 L8 5 L2 10",
  "M5 0 V14 M0 4 L10 10",
  "M1 0 V14 M9 0 V14 M1 7 L9 3",
  "M5 0 V14 M5 5 L0 0 M5 5 L10 0",
  "M2 14 V0 L8 7 L2 14",
  "M0 0 L10 14 M10 0 L0 14",
  "M5 0 V14 M1 3 L9 3 M1 11 L9 11",
];

const INNER_TICKS = Array.from({ length: 24 }, (_, i) => {
  const [x1, y1] = polar(44, i * 15);
  const [x2, y2] = polar(i % 2 === 0 ? 52 : 48, i * 15);
  return { x1, y1, x2, y2 };
});

export function Sigil({ className = "" }: { className?: string }) {
  return (
    <svg viewBox="0 0 200 200" aria-hidden="true" className={className} fill="none" stroke={GHOST}>
      <g className="sigil-ring sigil-outer">
        <circle cx="100" cy="100" r="96" strokeOpacity="0.55" strokeWidth="0.8" />
        <circle cx="100" cy="100" r="92" strokeOpacity="0.3" strokeWidth="0.5" />
        {TICKS.map((t, i) => (
          <line
            key={i}
            x1={t.x1}
            y1={t.y1}
            x2={t.x2}
            y2={t.y2}
            strokeOpacity={t.long ? 0.8 : 0.35}
            strokeWidth={t.long ? 1 : 0.6}
          />
        ))}
        <circle cx="100" cy="100" r="78" strokeOpacity="0.4" strokeWidth="0.6" strokeDasharray="1 3" />
        {RUNES.map((d, i) => {
          const deg = i * 45 + 22.5;
          const [x, y] = polar(70, deg);
          return (
            <path
              key={i}
              d={d}
              strokeOpacity="0.75"
              strokeWidth="1"
              strokeLinecap="round"
              transform={`translate(${x} ${y}) rotate(${deg}) scale(0.55) translate(-5 -7)`}
            />
          );
        })}
      </g>
      <g className="sigil-ring sigil-inner">
        <circle cx="100" cy="100" r="58" strokeOpacity="0.5" strokeWidth="0.7" />
        {INNER_TICKS.map((t, i) => (
          <line key={i} x1={t.x1} y1={t.y1} x2={t.x2} y2={t.y2} strokeOpacity="0.45" strokeWidth="0.6" />
        ))}
        <polygon
          points={[0, 120, 240].map((deg) => polar(44, deg).join(",")).join(" ")}
          strokeOpacity="0.25"
          strokeWidth="0.6"
        />
        <polygon
          points={[60, 180, 300].map((deg) => polar(44, deg).join(",")).join(" ")}
          strokeOpacity="0.25"
          strokeWidth="0.6"
        />
      </g>
    </svg>
  );
}
