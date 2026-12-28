import { test, expect } from "@playwright/test";

test("late contact reads cannot overwrite another account or drop fresh updates", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".chat-item").first()).toBeVisible({ timeout: 10000 });
  const result = await page.evaluate(async () => {
    const path = "/src/lib/stores/contacts.js";
    const { getCachedContacts, updateContact, clearContactsCache } = await import(path);
    const bridge = Reflect.get(window, "__TAURI_INTERNALS__");
    const invoke = bridge.invoke;
    let reads = 0;
    const started = Promise.withResolvers();
    const first = Promise.withResolvers();
    /** @param {string} command @param {any} args */
    bridge.invoke = async (command, args) => {
      if (command === "get_contacts") {
        started.resolve(null);
        return ++reads === 1 ? first.promise : [];
      }
      return invoke(command, args);
    };
    clearContactsCache();
    const old = getCachedContacts();
    await started.promise;
    clearContactsCache();
    await getCachedContacts();
    await getCachedContacts();
    await updateContact({ id: 123, name: "Current" });
    first.resolve([{ id: 456, name: "Old" }]);
    const stale = await old;
    return { stale, current: await getCachedContacts(), reads };
  });
  expect(result).toEqual({ stale: [], current: [{ id: 123, name: "Current" }], reads: 2 });
});

test("the participant picker includes saved contacts and excludes removed contacts and self", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".chat-item").first()).toBeVisible();
  await page.evaluate(async () => {
    const path = "/src/lib/stores/contacts.js";
    const { updateContact } = await import(path);
    await updateContact({ id: 1234, name: "Saved person" });
    await updateContact({ id: 5678, name: "Deleted person", status: "REMOVED" });
    await updateContact({ id: 10001, name: "Self person" });
    const layer = "/src/lib/services/layerManager.js";
    const picker = "/src/components/chats/UserSelectScreen.svelte";
    const { openScreen } = await import(layer);
    openScreen((await import(picker)).default);
  });
  await expect(page.getByText("Saved person")).toBeVisible();
  await expect(page.getByText("Deleted person")).toHaveCount(0);
  await expect(page.getByText("Self person")).toHaveCount(0);
});
