import { test, expect } from "@playwright/test";
import {
  getGalleryGridMetrics,
  computeVirtualGridWindow,
} from "../src/components/ChatWindow/input/galleryVirtualGrid.js";

function generateMockGalleryDataset(count = 150) {
  const svgThumb =
    "data:image/svg+xml;utf8," +
    encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" fill="#2b5278"/></svg>',
    );
  const items = [];
  const baseTime = Math.floor(Date.now() / 1000);
  for (let i = 0; i < count; i++) {
    const isVideo = i % 5 === 0;
    items.push({
      path: `/mock/gallery/media_${i}.${isVideo ? "mp4" : "jpg"}`,
      thumb_path: svgThumb,
      name: `media_${i}.${isVideo ? "mp4" : "jpg"}`,
      size: 1024 * (10 + (i % 50)),
      modified: baseTime - i * 60,
      is_video: isVideo,
      mime_type: isVideo ? "video/mp4" : "image/jpeg",
    });
  }
  return items;
}

test.describe("Gallery Virtual Grid", () => {
  test("computes exact virtual window and preserves totalHeight invariant", () => {
    const mobileMetrics = getGalleryGridMetrics(360, 390);
    expect(mobileMetrics.columns).toBe(3);
    expect(mobileMetrics.gap).toBe(2);

    const desktopMetrics = getGalleryGridMetrics(508, 1280);
    expect(desktopMetrics.columns).toBe(5);
    expect(desktopMetrics.gap).toBe(6);

    const totalItems = 150;
    for (const scrollTop of [0, 120, 650, 2400, 5000]) {
      const win = computeVirtualGridWindow({
        totalItems,
        columns: mobileMetrics.columns,
        cellSize: mobileMetrics.cellSize,
        gap: mobileMetrics.gap,
        padding: mobileMetrics.padding,
        scrollTop,
        viewportHeight: 220,
        overscanRows: 2,
      });

      const renderedRows = win.endRow >= win.startRow ? win.endRow - win.startRow + 1 : 0;
      const renderedHeight =
        renderedRows > 0
          ? renderedRows * mobileMetrics.cellSize + (renderedRows - 1) * mobileMetrics.gap
          : 0;
      const reconstructedHeight =
        mobileMetrics.padding * 2 + win.topSpacer + renderedHeight + win.bottomSpacer;

      expect(Math.abs(reconstructedHeight - win.totalHeight)).toBeLessThan(0.01);
      expect(win.startIndex % mobileMetrics.columns).toBe(0);
      expect(win.endIndex - win.startIndex).toBeLessThanOrEqual(30);
    }
  });

  test("virtualizes DOM nodes and paginates smoothly on realistic wheel scroll", async ({ page }) => {
    const pageErrors = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.goto("/");
    await expect(page.locator("#initial-loader")).toBeHidden({ timeout: 10000 });
    await expect(page.locator(".chat-list-inner").first()).toBeVisible();

    const dataset = generateMockGalleryDataset(150);

    await page.evaluate((items) => {
      const origInvoke = window.__TAURI_INTERNALS__.invoke;
      window.__GALLERY_CALLS__ = [];
      window.__TAURI_INTERNALS__.invoke = async (cmd, args = {}) => {
        if (cmd === "get_media_albums") {
          return [
            { id: "all", name: "Все медиа", count: items.length, media_type: "all", cover_path: items[0].thumb_path },
            { id: "photos", name: "Фото", count: items.filter((i) => !i.is_video).length, media_type: "photo", cover_path: items[1].thumb_path },
            { id: "videos", name: "Видео", count: items.filter((i) => i.is_video).length, media_type: "video", cover_path: items[0].thumb_path },
          ];
        }
        if (cmd === "get_recent_media") {
          window.__GALLERY_CALLS__.push({ limit: args.limit, offset: args.offset, albumId: args.albumId });
          const offset = Number(args.offset || 0);
          const limit = Number(args.limit || 36);
          const mediaType = args.mediaType || "all";
          const filtered =
            mediaType === "photo"
              ? items.filter((i) => !i.is_video)
              : mediaType === "video"
                ? items.filter((i) => i.is_video)
                : items;
          return filtered.slice(offset, offset + limit);
        }
        return origInvoke(cmd, args);
      };
    }, dataset);

    await page.locator(".chat-item").first().click();
    await expect(page.locator(".attach-toggle-btn")).toBeVisible();
    await page.locator(".attach-toggle-btn").click();

    const scrollBox = page.locator(".recent-media-scroll");
    const grid = page.locator(".recent-media-grid");
    await expect(grid.locator(".recent-media-cell").first()).toBeVisible({ timeout: 5000 });

    const initialCount = await grid.locator(".recent-media-cell").count();
    expect(initialCount).toBeGreaterThan(0);
    expect(initialCount).toBeLessThanOrEqual(40);

    // Verify all rendered cells have identical 1:1 square dimensions
    const initialSizes = await grid.locator(".recent-media-cell").evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect();
        return { w: Math.round(r.width), h: Math.round(r.height) };
      }),
    );
    for (const sz of initialSizes) {
      expect(Math.abs(sz.w - sz.h)).toBeLessThanOrEqual(1);
      expect(Math.abs(sz.w - initialSizes[0].w)).toBeLessThanOrEqual(1);
    }

    const readScrollMetrics = () =>
      scrollBox.evaluate((el) => {
        const innerGrid = el.querySelector(".recent-media-grid");
        const cells = Array.from(innerGrid.querySelectorAll(".recent-media-cell"));
        return {
          scrollTop: el.scrollTop,
          paddingTop: parseFloat(getComputedStyle(innerGrid).paddingTop || "0"),
          domCount: cells.length,
          renderedTitles: cells.map((c) => c.getAttribute("title") || ""),
          calls: window.__GALLERY_CALLS__,
        };
      });

    const hasSecondPageInDom = (m) =>
      m.scrollTop > 200 &&
      m.paddingTop > 0 &&
      m.calls.some((c) => Number(c?.offset) === 36) &&
      m.renderedTitles.some((t) => {
        const match = t.match(/media_(\d+)\.(jpg|mp4)/);
        return match && Number(match[1]) >= 36;
      });

    // Scroll down with realistic mouse wheel ticks; re-center over scrollBox as the sheet animates/expands
    for (let i = 0; i < 30; i++) {
      const box = await scrollBox.boundingBox();
      expect(box).toBeTruthy();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.wheel(0, 140);
      await page.waitForTimeout(20);
      if (i >= 10 && hasSecondPageInDom(await readScrollMetrics())) {
        break;
      }
    }

    await expect
      .poll(async () => hasSecondPageInDom(await readScrollMetrics()), { timeout: 5000 })
      .toBe(true);

    const afterScroll = await readScrollMetrics();

    expect(afterScroll.scrollTop).toBeGreaterThan(200);
    expect(afterScroll.paddingTop).toBeGreaterThan(0);
    // Virtualization keeps DOM node count bounded even after loading 150 items
    expect(afterScroll.domCount).toBeLessThanOrEqual(45);
    expect(afterScroll.calls.some((c) => Number(c?.offset) === 36)).toBe(true);
    expect(
      afterScroll.renderedTitles.some((t) => {
        const match = t.match(/media_(\d+)\.(jpg|mp4)/);
        return match && Number(match[1]) >= 36;
      }),
    ).toBe(true);
    expect(pageErrors).toEqual([]);
  });
});
