import { test, expect } from "@playwright/test";

test("direct chat IDs keep high bits and reject missing users", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("#initial-loader")).toBeHidden({ timeout: 10000 });
  const result = await page.evaluate(async () => {
    const path = "/src/lib/utils/chatMeta.js";
    const { getDialogId, getDialogPeerId } = await import(path);
    const id = getDialogId(10001, "4294967296");
    const peer = getDialogPeerId({ id, type: "DIALOG" }, 10001);
    return [id, peer, getDialogId(null, 42), getDialogId(42, "bad"), getDialogId(42, 42)];
  });
  expect(result).toEqual([4294977297, 4294967296, null, null, 0]);
});

test.use({ viewport: { width: 375, height: 667 } });

test("the navigation badge tracks unread conversations, not individual messages", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("#initial-loader")).toBeHidden({ timeout: 10000 });
  const badge = page.locator(".panel .nav-badge");
  await expect(badge).toHaveText("1");
  await page.evaluate(async () => {
    const path = "/src/lib/stores/messages.js";
    const { updateChatInfo } = await import(path);
    updateChatInfo(50001, { newMessages: 5 });
  });
  await expect(badge).toHaveText("2");
  await page.evaluate(async () => {
    const path = "/src/lib/stores/messages.js";
    const { updateChatInfo } = await import(path);
    updateChatInfo(50001, { newMessages: 0 });
    updateChatInfo(50002, { newMessages: 0 });
  });
  await expect(badge).toHaveCount(0);
});

test("channel admin names follow profile updates", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("#initial-loader")).toBeHidden({ timeout: 10000 });
  await page.evaluate(async () => {
    const layer = "/src/lib/services/layerManager.js";
    const edit = "/src/components/ChatEditScreen.svelte";
    const { openScreen } = await import(layer);
    openScreen((await import(edit)).default, {
      chat: { id: 70001, type: "CHANNEL", title: "Test channel", owner: 20002, admins: [30003] },
    });
  });
  const admins = page.locator(".edit-name-badge-row");
  await expect(admins.first()).toContainText("Synthetic Contact");
  await page.evaluate(async () => {
    const path = "/src/lib/stores/contacts.js";
    const { updateContact } = await import(path);
    await updateContact({ id: 30003, name: "Updated admin" });
  });
  await expect(admins.last()).toContainText("Updated admin");
});
