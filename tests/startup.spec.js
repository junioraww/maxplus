import { test, expect } from "@playwright/test";
import { startupBridge } from "./startupBridge.js";

test("cached chats appear during connection and are replaced on sync", async ({ page }) => {
  await page.addInitScript(startupBridge, { mode: "hold" });
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("data-attaching", "yes");
  await expect(page.locator("#initial-loader")).toBeHidden();
  await expect(page.getByText("Synthetic Group Chat")).toBeVisible();
  await expect(page.getByText("Removed chat")).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new Event("release-session")));
  await expect(page.getByText("Online group")).toBeVisible();
  await expect(page.locator(".chat-item")).toHaveCount(1);
});

test("slow disk cannot overwrite the live list", async ({ page }) => {
  await page.addInitScript(startupBridge, { mode: "late" });
  await page.goto("/");
  await expect(page.getByText("Online group")).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("release-cache")));
  await expect(page.locator("html")).toHaveAttribute("data-cache-returned", "yes");
  await expect(page.locator(".chat-item")).toHaveCount(1);
  await expect(page.getByText("Online group")).toBeVisible();
});

test("locked accounts do not read chats or connect", async ({ page }) => {
  await page.addInitScript(startupBridge, { mode: "locked" });
  await page.goto("/");
  await expect(page.locator(".lock-header")).toBeVisible();
  await expect(page.locator("html")).not.toHaveAttribute("data-cache-read", "yes");
  await expect(page.locator("html")).not.toHaveAttribute("data-attaching", "yes");
});

test("account read failure leaves the loader and offers account selection", async ({ page }) => {
  await page.addInitScript(startupBridge, { mode: "broken" });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Выберите аккаунт" })).toBeVisible();
  await expect(page.locator("#initial-loader")).toBeHidden();
  await expect(page.locator(".chat-item")).toHaveCount(0);
});

test("the first request after a failed connection waits for the new session", async ({ page }) => {
  await page.addInitScript(startupBridge, { mode: "retry" });
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("data-first-failure", "yes");
  await expect(page.locator("#initial-loader")).toBeHidden();
  const online = await page.evaluate(() => Reflect.get(window, "__API").waitSync(3000).catch(() => false));
  expect(online).toBe(true);
});

test("reading all contacts from disk does not block the synced list", async ({ page }) => {
  await page.addInitScript(startupBridge, { mode: "slow-contacts" });
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("data-contacts-started", "yes");
  await expect(page.getByText("Online group")).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("release-contacts")));
  await expect(page.locator("html")).toHaveAttribute("data-requested-contacts", "20002");
});
