// Headless check of the resurrection ritual against the running stack.
//
//   npm run e2e:ritual            (stack up: docker compose up -d --build)
//
// Uses playwright-core with an installed Chromium-family browser (Edge by
// default; set E2E_BROWSER_CHANNEL=chrome or E2E_BROWSER_PATH to override).
// Clicks "Try the Census archive", waits for the ritual to finish, and checks
// that the final state is real: every span lit, the record count equals the
// certificate's, the SHA-256 resolved, connectors drawn, and the stamp text
// matches the API's verification result. Then checks reduced motion shows the
// final state at once.

import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:5173";
const PASS_TEXT = "0 RECORDS LOST · 0 VALUES ALTERED";
const OUT = join(dirname(fileURLToPath(import.meta.url)), "screenshots");

const failures = [];
function check(ok, message) {
  console.log(`${ok ? "ok  " : "FAIL"} ${message}`);
  if (!ok) failures.push(message);
}

function expectedStamp(verification, certificate) {
  const verified = verification?.round_trip_verified ?? certificate?.round_trip_verified;
  return verified ? PASS_TEXT : "VERIFICATION FAILED";
}

const browser = await chromium.launch({
  headless: true,
  ...(process.env.E2E_BROWSER_PATH
    ? { executablePath: process.env.E2E_BROWSER_PATH }
    : { channel: process.env.E2E_BROWSER_CHANNEL ?? "msedge" }),
});
mkdirSync(OUT, { recursive: true });

try {
  // ---- 1. Full ritual, motion allowed -------------------------------------
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 }, reducedMotion: "no-preference" });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/#/altar`);
  await page.getByRole("heading", { level: 1, name: /LAZARUS/ }).waitFor();
  await page.screenshot({ path: join(OUT, "altar.png") });

  const demoResponse = page.waitForResponse((r) => r.url().includes("/api/demo/resurrect") && r.request().method() === "POST");
  await page.getByRole("button", { name: "Try the Census archive" }).click();
  const demo = await (await demoResponse).json();
  check(typeof demo.resurrection_id === "string", `demo endpoint answered (reused: ${demo.reused})`);

  await page.waitForURL(/#\/xray\//);
  const id = decodeURIComponent(page.url().split("#/xray/")[1]);
  check(id === demo.resurrection_id, "X-Ray opened the demo's resurrection");

  const xray = page.getByTestId("xray");
  await xray.waitFor();
  const started = Date.now();
  check((await xray.getAttribute("data-ritual")) === "running", "ritual plays on arrival");
  await page.waitForTimeout(3000);
  await page.screenshot({ path: join(OUT, "ritual-mid.png") });
  await page.locator('[data-testid="xray"][data-ritual="done"]').waitFor({ timeout: 20000 });
  const elapsed = (Date.now() - started) / 1000;
  check(elapsed > 6 && elapsed < 11, `ritual reached its final state in ${elapsed.toFixed(1)} s (about 8 s)`);

  const detail = await (await page.request.get(`${BASE}/api/resurrections/${encodeURIComponent(id)}`)).json();
  const cert = detail.certificate;
  const stampText = (await page.getByTestId("ritual-stamp").innerText()).trim();
  const expected = expectedStamp(demo.verification, cert);
  check(stampText.startsWith(expected), `stamp "${stampText}" matches API verification (${expected})`);
  check(
    (await page.getByTestId("ritual-stamp").getAttribute("data-outcome")) ===
      (cert?.round_trip_verified ? "pass" : "fail"),
    "stamp outcome matches certificate round_trip_verified"
  );

  const unlit = await page.locator('[data-span][data-revealed="false"]').count();
  check(unlit === 0, "every header span is lit");
  const loaded = await page.getByTestId("records-loaded").getAttribute("data-value");
  check(Number(loaded) === cert?.loaded_record_count, `record count ${loaded} equals certificate (${cert?.loaded_record_count})`);
  const loadedText = await page.getByTestId("records-loaded").innerText();
  check(loadedText.includes(Number(cert.loaded_record_count).toLocaleString("en-US")), `count-up landed on "${loadedText}"`);
  check((await page.getByTestId("sha256").getAttribute("data-resolved")) === "true", "SHA-256 resolved");
  check((await page.getByTestId("sha256").innerText()).trim() === detail.source_sha256, "SHA-256 text is the real hash");

  const lines = await page.locator('[data-testid="connectors"] path[data-group]').count();
  check(lines > 0, `${lines} byte-to-card connectors drawn`);
  // Hover the card (or header fact) at the end of a drawn, on-screen connector.
  const group = await page
    .locator('[data-testid="connectors"] path[data-group^="field:"], [data-testid="connectors"] path[data-group]')
    .first()
    .getAttribute("data-group");
  await page.locator(`article[data-group="${group}"], dl [data-group="${group}"][tabindex]`).first().hover();
  await page.waitForTimeout(400);
  const activeLine = page.locator('[data-testid="connectors"] path[data-active="true"]');
  check(
    (await activeLine.count()) === 1 && (await activeLine.getAttribute("data-group")) === group,
    `hovering ${group} brightens its connector`
  );
  check((await page.getByTestId("connector-pulse").count()) === 1, "a light pulse travels the hovered connector");
  await page.screenshot({ path: join(OUT, "ritual-final.png") });
  await ctx.close();

  // ---- 2. Reduced motion: instant final state -----------------------------
  const still = await browser.newContext({ viewport: { width: 1600, height: 1000 }, reducedMotion: "reduce" });
  const p2 = await still.newPage();
  await p2.goto(`${BASE}/#/xray/${encodeURIComponent(id)}`);
  await p2.getByTestId("xray").waitFor();
  check((await p2.getByTestId("xray").getAttribute("data-ritual")) === "done", "reduced motion: final state at once");
  const stillStamp = (await p2.getByTestId("ritual-stamp").innerText()).trim();
  check(stillStamp.startsWith(expected), `reduced motion: stamp "${stillStamp}" shown immediately`);
  await still.close();
} finally {
  await browser.close();
}

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed`);
  process.exit(1);
}
console.log("\nritual check passed");
