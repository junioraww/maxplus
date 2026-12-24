import { test, expect } from "@playwright/test";
import {
  computeAdaptiveMetrics,
  resolveLeftDragState,
  resolveRailDragWidth,
  MIN_LEFT_COL_WIDTH,
  MAX_LEFT_COL_WIDTH,
  MIN_MAIN_COL_WIDTH,
  COMPACT_LEFT_COL_WIDTH,
  DEFAULT_FOLDERS_RAIL_WIDTH,
  MIN_FOLDERS_RAIL_WIDTH,
  MAX_FOLDERS_RAIL_WIDTH,
} from "../src/lib/stores/adaptiveLayoutMath.js";

test.describe("Adaptive Layout Math", () => {
  test("computes phone, tablet, and desktop breakpoints accurately", () => {
    const phone = computeAdaptiveMetrics(375);
    expect(phone.deviceTier).toBe("mobile");
    expect(phone.isSplitMode).toBe(false);
    expect(phone.showFoldersRail).toBe(false);

    const narrowEdge = computeAdaptiveMetrics(639);
    expect(narrowEdge.deviceTier).toBe("mobile");
    expect(narrowEdge.isSplitMode).toBe(false);

    const narrowTablet = computeAdaptiveMetrics(680);
    expect(narrowTablet.deviceTier).toBe("tablet");
    expect(narrowTablet.isSplitMode).toBe(true);
    expect(narrowTablet.showFoldersRail).toBe(false);
    expect(narrowTablet.leftColumnWidth).toBeGreaterThanOrEqual(MIN_LEFT_COL_WIDTH);
    expect(narrowTablet.chatColumnWidth).toBeGreaterThanOrEqual(MIN_MAIN_COL_WIDTH);

    const tablet = computeAdaptiveMetrics(768);
    expect(tablet.deviceTier).toBe("tablet");
    expect(tablet.isSplitMode).toBe(true);
    expect(tablet.showFoldersRail).toBe(true);
    expect(tablet.foldersRailWidth).toBe(DEFAULT_FOLDERS_RAIL_WIDTH);
    expect(tablet.leftColumnWidth).toBeGreaterThanOrEqual(MIN_LEFT_COL_WIDTH);
    expect(tablet.chatColumnWidth).toBeGreaterThanOrEqual(MIN_MAIN_COL_WIDTH);

    const desktop = computeAdaptiveMetrics(1280);
    expect(desktop.deviceTier).toBe("desktop");
    expect(desktop.isSplitMode).toBe(true);
    expect(desktop.showFoldersRail).toBe(true);
    expect(desktop.foldersRailWidth).toBe(DEFAULT_FOLDERS_RAIL_WIDTH);
    expect(desktop.leftColumnWidth).toBeLessThanOrEqual(MAX_LEFT_COL_WIDTH);

    const widescreen = computeAdaptiveMetrics(1920, { leftRatio: 260 / (1920 - 72) });
    expect(widescreen.leftColumnWidth).toBe(260);
    const uhd = computeAdaptiveMetrics(3840, { leftRatio: 260 / (3840 - 72) });
    expect(uhd.leftColumnWidth).toBe(260);
  });

  test("resolves left column compact collapse and rail clamping", () => {
    const collapsed = resolveLeftDragState(110, 1200, false);
    expect(collapsed.isCompact).toBe(true);
    expect(collapsed.width).toBe(COMPACT_LEFT_COL_WIDTH);

    const stayCompact = resolveLeftDragState(145, 1200, true);
    expect(stayCompact.isCompact).toBe(true);
    expect(stayCompact.width).toBe(COMPACT_LEFT_COL_WIDTH);

    const expanded = resolveLeftDragState(200, 1200, true);
    expect(expanded.isCompact).toBe(false);
    expect(expanded.width).toBe(MIN_LEFT_COL_WIDTH);

    const clampedMax = resolveLeftDragState(900, 1200, false);
    expect(clampedMax.isCompact).toBe(false);
    expect(clampedMax.width).toBe(MAX_LEFT_COL_WIDTH);

    expect(resolveRailDragWidth(20, 1280)).toBe(MIN_FOLDERS_RAIL_WIDTH);
    expect(resolveRailDragWidth(300, 1280)).toBe(MAX_FOLDERS_RAIL_WIDTH);
    expect(resolveRailDragWidth(150, 720)).toBe(80);
  });
});

test.describe("Adaptive Multi-Column Desktop Mode", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("renders Telegram-style 3-pane layout, switches chats/folders, and supports column resizing", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "Desktop split interaction runs on desktop browser context");
    const pageErrors = [];
    page.on("pageerror", (err) => pageErrors.push(err?.message || String(err)));

    await page.goto("/");
    await expect(page.locator("#initial-loader")).toBeHidden({ timeout: 10000 });

    const rail = page.locator(".folders-rail");
    const leftCol = page.locator(".left-column");
    const chatSlot = page.locator(".chat-slot");
    const emptySlot = page.locator(".empty-chat-slot");
    const allFolderPage = page.locator(".folder-page").nth(0);
    const groupsFolderPage = page.locator(".folder-page").nth(2);

    await expect(rail).toBeVisible();
    await expect(leftCol).toBeVisible();
    await expect(chatSlot).toBeVisible();
    await expect(emptySlot).toBeVisible();
    await expect(page.locator(".panel-container")).toHaveCount(0);
    await expect(page.locator(".folders-track.split-static")).toBeVisible();

    const railBox = await rail.boundingBox();
    const leftBox = await leftCol.boundingBox();
    const slotBox = await chatSlot.boundingBox();

    expect(Math.round(railBox.width)).toBe(72);
    expect(leftBox.x).toBeGreaterThanOrEqual(71);
    expect(leftBox.width).toBeGreaterThanOrEqual(260);
    expect(slotBox.x).toBeGreaterThanOrEqual(leftBox.x + leftBox.width - 2);
    expect(slotBox.width).toBeGreaterThanOrEqual(380);

    await page.screenshot({ path: testInfo.outputPath("desktop_empty_split.png") });

    await page.locator(".rail-folder-btn", { hasText: "Группы" }).click();
    await expect(page.locator(".folders-rail .rail-folder-btn.active")).toContainText("Группы");
    await expect(groupsFolderPage).toHaveClass(/active-folder-page/);
    await expect(groupsFolderPage.locator(".chat-item")).toHaveCount(0);
    const trackTransform = await page.locator(".folders-track.split-static").evaluate(
      (el) => getComputedStyle(el).transform
    );
    expect(trackTransform).toBe("none");

    await page.locator(".rail-folder-btn", { hasText: "Все" }).click();
    await expect(allFolderPage).toHaveClass(/active-folder-page/);
    await expect(allFolderPage.locator(".chat-item")).toHaveCount(2);

    await allFolderPage.locator(".chat-item").first().click();
    await expect(page.locator(".chat-slot .chat-window")).toBeVisible();
    await expect(page.locator("#scroll .message-wrapper").first()).toBeVisible();
    await expect(emptySlot).toBeHidden();
    await expect(allFolderPage.locator(".chat-item.active-chat")).toHaveCount(1);

    const chatWinBox = await page.locator(".chat-slot .chat-window").boundingBox();
    expect(chatWinBox.x).toBeGreaterThanOrEqual(leftBox.x + leftBox.width - 2);
    expect(chatWinBox.width).toBeGreaterThanOrEqual(380);

    await page.screenshot({ path: testInfo.outputPath("desktop_chat_split.png") });

    await allFolderPage.locator(".chat-item").nth(1).click();
    await expect(page.locator(".chat-topbar .title")).toHaveText("Synthetic Group Chat");
    await expect(page.locator(".chat-slot .chat-window")).toHaveCount(1);
    await expect(page.locator("#scroll .message-wrapper").first()).toBeVisible();

    const leftResizer = page.locator(".left-resizer");
    const resizerBox = await leftResizer.boundingBox();
    const startX = resizerBox.x + resizerBox.width / 2;
    const startY = resizerBox.y + resizerBox.height / 2;

    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX + 120, startY, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(100);

    const widenedLeftBox = await leftCol.boundingBox();
    expect(widenedLeftBox.width).toBeGreaterThan(leftBox.width + 80);

    const widenedResizerBox = await leftResizer.boundingBox();
    const wStartX = widenedResizerBox.x + widenedResizerBox.width / 2;
    await page.mouse.move(wStartX, startY);
    await page.mouse.down();
    await page.mouse.move(120, startY, { steps: 10 });
    await page.mouse.up();
    await page.waitForTimeout(120);

    const compactLeftBox = await leftCol.boundingBox();
    expect(Math.round(compactLeftBox.width)).toBe(COMPACT_LEFT_COL_WIDTH);
    await expect(allFolderPage.locator(".chat-item.compact").first()).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("desktop_compact_left.png") });

    await leftResizer.dblclick();
    await page.waitForTimeout(100);
    const resetLeftBox = await leftCol.boundingBox();
    expect(resetLeftBox.width).toBeGreaterThanOrEqual(MIN_LEFT_COL_WIDTH);

    const railResizer = page.locator(".rail-resizer");
    const railResizerBox = await railResizer.boundingBox();
    const rx = railResizerBox.x + railResizerBox.width / 2;
    const ry = railResizerBox.y + railResizerBox.height / 2;
    await page.mouse.move(rx, ry);
    await page.mouse.down();
    await page.mouse.move(rx + 68, ry, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(100);

    const widenedRailBox = await rail.boundingBox();
    expect(widenedRailBox.width).toBeGreaterThanOrEqual(120);
    await expect(page.locator(".folders-rail.row-mode")).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("desktop_wide_rail.png") });

    await railResizer.dblclick();
    await page.waitForTimeout(100);
    const resetRailBox = await rail.boundingBox();
    expect(Math.round(resetRailBox.width)).toBe(DEFAULT_FOLDERS_RAIL_WIDTH);

    await page.locator(".rail-menu-btn").click();
    const drawerContainer = page.locator(".portal-layer-drawer-container.drawer-left");
    const drawer = drawerContainer.locator(".navigation-drawer");
    await expect(drawer).toBeVisible();
    await expect.poll(async () => Math.round((await drawer.boundingBox())?.x ?? -999)).toBe(0);
    await page.screenshot({ path: testInfo.outputPath("desktop_drawer.png") });

    await drawer.locator(".drawer-nav-item[data-nav-id='calls']").click();
    await expect(drawer).toBeHidden();
    await page.locator(".rail-folder-btn", { hasText: "Все" }).click();
    await expect(allFolderPage.locator(".chat-item").first()).toBeVisible();

    await page.locator(".rail-menu-btn").click();
    await expect(drawer).toBeVisible();
    await drawer.getByRole("button", { name: "Настроить меню" }).click();
    await expect(drawer.locator(".drawer-nav-list.editing")).toBeVisible();
    await drawer.getByRole("button", { name: "Добавить" }).click();
    await expect(page.locator(".catalog-list")).toBeVisible();
    await page.locator(".catalog-item", { hasText: "Контакты" }).click();
    await expect(page.locator(".catalog-list")).toBeHidden();
    await expect(drawer.locator(".drawer-nav-item[data-nav-id='contacts']")).toBeVisible();

    const contactsItem = drawer.locator(".drawer-nav-item[data-nav-id='contacts']");
    const callsItem = drawer.locator(".drawer-nav-item[data-nav-id='calls']");
    const cBox = await contactsItem.boundingBox();
    const targetBox = await callsItem.boundingBox();
    await page.mouse.move(cBox.x + 20, cBox.y + cBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(cBox.x + 20, targetBox.y + 4, { steps: 12 });
    await page.mouse.up();
    await page.waitForTimeout(200);

    const reorderedIds = await drawer.locator(".drawer-nav-item").evaluateAll(
      (els) => els.map((el) => el.getAttribute("data-nav-id"))
    );
    expect(reorderedIds).toContain("contacts");
    expect(reorderedIds.indexOf("contacts")).toBeLessThan(reorderedIds.length - 1);
    await page.screenshot({ path: testInfo.outputPath("desktop_drawer_edit.png") });
    await drawer.getByRole("button", { name: "Готово" }).click();

    await drawer.locator(".drawer-utility-btn", { hasText: "Колонки и вид" }).click();
    await expect(page.locator(".portal-layer-dropout-container .layout-quick-menu")).toBeVisible();
    await page.locator(".layout-quick-menu .menu-item", { hasText: "Компактный (62 px)" }).click();
    await page.waitForTimeout(100);
    await drawer.getByRole("button", { name: "Закрыть меню" }).click();
    await expect(drawer).toBeHidden();

    const compactItemBox = await allFolderPage.locator(".chat-item").first().boundingBox();
    expect(Math.round(compactItemBox.height)).toBeLessThanOrEqual(66);

    await page.locator(".rail-menu-btn").click();
    await expect(drawer).toBeVisible();
    await drawer.locator(".drawer-utility-btn", { hasText: "Колонки и вид" }).click();
    await page.locator(".layout-quick-menu .menu-item", { hasText: "Вкладки сверху" }).click();
    await drawer.getByRole("button", { name: "Закрыть меню" }).click();
    await page.waitForTimeout(120);
    await expect(rail).toBeHidden();
    await expect(page.locator(".tabs-container")).toBeVisible();
    await expect(page.locator(".header-menu-btn")).toBeVisible();

    await page.locator(".header-menu-btn").click();
    await expect(drawer).toBeVisible();
    await drawer.locator(".drawer-utility-btn", { hasText: "Колонки и вид" }).click();
    await page.locator(".layout-quick-menu .menu-item", { hasText: "Боковая панель" }).click();
    await drawer.getByRole("button", { name: "Закрыть меню" }).click();
    await page.waitForTimeout(120);
    await expect(rail).toBeVisible();

    expect(pageErrors).toEqual([]);
  });
});

test.describe("Adaptive Tablet Mode", () => {
  test("renders 3-pane split on 768x1024 tablet without overflow", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "Viewport resize tests run on desktop project");
    await page.setViewportSize({ width: 768, height: 1024 });
    await page.goto("/");
    await expect(page.locator("#initial-loader")).toBeHidden({ timeout: 10000 });

    await expect(page.locator(".folders-rail")).toBeVisible();
    await expect(page.locator(".left-column")).toBeVisible();
    await expect(page.locator(".empty-chat-slot")).toBeVisible();
    await expect(page.locator(".panel-container")).toHaveCount(0);

    await page.locator(".folder-page").first().locator(".chat-item").first().click();
    await expect(page.locator(".chat-slot .chat-window")).toBeVisible();
    await expect(page.locator("#scroll .message-wrapper").first()).toBeVisible();

    const overflow = await page.evaluate(() => ({
      scrollW: document.documentElement.scrollWidth,
      innerW: window.innerWidth,
    }));
    expect(overflow.scrollW).toBeLessThanOrEqual(overflow.innerW);

    const slotBox = await page.locator(".chat-slot").boundingBox();
    expect(slotBox.width).toBeGreaterThanOrEqual(380);

    await page.screenshot({ path: testInfo.outputPath("tablet_768x1024.png") });
  });

  test("renders 2-pane split with top folder tabs on narrow 680x900 tablet", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "Viewport resize tests run on desktop project");
    await page.setViewportSize({ width: 680, height: 900 });
    await page.goto("/");
    await expect(page.locator("#initial-loader")).toBeHidden({ timeout: 10000 });

    await expect(page.locator(".folders-rail")).toBeHidden();
    await expect(page.locator(".tabs-container")).toBeVisible();
    await expect(page.locator(".header-menu-btn")).toBeVisible();
    await expect(page.locator(".panel-container")).toHaveCount(0);
    await expect(page.locator(".left-column")).toBeVisible();
    await expect(page.locator(".empty-chat-slot")).toBeVisible();

    await page.locator(".folder-page").first().locator(".chat-item").first().click();
    await expect(page.locator(".chat-slot .chat-window")).toBeVisible();
    await expect(page.locator("#scroll .message-wrapper").first()).toBeVisible();

    const leftBox = await page.locator(".left-column").boundingBox();
    const slotBox = await page.locator(".chat-slot").boundingBox();
    expect(leftBox.width).toBeGreaterThanOrEqual(260);
    expect(slotBox.width).toBeGreaterThanOrEqual(380);

    await page.screenshot({ path: testInfo.outputPath("tablet_680x900.png") });
  });
});

test.describe("Adaptive Phone Mode & Dynamic Resize", () => {
  test("preserves MAX-decompiled single-column view on 375x667 phone", async ({ page }, testInfo) => {
    if (testInfo.project.name === "desktop") {
      await page.setViewportSize({ width: 375, height: 667 });
    }
    await page.goto("/");
    await expect(page.locator("#initial-loader")).toBeHidden({ timeout: 10000 });

    await expect(page.locator(".folders-rail")).toBeHidden();
    await expect(page.locator(".column-resizer")).toHaveCount(0);
    await expect(page.locator(".empty-chat-slot")).toHaveCount(0);
    await expect(page.locator(".tabs-container")).toBeVisible();
    await expect(page.locator(".panel-container")).toBeVisible();

    await page.screenshot({ path: testInfo.outputPath("phone_list_375x667.png") });

    await page.locator(".folder-page").first().locator(".chat-item").first().click();
    const chatWin = page.locator(".chat-window");
    await expect(chatWin).toBeVisible();
    await expect(page.locator("#scroll .message-wrapper").first()).toBeVisible();
    const box = await chatWin.boundingBox();
    expect(Math.round(box.x)).toBe(0);
    expect(Math.round(box.width)).toBe(375);

    await page.screenshot({ path: testInfo.outputPath("phone_chat_375x667.png") });
  });

  test("handles live window resizing across desktop, tablet, and phone without losing state or lagging", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "Dynamic resize test runs on desktop browser context");
    const pageErrors = [];
    page.on("pageerror", (err) => pageErrors.push(err?.message || String(err)));

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/");
    await expect(page.locator("#initial-loader")).toBeHidden({ timeout: 10000 });

    await page.locator(".folder-page").first().locator(".chat-item").first().click();
    await expect(page.locator("#scroll")).toBeVisible();

    const input = page.locator('textarea[placeholder="Сообщение"]');
    await input.fill("Draft preserved across resizes");

    const widths = [
      { width: 1024, height: 768, split: true, rail: true },
      { width: 768, height: 1024, split: true, rail: true },
      { width: 660, height: 900, split: true, rail: false },
      { width: 520, height: 800, split: false, rail: false },
      { width: 375, height: 667, split: false, rail: false },
      { width: 768, height: 1024, split: true, rail: true },
      { width: 1280, height: 800, split: true, rail: true },
    ];

    for (const step of widths) {
      await page.setViewportSize({ width: step.width, height: step.height });
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

      if (step.split) {
        await expect(page.locator(".container.split-mode")).toBeVisible();
        await expect(page.locator(".panel-container")).toHaveCount(0);
      } else {
        await expect(page.locator(".container.split-mode")).toHaveCount(0);
        await expect(page.locator(".panel-container")).toBeVisible();
      }

      if (step.rail) {
        await expect(page.locator(".folders-rail")).toBeVisible();
      } else {
        await expect(page.locator(".folders-rail")).toHaveCount(0);
      }

      await expect(input).toHaveValue("Draft preserved across resizes");

      const overflow = await page.evaluate(() => ({
        scrollW: document.documentElement.scrollWidth,
        innerW: window.innerWidth,
      }));
      expect(overflow.scrollW).toBeLessThanOrEqual(overflow.innerW);
    }

    expect(pageErrors).toEqual([]);
  });
});
