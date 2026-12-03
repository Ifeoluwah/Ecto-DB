// Headless check of the Altar layout against the running stack.
//
//   npm run e2e:altar            (stack up: docker compose up -d --build)
//
// At 1440×900 and 1366×768: the drop circle, "Choose a file" and the sample
// chips are fully inside the viewport without scrolling; dragging a file over
// the circle switches on the emerald drag state and leaving switches it off
// (also with reduced motion, where the change is instant). Exits 1 on failure.
import { chromium } from "playwright-core";

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:5173";
const failures = [];
function check(ok, message) {
  console.log(`${ok ? "ok  " : "FAIL"} ${message}`);
  if (!ok) failures.push(message);
}

const browser = await chromium.launch({
  headless: true,
  ...(process.env.E2E_BROWSER_PATH ? { executablePath: process.env.E2E_BROWSER_PATH } : { channel: process.env.E2E_BROWSER_CHANNEL ?? "msedge" }),
});

for (const [width, height] of [[1440, 900], [1366, 768]]) {
  for (const reducedMotion of ["no-preference", "reduce"]) {
    const ctx = await browser.newContext({ viewport: { width, height }, reducedMotion });
    const page = await ctx.newPage();
    await page.goto(`${BASE}/#/altar`);
    const zone = page.getByTestId("drop-zone");
    await zone.waitFor();
    const label = `${width}×${height}${reducedMotion === "reduce" ? " (reduced motion)" : ""}`;
    const inView = async (locator, name) => {
      const box = await locator.boundingBox();
      check(!!box && box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height,
        `${label}: ${name} fully in the viewport (${box ? `${Math.round(box.y)}–${Math.round(box.y + box.height)} of ${height}` : "not rendered"})`);
    };
    check((await page.evaluate(() => window.scrollY)) === 0, `${label}: page not scrolled`);
    await inView(zone, "drop circle");
    await inView(page.getByRole("button", { name: "Choose a file" }), '"Choose a file"');
    await inView(page.getByTestId("sample-chips"), "sample chips");

    // Drag a .dbf over the circle: the emerald drag state switches on, then off when it leaves.
    const dataTransfer = await page.evaluateHandle(() => {
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array(4)], "x.dbf"));
      return dt;
    });
    await zone.dispatchEvent("dragover", { dataTransfer });
    check((await zone.getAttribute("data-dragging")) === "true", `${label}: drag-over sets the drag state`);
    const glow = await zone.locator(".sigil-drag").evaluate((el) => getComputedStyle(el).filter);
    check(glow.includes("drop-shadow"), `${label}: rings glow emerald while dragging (${glow.slice(0, 40)})`);
    await zone.dispatchEvent("dragleave");
    check((await zone.getAttribute("data-dragging")) === "false", `${label}: drag-leave clears it`);
    if (reducedMotion === "no-preference" && width === 1440) await page.screenshot({ path: new URL("./screenshots/altar.png", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1") });
    await ctx.close();
  }
}
await browser.close();
if (failures.length) {
  console.log(`\n${failures.length} check(s) failed`);
  process.exit(1);
}
console.log("\nAltar layout checks passed");
