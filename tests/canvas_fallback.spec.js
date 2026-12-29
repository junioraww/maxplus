import { test, expect } from "@playwright/test";

test("decorative bubbles tolerate unavailable 2D contexts", async ({ page }) => {
  /** @type {string[]} */
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto("/");
  await expect(page.locator("#initial-loader")).toBeHidden({ timeout: 10000 });
  await page.evaluate(async () => {
    const layer = "/src/lib/services/layerManager.js";
    const bubbles = "/src/components/Bubbles.svelte";
    const { openScreen } = await import(layer);
    if (typeof OffscreenCanvas !== "undefined") OffscreenCanvas.prototype.getContext = () => null;
    HTMLCanvasElement.prototype.getContext = () => null;
    openScreen((await import(bubbles)).default);
  });
  await expect(page.locator(".bubbles-canvas")).toBeAttached();
  await page.evaluate(() => window.dispatchEvent(new Event("resize")));
  expect(errors).toEqual([]);
});
