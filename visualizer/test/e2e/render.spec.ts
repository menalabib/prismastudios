import { expect, test, type Page } from "@playwright/test";

// Runs in branded Chrome on macOS (playwright.config.ts) against harness.html, which exposes window.viz.
declare global {
  interface Window { viz: any }
}

const LRC = `[ti:Test Song]
[ar:Prisma Studios]
[00:01.00]وحشتني يا حبيبي وكل ليلة بستناك
[00:05.00]Te espero cada noche bajo la luna
`;

async function setup(page: Page, preset = "reels", extra: Record<string, unknown> = {}) {
  await page.goto("/harness.html");
  await page.waitForFunction(() => !!window.viz);
  await page.evaluate(() => window.viz.loadSynth(120, 10));
  return page.evaluate(({ p, e, lrc }) => window.viz.setup({ preset: p, lrc, ...e }), { p: preset, e: extra, lrc: LRC });
}

test("rendering the same frame twice gives identical pixels", async ({ page }) => {
  await setup(page);
  const a = await page.evaluate(() => window.viz.render(75));
  const b = await page.evaluate(() => window.viz.render(75));
  await setup(page);
  const c = await page.evaluate(() => window.viz.render(75));
  expect(a).toBe(b);
  expect(a).toBe(c);
});

test("a beat frame is brighter in the bar region than the frame before it", async ({ page }) => {
  await setup(page);
  const info = await page.evaluate(() => window.viz.info());
  const beat = info.firstBeats[5] as number; // past the intro
  const region = [0, 1150, 1080, 290] as const; // bars band in 9:16
  const before = await page.evaluate(([f, r]) => { window.viz.render(f); return window.viz.brightness(...r); }, [Math.round(beat * 30) - 3, region] as const);
  const on = await page.evaluate(([f, r]) => { window.viz.render(f); return window.viz.brightness(...r); }, [Math.round(beat * 30) + 1, region] as const);
  expect(on).toBeGreaterThan(before * 1.15);
});

test("the Canvas loop's last frame flows into its first", async ({ page }) => {
  const { frames } = await setup(page, "canvas");
  const seam = await page.evaluate((n) => window.viz.diff(n - 1, 0), frames);
  const across = await page.evaluate((n) => window.viz.diff(Math.floor(n / 2), 0), frames);
  expect(seam).toBeLessThan(across * 0.5);
});

for (const [name, preset, seconds] of [
  ["intro", "reels", 0.4],
  ["beat", "reels", 3.0],
  ["arabic-lyrics", "reels", 2.2],
  ["youtube", "youtube", 5.6],
  ["canvas", "canvas", 1.0],
] as const) {
  test(`golden frame: ${name}`, async ({ page }) => {
    await setup(page, preset, { title: "Test Song", artist: "Prisma Studios" });
    await page.evaluate((s) => window.viz.render(window.viz.frameAt(s)), seconds);
    await expect(page.locator("#view")).toHaveScreenshot(`${name}.png`);
  });
}
