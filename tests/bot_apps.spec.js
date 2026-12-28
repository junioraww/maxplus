import { test, expect } from "@playwright/test";

/**
 * @param {import("@playwright/test").Page} page
 * @param {{options?: string[] | Record<string, boolean>, info?: object, failFirst?: boolean, offline?: boolean}} config
 */
async function setupBot(page, config = {}) {
  await page.goto("/");
  await expect(page.getByText("Synthetic Dialog")).toBeVisible({ timeout: 15000 });
  await page.evaluate(async ({ options = ["BOT"], info, failFirst, offline }) => {
    // Reuse the running app's stores, including Vite's hot reload query string.
    const storeUrl = (/** @type {string} */ name) => {
      const path = "/src/lib/stores/" + name + ".js";
      return performance.getEntriesByType("resource").find(r => r.name.split("?")[0] === location.origin + path)?.name ?? path;
    };
    const { updateContact } = await import(/* @vite-ignore */ storeUrl("contacts"));
    const api = /** @type {any} */ (window).__API;
    if (offline) {
      const session = await import(/* @vite-ignore */ storeUrl("session"));
      session.set("sync", false);
      api.resumeSync = () => session.set("sync", true);
    }
    api.lookups = [];
    api.launches = [];
    api.getBotInfo = async (/** @type {number} */ id) => {
      api.lookups.push(id);
      if (failFirst && api.lookups.length === 1) throw new Error("Offline");
      return { commands: [{ name: "help" }], ...info };
    };
    api.launchWebApp = async (/** @type {number} */ id, /** @type {object} */ params) => {
      api.launches.push({ id, ...params });
      return { url: "https://synthetic.test/app" };
    };
    await updateContact({ ...api.contacts[0], options });
  }, config);
  return page.locator(".chat-item").filter({ hasText: "Synthetic Dialog" });
}

test("the list and composer share bot details and launch the app for the dialog peer", async ({ page }) => {
  const row = await setupBot(page, { info: { contact: { webApp: { title: "Test" } } } });
  await expect(row.getByRole("button", { name: "Открыть" })).toBeVisible();
  await row.click();
  const controls = page.locator(".input-controls");
  await expect(controls.getByTitle("Команды бота")).toBeVisible();
  const open = controls.getByRole("button", { name: "Открыть" });
  await expect(open).toBeVisible();
  await expect(controls.locator("textarea")).toBeVisible();
  expect(await controls.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await controls.locator("textarea").fill("черновик");
  await open.click();
  await expect.poll(() => page.evaluate(() => /** @type {any} */ (window).__API.launches))
    .toEqual([{ id: 20002, chatId: 50001, startParam: null }]);
  expect(await page.evaluate(() => /** @type {any} */ (window).__API.lookups)).toEqual([20002]);
  await expect(controls.locator("textarea")).toHaveValue("черновик");
});

test("cached app flags allow launch from the list without loading bot details", async ({ page }) => {
  const row = await setupBot(page, { options: { BOT: true, HAS_WEB_APP: true } });
  await row.getByRole("button", { name: "Открыть" }).click();
  await expect.poll(() => page.evaluate(() => /** @type {any} */ (window).__API.launches))
    .toEqual([{ id: 20002, chatId: 50001, startParam: null }]);
  expect(await page.evaluate(() => /** @type {any} */ (window).__API.lookups)).toEqual([]);
  await expect(page.locator(".input-controls")).toHaveCount(0);
});

test("a bot with commands alone has no app button", async ({ page }) => {
  const row = await setupBot(page);
  await row.click();
  await expect(page.getByTitle("Команды бота")).toBeVisible();
  await expect(page.locator(".input-controls, .chat-item").getByRole("button", { name: "Открыть" })).toHaveCount(0);
});

test("cached dialogs wait for sync before requesting missing app details", async ({ page }) => {
  const row = await setupBot(page, { offline: true, info: { webApp: true } });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  expect(await page.evaluate(() => /** @type {any} */ (window).__API.lookups)).toEqual([]);
  await page.evaluate(() => /** @type {any} */ (window).__API.resumeSync());
  await expect(row.locator(".bot-open-btn")).toBeVisible();
});

test.describe("narrow composer", () => {
  test.use({ viewport: { width: 320, height: 620 } });

  test("opening a chat retries a failed list lookup and updates both buttons", async ({ page }) => {
    const row = await setupBot(page, { failFirst: true, info: { webApp: true } });
    await expect.poll(() => page.evaluate(() => /** @type {any} */ (window).__API.lookups)).toEqual([20002]);
    await expect(row.locator(".bot-open-btn")).toHaveCount(0);
    await row.click();
    await expect(page.locator(".input-controls .bot-open-btn")).toBeVisible();
    await expect(row.locator(".bot-open-btn")).toHaveCount(1);
    expect(await page.locator(".input-controls textarea").evaluate(el => el.clientWidth)).toBeGreaterThan(64);
  });
});
