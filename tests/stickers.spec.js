import { test, expect } from "@playwright/test";

test("animated stickers load their player only when needed and fall back on bad data", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".chat-item").first()).toBeVisible({ timeout: 15000 });
  await page.route("**/sample-sticker.json", route => route.fulfill({
    json: { v: "5.7.4", fr: 30, ip: 0, op: 30, w: 60, h: 60, layers: [], assets: [] },
  }));
  await page.route("**/broken-sticker.json", route => route.fulfill({ status: 404 }));
  await page.evaluate(() => {
    const api = Reflect.get(window, "__API");
    api.getMessages = async () => ({
      messages: ["sample", "broken"].map((name, i) => ({
        id: 100 + i, chatId: 50001, time: Date.now() - 2 + i, sender: 20002, text: "",
        attaches: [{ _type: "STICKER", url: "favicon.png", lottieUrl: "/" + name + "-sticker.json" }],
      })),
    });
  });
  await page.getByText("Synthetic Dialog").click();
  await expect(page.locator("#m-100 .sticker-media canvas")).toBeVisible();
  await expect.poll(() => page.locator("#m-100 canvas").evaluate(canvas => /** @type {HTMLCanvasElement} */ (canvas).width)).toBeGreaterThan(0);
  await expect(page.locator("#m-101 .sticker-media img")).toBeVisible();
  await expect(page.locator("#m-101 .lottie-container")).toHaveCount(0);
});
