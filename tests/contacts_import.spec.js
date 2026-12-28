import { test, expect } from "@playwright/test";

/** @param {import("@playwright/test").Page} page */
async function startWithDelayedSettings(page) {
  /** @type {string[]} */
  const calls = [];
  /** @type {(settings: object) => void} */
  let release = () => {};
  const settings = new Promise((resolve) => { release = resolve; });
  await page.exposeFunction("loadSettings", () => settings);
  await page.exposeFunction("recordContactCall", (/** @type {string} */ command) => calls.push(command));
  await page.addInitScript(() => {
    Object.defineProperty(window, "__TAURI_INTERNALS__", {
      set(bridge) {
        Object.defineProperty(window, "__TAURI_INTERNALS__", { value: bridge });
        const mobile = /** @type {Window & {
          __TAURI_OS_PLUGIN_INTERNALS__: { platform: string },
          loadSettings: () => Promise<object>,
          recordContactCall: (command: string) => Promise<void>
        }} */ (/** @type {unknown} */ (window));
        mobile.__TAURI_OS_PLUGIN_INTERNALS__.platform = "android";
        /** @type {(command: string, args: {store?: string}, ...rest: unknown[]) => Promise<unknown>} */
        const invoke = bridge.invoke;
        bridge.invoke = /** @type {typeof invoke} */ (async (command, args, ...rest) => {
          if (command === "common_store_load" && args.store === "client_settings") {
            return mobile.loadSettings();
          }
          if (command.startsWith("plugin:addressbook|")) {
            await mobile.recordContactCall(command);
            return { state: "prompt" };
          }
          return invoke(command, args, ...rest);
        });
      },
      configurable: true,
    });
  });
  await page.goto("/");
  await expect(page.locator("#initial-loader")).toBeHidden({ timeout: 15000 });
  await expect(page.locator(".chat-list-inner").first()).toBeVisible();
  return {
    calls,
    finishLoad: (/** @type {Record<number, boolean>} */ prompted) => release({
      contactsImportPromptedByAccount: prompted,
    }),
  };
}

test("a returning account is not prompted while saved settings are loading", async ({ page }) => {
  const { calls, finishLoad } = await startWithDelayedSettings(page);
  finishLoad({ 10001: true });
  const prompted = await page.evaluate(async (path) => {
    const { hasPromptedAddressBook } = await import(path);
    return hasPromptedAddressBook(10001);
  }, "/src/lib/services/addressBook.js");
  await expect(page.locator(".import-screen")).toHaveCount(0);
  expect(prompted).toBe(true);
  expect(calls).toEqual([]);
});

test("returning to chats during startup does not stack two contact requests", async ({ page }) => {
  const { calls, finishLoad } = await startWithDelayedSettings(page);
  const navigate = (/** @type {string} */ url) => page.evaluate(async ({ path, url }) => {
    const { goto } = await import(path);
    await goto(url);
  }, { path: "/node_modules/@sveltejs/kit/src/runtime/app/navigation.js", url });
  await navigate("/settings");
  await navigate("/");
  finishLoad({});
  await expect(page.locator(".import-screen")).toHaveCount(1);
  await page.getByRole("button", { name: "Не сейчас" }).click();
  await expect(page.locator(".import-screen")).toHaveCount(0);
  expect(calls).toEqual(["plugin:addressbook|check_permission"]);
});

test("switching accounts during startup cancels the previous account's prompt", async ({ page }) => {
  const { calls, finishLoad } = await startWithDelayedSettings(page);
  await page.evaluate(async (path) => {
    const { currentUser } = await import(path);
    currentUser.set(10002);
  }, "/src/lib/stores/api.js");
  finishLoad({ 10002: true });
  const previousPrompted = await page.evaluate(async (path) => {
    const { hasPromptedAddressBook } = await import(path);
    return hasPromptedAddressBook(10001);
  }, "/src/lib/services/addressBook.js");
  expect(previousPrompted).toBe(false);
  await expect(page.locator(".import-screen")).toHaveCount(0);
  expect(calls).toEqual([]);
});

test("a new account sees one prompt and can request access once", async ({ page }) => {
  const { calls, finishLoad } = await startWithDelayedSettings(page);
  finishLoad({});
  await expect(page.getByText("Доступ к контактам", { exact: true })).toHaveCount(1);
  await page.getByRole("button", { name: "Разрешить доступ" }).click();
  await expect(page.getByText("Нет доступа к контактам", { exact: true })).toBeVisible();
  expect(calls).toEqual([
    "plugin:addressbook|check_permission",
    "plugin:addressbook|request_permission",
  ]);
});

test("an older settings read cannot replace the latest account settings", async ({ page }) => {
  const { finishLoad } = await startWithDelayedSettings(page);
  finishLoad({ 10001: true });
  const result = await page.evaluate(async (path) => {
    const { reloadClientSettings, clientSettings, initClientSettings } = await import(path);
    await initClientSettings();
    const bridge = Reflect.get(window, "__TAURI_INTERNALS__");
    const invoke = bridge.invoke;
    const delayed = Promise.withResolvers();
    let first = true;
    bridge.invoke = async (/** @type {string} */ command, /** @type {any} */ args) => {
      if (command === "common_store_load" && args.store === "client_settings") {
        if (first) {
          first = false;
          return delayed.promise;
        }
        return { contactsImportPromptedByAccount: { 10002: true }, fontSizeTier: 1 };
      }
      return invoke(command, args);
    };
    const previous = reloadClientSettings();
    await reloadClientSettings();
    delayed.resolve({ contactsImportPromptedByAccount: { 10001: true }, fontSizeTier: -1 });
    await previous;
    return new Promise(resolve => clientSettings.subscribe(resolve));
  }, "/src/lib/stores/clientSettings.js");
  expect(result).toMatchObject({ contactsImportPromptedByAccount: { 10002: true }, fontSizeTier: 1 });
});

test("returning to the first account only opens the latest prompt", async ({ page }) => {
  const { calls, finishLoad } = await startWithDelayedSettings(page);
  await page.evaluate(async (path) => {
    const { currentUser } = await import(path);
    currentUser.set(10002);
    await Promise.resolve();
    currentUser.set(10001);
    await Promise.resolve();
  }, "/src/lib/stores/api.js");
  finishLoad({ 10002: true });
  await expect(page.locator(".import-screen")).toHaveCount(1);
  await page.getByRole("button", { name: "Не сейчас" }).click();
  await expect(page.locator(".import-screen")).toHaveCount(0);
  expect(calls).toEqual(["plugin:addressbook|check_permission"]);
});

test("the prompt opens even if saving its marker is still pending", async ({ page }) => {
  const { finishLoad } = await startWithDelayedSettings(page);
  await page.evaluate(() => {
    const bridge = Reflect.get(window, "__TAURI_INTERNALS__");
    const invoke = bridge.invoke;
    bridge.invoke = async (/** @type {string} */ command, /** @type {any} */ args) => {
      if (command === "common_store_save" && args.store === "client_settings") {
        return new Promise(() => {});
      }
      return invoke(command, args);
    };
  });
  finishLoad({});
  await expect(page.locator(".import-screen")).toHaveCount(1);
});
