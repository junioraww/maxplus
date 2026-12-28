import { test, expect } from "@playwright/test";

test("late contact reads cannot overwrite another account or drop fresh updates", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".chat-item").first()).toBeVisible({ timeout: 15000 });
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

test("a pending list read merges fresh updates and other contacts in the same account", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".chat-item").first()).toBeVisible({ timeout: 15000 });
  const contacts = await page.evaluate(async (path) => {
    const { getCachedContacts, updateContact, clearContactsCache } = await import(path);
    const bridge = Reflect.get(window, "__TAURI_INTERNALS__");
    const invoke = bridge.invoke;
    const started = Promise.withResolvers();
    const delayed = Promise.withResolvers();
    bridge.invoke = async (/** @type {string} */ command, /** @type {any} */ args) => {
      if (command === "get_contacts") {
        started.resolve(null);
        return delayed.promise;
      }
      return invoke(command, args);
    };
    clearContactsCache();
    const list = getCachedContacts();
    await started.promise;
    await updateContact({ id: 123, name: "Current" });
    delayed.resolve([{ id: 123, name: "Old" }, { id: 456, name: "Other" }]);
    return list;
  }, "/src/lib/stores/contacts.js");
  expect(contacts).toEqual([{ id: 123, name: "Current" }, { id: 456, name: "Other" }]);
});

for (const source of ["get_contact", "fetch_contacts"]) {
  test("a live update wins over a pending " + source + " read and is persisted", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator(".chat-item").first()).toBeVisible({ timeout: 15000 });
    /** @type {string[]} */
    const writes = [];
    await page.exposeFunction("recordWrite", (/** @type {string} */ name) => writes.push(name));
    const result = await page.evaluate(async ({ path, source }) => {
      const { getContactDirect, updateContact, clearContactsCache } = await import(path);
      const bridge = Reflect.get(window, "__TAURI_INTERNALS__");
      const invoke = bridge.invoke;
      const started = Promise.withResolvers();
      const delayed = Promise.withResolvers();
      bridge.invoke = async (/** @type {string} */ command, /** @type {any} */ args) => {
        if (command === "set_contact" && args.contactId === 123) {
          await Reflect.get(window, "recordWrite")(args.data.name);
          return;
        }
        if (command === source) {
          started.resolve(null);
          return delayed.promise;
        }
        if (command === "get_contact") return null;
        return invoke(command, args);
      };
      clearContactsCache();
      const pending = getContactDirect(123);
      await started.promise;
      await updateContact({ id: 123, name: "Current" });
      const stale = { id: 123, name: "Old" };
      delayed.resolve(source === "get_contact" ? stale : { contacts: [stale] });
      const direct = await pending;
      const current = await getContactDirect(123);
      return { direct, current };
    }, { path: "/src/lib/stores/contacts.js", source });
    const fresh = { id: 123, name: "Current", displayName: "Current" };
    expect(result).toEqual({ direct: fresh, current: fresh });
    await expect.poll(() => writes).toEqual(["Current"]);
  });
}

test("a contact saved after an empty read appears in the next list", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".chat-item").first()).toBeVisible({ timeout: 15000 });
  const result = await page.evaluate(async (path) => {
    const { getCachedContacts, clearContactsCache } = await import(path);
    const bridge = Reflect.get(window, "__TAURI_INTERNALS__");
    const invoke = bridge.invoke;
    /** @type {Array<{id: number, name: string}>} */
    let disk = [];
    bridge.invoke = async (/** @type {string} */ command, /** @type {any} */ args) =>
      command === "get_contacts" ? disk : invoke(command, args);
    clearContactsCache();
    await getCachedContacts();
    disk = [{ id: 123, name: "Saved in background" }];
    return getCachedContacts();
  }, "/src/lib/stores/contacts.js");
  expect(result).toEqual([{ id: 123, name: "Saved in background" }]);
});
