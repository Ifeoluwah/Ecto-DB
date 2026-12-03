import type { ChartPlan, Mark } from "../../lib/chart";
import { compact } from "../../lib/chart";

const GHOST = "#7CF2B0";
const AXIS = "#27272A"; // zinc-800
const TEXT = "#A1A1AA"; // zinc-400: 4.5:1+ on the panel
// Emerald shades for donut slices, darkest last
const SHADES = ["#7CF2B0", "#5FD69A", "#47B884", "#33996E", "#227A58", "#165E44"];

const exact = (raw: string, label?: string) => (label ? `${label}: ${raw}` : raw);

function Axis({ children }: { children: string }) {
  return (
    <text fill={TEXT} fontSize="11" fontFamily="ui-monospace, monospace">
      {children}
    </text>
  );
}

function StatCard({ y, mark }: { y: string; mark: Mark }) {
  return (
    <div className="py-2" data-testid="chart-stat">
      <p className="text-[11px] uppercase tracking-wider text-zinc-400">{y}</p>
      <p
        className="chart-fade font-mono text-5xl tabular-nums text-ghost"
        title={exact(mark.raw)}
        data-testid="chart-mark"
        data-value={mark.raw}
        data-row={mark.row}
      >
        {compact(mark.value)}
      </p>
      <p className="font-mono text-xs tabular-nums text-ash">{mark.raw}</p>
    </div>
  );
}

function Bars({ x, y, marks, more }: { x: string; y: string; marks: Mark[]; more: number }) {
  const W = 640;
  const ROW = 22;
  const LABEL = 150;
  const VALUE = 56;
  const H = marks.length * ROW + 34;
  const max = Math.max(...marks.map((m) => m.value), 0);
  const min = Math.min(...marks.map((m) => m.value), 0);
  const span = max - min || 1;
  const plot = W - LABEL - VALUE;
  const at = (v: number) => LABEL + ((v - min) / span) * plot;
  return (
    <figure data-testid="chart-bar">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full max-w-3xl" role="img" aria-label={`Bar chart of ${y} by ${x}`}>
        <g transform="translate(0, 10)">
          <Axis>{x}</Axis>
        </g>
        {marks.map((m, i) => {
          const top = 16 + i * ROW;
          const x0 = at(Math.min(0, m.value));
          const w = Math.max(1, Math.abs(at(m.value) - at(0)));
          return (
            <g key={`${m.row}`} data-testid="chart-mark" data-label={m.label} data-value={m.raw} data-row={m.row}>
              <title>{exact(m.raw, m.label)}</title>
              <text x={LABEL - 8} y={top + 14} textAnchor="end" fill="#F4F4F5" fontSize="12" fontFamily="ui-monospace, monospace">
                {m.label.length > 20 ? `${m.label.slice(0, 19)}…` : m.label}
              </text>
              <rect className="chart-grow" x={x0} y={top + 3} width={w} height={ROW - 7} rx="2" fill={GHOST} fillOpacity={0.85} />
              <text x={at(Math.max(0, m.value)) + 6} y={top + 14} fill={TEXT} fontSize="11" fontFamily="ui-monospace, monospace" style={{ fontVariantNumeric: "tabular-nums" }}>
                {compact(m.value)}
              </text>
            </g>
          );
        })}
        <line x1={at(0)} x2={at(0)} y1={16} y2={H - 16} stroke={AXIS} />
        <g transform={`translate(${LABEL}, ${H - 2})`}>
          <Axis>{y}</Axis>
        </g>
      </svg>
      {more > 0 && (
        <p className="text-xs text-ash" data-testid="chart-more">
          +{more.toLocaleString("en-US")} more in table
        </p>
      )}
    </figure>
  );
}

function Line({ x, y, marks }: { x: string; y: string; marks: (Mark & { t: number })[] }) {
  const W = 640;
  const H = 240;
  const L = 56;
  const B = 28;
  const t0 = marks[0].t;
  const t1 = marks[marks.length - 1].t;
  const vs = marks.map((m) => m.value);
  const v0 = Math.min(...vs, 0);
  const v1 = Math.max(...vs);
  const px = (t: number) => L + (t1 === t0 ? (W - L - 12) / 2 : ((t - t0) / (t1 - t0)) * (W - L - 12));
  const py = (v: number) => 10 + (1 - (v - v0) / (v1 - v0 || 1)) * (H - B - 10);
  const d = marks.map((m, i) => `${i ? "L" : "M"} ${px(m.t).toFixed(1)} ${py(m.value).toFixed(1)}`).join(" ");
  return (
    <figure data-testid="chart-line">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full max-w-3xl" role="img" aria-label={`Line chart of ${y} by ${x}`}>
        <line x1={L} x2={W - 8} y1={H - B} y2={H - B} stroke={AXIS} />
        <line x1={L} x2={L} y1={8} y2={H - B} stroke={AXIS} />
        {[v0, v1].map((v) => (
          <text key={v} x={L - 6} y={py(v) + 4} textAnchor="end" fill={TEXT} fontSize="11" fontFamily="ui-monospace, monospace">
            {compact(v)}
          </text>
        ))}
        <path className="chart-draw" d={d} fill="none" stroke={GHOST} strokeWidth="2" pathLength={1} />
        {marks.map((m) => (
          <circle key={m.row} cx={px(m.t)} cy={py(m.value)} r="3" fill={GHOST} data-testid="chart-mark" data-label={m.label} data-value={m.raw} data-row={m.row}>
            <title>{exact(m.raw, m.label)}</title>
          </circle>
        ))}
        <text x={L} y={H - 8} fill={TEXT} fontSize="11" fontFamily="ui-monospace, monospace">{marks[0].label}</text>
        <text x={W - 8} y={H - 8} textAnchor="end" fill={TEXT} fontSize="11" fontFamily="ui-monospace, monospace">{marks[marks.length - 1].label}</text>
        <g transform={`translate(${(W + L) / 2}, ${H - 8})`}>
          <text textAnchor="middle" fill={TEXT} fontSize="11" fontFamily="ui-monospace, monospace">{x}</text>
        </g>
        <g transform={`translate(12, ${(H - B) / 2}) rotate(-90)`}>
          <text textAnchor="middle" fill={TEXT} fontSize="11" fontFamily="ui-monospace, monospace">{y}</text>
        </g>
      </svg>
    </figure>
  );
}

function Donut({ x, y, marks }: { x: string; y: string; marks: Mark[] }) {
  const total = marks.reduce((s, m) => s + m.value, 0);
  const R = 60;
  const C = 2 * Math.PI * R;
  let offset = 0;
  return (
    <figure data-testid="chart-donut" className="flex flex-wrap items-center gap-6">
      <svg viewBox="0 0 160 160" className="h-40 w-40" role="img" aria-label={`Donut chart of ${y} by ${x}`}>
        <g transform="rotate(-90 80 80)">
          {marks.map((m, i) => {
            const len = (m.value / total) * C;
            const seg = (
              <circle
                key={m.row}
                className="chart-fade"
                cx="80" cy="80" r={R} fill="none" stroke={SHADES[i % SHADES.length]} strokeWidth="22"
                strokeDasharray={`${len} ${C - len}`} strokeDashoffset={-offset}
                data-testid="chart-mark" data-label={m.label} data-value={m.raw} data-row={m.row}
              >
                <title>{exact(m.raw, m.label)}</title>
              </circle>
            );
            offset += len;
            return seg;
          })}
        </g>
      </svg>
      <ul className="space-y-1 text-xs">
        {marks.map((m, i) => (
          <li key={m.row} className="flex items-center gap-2" title={exact(m.raw, m.label)}>
            <span className="h-2.5 w-2.5 rounded-sm" style={{ background: SHADES[i % SHADES.length] }} aria-hidden="true" />
            <span className="font-mono text-bone">{m.label}</span>
            <span className="font-mono tabular-nums text-ash">{compact(m.value)}</span>
          </li>
        ))}
      </ul>
    </figure>
  );
}

/** The degree extent the dot map shows: the points' bounds plus padding, at least 10° wide. */
export function mapExtent(points: { lat: number; lon: number }[]) {
  const lons = points.map((p) => p.lon);
  const lats = points.map((p) => p.lat);
  let [w0, w1] = [Math.min(...lons), Math.max(...lons)];
  let [s0, s1] = [Math.min(...lats), Math.max(...lats)];
  const pad = Math.max((w1 - w0) * 0.06, (s1 - s0) * 0.06, 1);
  [w0, w1, s0, s1] = [w0 - pad, w1 + pad, s0 - pad, s1 + pad];
  if (w1 - w0 < 10) [w0, w1] = [(w0 + w1) / 2 - 5, (w0 + w1) / 2 + 5];
  if (s1 - s0 < 5) [s0, s1] = [(s0 + s1) / 2 - 2.5, (s0 + s1) / 2 + 2.5];
  return {
    west: Math.max(-180, w0), east: Math.min(180, w1),
    south: Math.max(-90, s0), north: Math.min(90, s1),
  };
}

function DotMap({ plan }: { plan: Extract<ChartPlan, { kind: "map" }> }) {
  if (plan.points.length === 0) return <p className="text-xs text-ash">No points with usable coordinates.</p>;
  // Equirectangular in degree space (x = longitude, y = -latitude), fitted to the points; no tiles.
  const { west, east, south, north } = mapExtent(plan.points);
  const w = east - west;
  const h = north - south;
  const step = Math.max(w, h) > 60 ? 30 : Math.max(w, h) > 20 ? 10 : 5;
  const grid = (lo: number, hi: number) => {
    const out: number[] = [];
    for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) out.push(v);
    return out;
  };
  const r = Math.max(w, h) / 260;
  const fmt = (v: number, pos: string, neg: string) => `${Math.abs(v)}°${v === 0 ? "" : v > 0 ? pos : neg}`;
  return (
    <figure data-testid="chart-map" className="space-y-1">
      <div className="flex items-center justify-between font-mono text-[11px] text-zinc-400">
        <span>↑ {plan.lat}</span>
        <span>
          {fmt(Math.round(south), "N", "S")} to {fmt(Math.round(north), "N", "S")} · {fmt(Math.round(west), "E", "W")} to{" "}
          {fmt(Math.round(east), "E", "W")}
        </span>
      </div>
      <svg
        viewBox={`${west} ${-north} ${w} ${h}`}
        className="max-h-[420px] w-full rounded-md bg-crypt"
        role="img"
        aria-label={`Dot map of ${plan.lat} and ${plan.lon}`}
      >
        {grid(west, east).map((lon) => (
          <line key={`lon${lon}`} x1={lon} x2={lon} y1={-north} y2={-south} stroke={AXIS} strokeWidth={r / 3} />
        ))}
        {grid(south, north).map((lat) => (
          <line key={`lat${lat}`} x1={west} x2={east} y1={-lat} y2={-lat} stroke={AXIS} strokeWidth={r / 3} />
        ))}
        {plan.points.map((p) => (
          <circle
            key={p.row} className="chart-fade" cx={p.lon} cy={-p.lat} r={r} fill={GHOST} fillOpacity="0.85"
            data-testid="chart-mark" data-label={p.label} data-value={`${p.rawLat},${p.rawLon}`} data-row={p.row}
          >
            <title>{`${p.label}: ${plan.lat} ${p.rawLat}, ${plan.lon} ${p.rawLon}`}</title>
          </circle>
        ))}
      </svg>
      <p className="text-right font-mono text-[11px] text-zinc-400">
        {plan.lon} → · grid every {step}°
      </p>
    </figure>
  );
}

/** The chart for a plan, its caption and its notes. Marks are drawn only from the plan (the rows). */
export function Chart({ plan }: { plan: ChartPlan }) {
  if (plan.kind === "none") return null;
  if (plan.kind === "note") {
    return (
      <p className="text-xs text-ash" data-testid="chart-note">
        {plan.note}
      </p>
    );
  }
  return (
    <div className="space-y-1.5" data-testid="chart" data-kind={plan.kind}>
      {plan.kind === "stat" && <StatCard y={plan.y} mark={plan.mark} />}
      {plan.kind === "bar" && <Bars x={plan.x} y={plan.y} marks={plan.marks} more={plan.more} />}
      {plan.kind === "line" && <Line x={plan.x} y={plan.y} marks={plan.marks} />}
      {plan.kind === "donut" && <Donut x={plan.x} y={plan.y} marks={plan.marks} />}
      {plan.kind === "map" && <DotMap plan={plan} />}
      <p className="text-[11px] text-zinc-400" data-testid="chart-caption">
        {plan.caption}
      </p>
      {plan.note && (
        <p className="text-xs text-dust" data-testid="chart-note">
          {plan.note}
        </p>
      )}
      {plan.excludedCount > 0 && (
        <p className="text-xs text-dust" data-testid="chart-excluded">
          {plan.excludedCount} {plan.excludedCount === 1 ? "cell" : "cells"} left out of the chart (redacted, flagged, empty
          or not a number); marked in the table.
        </p>
      )}
    </div>
  );
}
