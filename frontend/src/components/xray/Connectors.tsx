import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { KIND_COLOUR, type SpanKind } from "../../lib/byteMap";
import { connectorPath, pointVisible, type Box } from "../../lib/ritual";
import { prefersReducedMotion } from "./useRitual";

type Line = { group: string; d: string; colour: string };

const PULSE_MS = 900;

function box(el: Element): Box {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
}

function cssEscape(s: string): string {
  return typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(s) : s.replace(/["\\]/g, "\\$&");
}

/**
 * Curved lines from each highlighted hex span (its first byte) to its header
 * fact or field card. Recomputed on scroll and resize; a line is hidden when
 * either endpoint is scrolled out of its pane or the viewport, and when the
 * panes are stacked rather than side by side.
 */
export function Connectors({
  wrapRef,
  hexRef,
  sideRef,
  activeGroup,
  visible,
  version,
}: {
  wrapRef: RefObject<HTMLElement>;
  hexRef: RefObject<HTMLElement>;
  sideRef: RefObject<HTMLElement>;
  activeGroup: string | null;
  visible: boolean;
  version: unknown; // changes when the layout may have changed (ritual phase, labels)
}) {
  const [lines, setLines] = useState<Line[]>([]);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const frame = useRef(0);

  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    const hex = hexRef.current;
    const side = sideRef.current;
    if (!wrap || !hex || !side || !visible) {
      setLines([]);
      return;
    }

    const compute = () => {
      frame.current = 0;
      const origin = box(wrap);
      const hexBox = box(hex);
      const sideBox = box(side);
      const viewport: Box = { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
      setSize({ w: origin.right - origin.left, h: origin.bottom - origin.top });
      // Stacked layout (narrow screens): no lines.
      if (sideBox.left < hexBox.right - 1) {
        setLines([]);
        return;
      }
      const seen = new Set<string>();
      const out: Line[] = [];
      for (const start of Array.from(hex.querySelectorAll<HTMLElement>("[data-span-start]"))) {
        const group = start.dataset.group;
        if (!group || seen.has(group)) continue;
        seen.add(group);
        const target = side.querySelector<HTMLElement>(`[data-group="${cssEscape(group)}"][tabindex]`);
        if (!target) continue;
        const a = box(start);
        const b = box(target);
        if (a.right - a.left === 0 || b.right - b.left === 0) continue;
        const ax = a.right;
        const ay = (a.top + a.bottom) / 2;
        const bx = b.left;
        const by = (b.top + b.bottom) / 2;
        if (!pointVisible(ax, ay, [hexBox, viewport]) || !pointVisible(bx, by, [sideBox, viewport])) continue;
        const kind = (start.dataset.kind ?? "other") as SpanKind;
        out.push({
          group,
          d: connectorPath(ax - origin.left, ay - origin.top, bx - origin.left, by - origin.top),
          colour: KIND_COLOUR[kind] ?? KIND_COLOUR.other,
        });
      }
      setLines(out);
    };
    const schedule = () => {
      if (!frame.current) frame.current = requestAnimationFrame(compute);
    };

    compute();
    hex.addEventListener("scroll", schedule, { passive: true });
    side.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("scroll", schedule, { passive: true, capture: true });
    window.addEventListener("resize", schedule);
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(schedule) : null;
    ro?.observe(wrap);
    ro?.observe(side);
    return () => {
      if (frame.current) cancelAnimationFrame(frame.current);
      frame.current = 0;
      hex.removeEventListener("scroll", schedule);
      side.removeEventListener("scroll", schedule);
      window.removeEventListener("scroll", schedule, { capture: true });
      window.removeEventListener("resize", schedule);
      ro?.disconnect();
    };
  }, [wrapRef, hexRef, sideRef, visible, version]);

  const active = lines.find((l) => l.group === activeGroup) ?? null;

  return (
    <svg
      aria-hidden="true"
      data-testid="connectors"
      className="pointer-events-none absolute left-0 top-0 z-10 fade-in"
      width={size.w}
      height={size.h}
      style={{ overflow: "visible" }}
    >
      <defs>
        <filter id="connector-glow" x="-20%" y="-20%" width="140%" height="140%">
          <feGaussianBlur stdDeviation="2" result="blur" />
          <feMerge>
            <feMergeNode in="blur" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>
      {lines.map((l) => {
        const on = l.group === activeGroup;
        return (
          <path
            key={l.group}
            data-group={l.group}
            data-active={on ? "true" : "false"}
            d={l.d}
            fill="none"
            stroke={l.colour}
            strokeWidth={on ? 1.75 : 1}
            strokeOpacity={on ? 0.95 : activeGroup ? 0.06 : 0.16}
            filter={on ? "url(#connector-glow)" : undefined}
            style={{ transition: "stroke-opacity 150ms ease-out, stroke-width 150ms ease-out" }}
          />
        );
      })}
      {active && <Pulse key={active.group + active.d} d={active.d} colour={active.colour} />}
    </svg>
  );
}

/** A light dot that travels from byte to card along the active line, on a loop. */
function Pulse({ d, colour }: { d: string; colour: string }) {
  const pathRef = useRef<SVGPathElement>(null);
  const dotRef = useRef<SVGCircleElement>(null);

  useEffect(() => {
    const path = pathRef.current;
    const dot = dotRef.current;
    if (!path || !dot || prefersReducedMotion() || typeof path.getTotalLength !== "function") return;
    let raf = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const length = path.getTotalLength();
      const p = ((now - start) % PULSE_MS) / PULSE_MS;
      const pt = path.getPointAtLength(length * p);
      dot.setAttribute("cx", String(pt.x));
      dot.setAttribute("cy", String(pt.y));
      dot.setAttribute("opacity", String(p < 0.85 ? 1 : (1 - p) / 0.15));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [d]);

  return (
    <g data-testid="connector-pulse">
      <path ref={pathRef} d={d} fill="none" stroke="none" />
      <circle ref={dotRef} r={3} fill={colour} opacity={0} filter="url(#connector-glow)" />
    </g>
  );
}
