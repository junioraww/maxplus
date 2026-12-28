import { access } from "node:fs/promises";
import { join } from "node:path";
import { firefox } from "@playwright/test";
import { preview } from "vite";
function startupBridge({ delay }) {
  Object.defineProperty(window, "__TAURI_INTERNALS__", {
    configurable: true,
    set(bridge) {
      Object.defineProperty(window, "__TAURI_INTERNALS__", { value: bridge, configurable: true });
      bridge.isMock = false;
      const original = bridge.invoke;
      bridge.invoke = async (cmd, args) => {
        if (cmd === "current_account_meta" || cmd === "account_get") {
          const account = await original(cmd, args);
          return { ...account, meta: { device: { deviceId: "test" } } };
        }
        if (cmd === "attach_ui_session") {
          if (delay) await new Promise(resolve => setTimeout(resolve, delay));
          const chats = await original("load_chats", { account: args.accountId });
          return { snapshot: { chats: [{ ...chats[1], title: "Online group" }], contacts: [] } };
        }
        return original(cmd, args);
      };
    },
  });
}

// Each run starts with a new HTTP cache and the same synthetic account.
async function measure(browser, url, delay) {
  const page = await browser.newPage({ viewport: { width: 375, height: 667 } });
  try {
    await page.addInitScript(startupBridge, { delay });
    await page.addInitScript(() => {
      function check() {
        if (document.querySelector(".chat-item") && !document.querySelector("#initial-loader")) {
          performance.mark("chats-visible");
          return;
        }
        requestAnimationFrame(check);
      }
      requestAnimationFrame(check);
    });
    await page.goto(url);
    await page.waitForFunction(() => performance.getEntriesByName("chats-visible").length > 0,
      undefined, { timeout: 10000 });
    return await page.evaluate(() => Math.round(performance.getEntriesByName("chats-visible")[0].startTime));
  } finally {
    await page.close();
  }
}

const browser = await firefox.launch();
try {
  for (const outDir of process.argv.length > 2 ? process.argv.slice(2) : ["build"]) {
    await access(join(outDir, "index.html"));
    const server = await preview({
      configFile: false,
      build: { outDir },
      preview: { host: "127.0.0.1", port: 0 },
      logLevel: "error",
    });
    try {
      const url = server.resolvedUrls.local[0];
      for (const delay of [0, 1200]) {
        const samples = [];
        for (let i = 0; i < 7; i++) samples.push(await measure(browser, url, delay));
        samples.sort((a, b) => a - b);
        console.log(outDir, { delay, medianMs: samples[3], samples });
      }
    } finally {
      await server.close();
    }
  }
} finally {
  await browser.close();
}
