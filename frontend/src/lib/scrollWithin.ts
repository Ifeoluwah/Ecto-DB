// Scroll one pane's own scroll container so `target` is visible. Never scrolls
// the window: if the container does not scroll (e.g. a stacked layout), nothing
// moves. Only scrolls when the target is outside the container's visible area.

const MARGIN = 8;

function scrolls(el: HTMLElement): boolean {
  if (el.scrollHeight <= el.clientHeight) return false;
  const overflow = typeof getComputedStyle === "function" ? getComputedStyle(el).overflowY : "";
  return overflow === "auto" || overflow === "scroll";
}

/** Returns the new scrollTop, or null when nothing was scrolled. */
export function scrollWithin(container: HTMLElement | null, target: HTMLElement | null, smooth: boolean): number | null {
  if (!container || !target || !scrolls(container)) return null;
  const c = container.getBoundingClientRect();
  const t = target.getBoundingClientRect();
  const top = t.top - c.top + container.scrollTop; // target position inside the container
  const bottom = top + t.height;
  const viewTop = container.scrollTop;
  const viewBottom = viewTop + container.clientHeight;
  if (top >= viewTop && bottom <= viewBottom) return null; // already visible
  const next = Math.max(0, top < viewTop ? top - MARGIN : bottom - container.clientHeight + MARGIN);
  if (smooth && typeof container.scrollTo === "function") container.scrollTo({ top: next, behavior: "smooth" });
  else container.scrollTop = next;
  return next;
}

/** True when the element is at least partly inside the browser viewport. */
export function inViewport(el: HTMLElement): boolean {
  const r = el.getBoundingClientRect();
  return r.bottom > 0 && r.top < (window.innerHeight || document.documentElement.clientHeight);
}
