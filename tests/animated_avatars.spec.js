import { test, expect } from "@playwright/test";
import { get } from "svelte/store";
import {
  layerStack,
  hasActiveLayers,
  hasOpaqueOverlay,
  openScreen,
  openSheet,
  openViewer,
  dismissLayer,
  finalizeLayer,
} from "../src/lib/services/layerManager.js";

test.describe("Animated avatars & portal layer media lifecycle", () => {
  test("hasOpaqueOverlay only activates for viewer or non-transparent screen", () => {
    layerStack.set([]);
    expect(get(hasActiveLayers)).toBe(false);
    expect(get(hasOpaqueOverlay)).toBe(false);

    const sheet = openSheet({}, {});
    expect(get(hasActiveLayers)).toBe(true);
    expect(get(hasOpaqueOverlay)).toBe(false);
    dismissLayer(sheet.id);
    finalizeLayer(sheet.id);

    const transparentScreen = openScreen({}, {}, { transparent: true });
    expect(get(hasActiveLayers)).toBe(true);
    expect(get(hasOpaqueOverlay)).toBe(false);
    dismissLayer(transparentScreen.id);
    finalizeLayer(transparentScreen.id);

    const profileScreen = openScreen({}, {});
    expect(get(hasOpaqueOverlay)).toBe(true);
    dismissLayer(profileScreen.id);
    finalizeLayer(profileScreen.id);
    expect(get(hasOpaqueOverlay)).toBe(false);

    const galleryViewer = openViewer({}, {});
    expect(get(hasOpaqueOverlay)).toBe(true);
    dismissLayer(galleryViewer.id);
    finalizeLayer(galleryViewer.id);
    expect(get(hasOpaqueOverlay)).toBe(false);
  });

  test("MediaPool stays unpaused when portal screens/viewers open and replays buffered frames at real timestamps", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("#initial-loader")).toBeHidden({ timeout: 10000 });

    const result = await page.evaluate(async () => {
      const { MediaPool } = await import("/src/lib/services/MediaPool.js");
      const { openScreen, openViewer, dismissLayer, finalizeLayer } = await import("/src/lib/services/layerManager.js");

      // 1. Opening a portal screen or viewer must NOT pause MediaPool
      const screen = openScreen({}, {});
      await new Promise((r) => setTimeout(r, 50));
      const pausedOnScreen = MediaPool.isPaused;

      const viewer = openViewer({}, {});
      await new Promise((r) => setTimeout(r, 50));
      const pausedOnViewer = MediaPool.isPaused;

      dismissLayer(viewer.id);
      finalizeLayer(viewer.id);
      dismissLayer(screen.id);
      finalizeLayer(screen.id);

      // 2. Timestamped buffered playback must preserve duration (no 30fps speed-up)
      const makeBmp = (id) => {
        const c = document.createElement("canvas");
        c.width = 16;
        c.height = 16;
        c.dataset.frameId = String(id);
        return c;
      };

      const drawnFrames = [];
      const consumer = {
        size: 48,
        highRes: false,
        onReady() {},
        onError() {},
        onFrame(frame) {
          drawnFrames.push({
            id: frame?.dataset?.frameId || null,
            t: performance.now(),
          });
        },
        drawStatic() {},
      };

      const key = "https://synthetic.test/api/avatars/speedcheck/media";
      const entry = MediaPool.acquire(key, { src: key, type: "video" }, consumer);
      // Cancel async _load result by populating buffered state directly
      entry.status = "ready";
      entry.resolvedUrl = key;
      entry.frames = [
        { bitmap: makeBmp(0), timeMs: 0 },
        { bitmap: makeBmp(1), timeMs: 400 },
        { bitmap: makeBmp(2), timeMs: 800 },
      ];
      entry.durationMs = 1200;
      entry.bufferedSize = 128;
      entry.isBuffered = true;
      entry.frameIndex = 0;
      entry.playbackStartTime = performance.now();

      MediaPool.setVisible(key, consumer, true);
      await new Promise((r) => setTimeout(r, 260));
      // After ~260ms, frame should still be frame 0 (timeMs=0..399), NOT rushed through 0->1->2 at 30fps!
      const indexAt260ms = entry.frameIndex;

      await new Promise((r) => setTimeout(r, 240));
      // After ~500ms, frame should be frame 1 (timeMs=400..799)
      const indexAt500ms = entry.frameIndex;

      MediaPool.release(key, consumer);
      MediaPool._evict(key);

      return {
        pausedOnScreen,
        pausedOnViewer,
        indexAt260ms,
        indexAt500ms,
      };
    });

    expect(result.pausedOnScreen).toBe(false);
    expect(result.pausedOnViewer).toBe(false);
    expect(result.indexAt260ms).toBe(0);
    expect(result.indexAt500ms).toBe(1);
  });
});
