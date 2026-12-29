import { test, expect } from "@playwright/test";

test("password verification reconnects once before login and preserves the challenge", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("#initial-loader")).toBeHidden({ timeout: 20000 });

  const results = await page.evaluate(async () => {
    const { default: MobileApi } = await import("/src/lib/api/MobileApi.js");
    const session = await import("/src/lib/stores/session.js");
    const device = { deviceId: "test-device" };
    session.set("device", device);
    session.set("connected", false);
    const api = new MobileApi();
    const bridge = window.__TAURI_INTERNALS__;
    const originalInvoke = bridge.invoke;
    const cases = [];
    try {
      for (const failure of ["NotConnected", "ConnectionClosed", "initFailed", "disconnectedAgain"]) {
        const calls = [];
        let checks = 0;
        bridge.invoke = async (command, args, ...rest) => {
          if (command === "init") {
            calls.push([command, args.identity]);
            if (failure === "initFailed") throw { type: "ConnectionFailed", text: "Offline" };
            return {};
          }
          if (command === "check_password") {
            calls.push([command, args.trackId]);
            checks++;
            if (checks === 1 || failure === "disconnectedAgain") {
              const type = failure === "ConnectionClosed" ? failure : "NotConnected";
              throw { type, text: "Disconnected" };
            }
            return { tokenAttrs: { LOGIN: { token: "test-token" } } };
          }
          return originalInvoke(command, args, ...rest);
        };
        api._handleLoginResponse = async payload => ({ success: Boolean(payload?.tokenAttrs?.LOGIN) });
        const response = await api.checkPassword("test-password", "test-track");
        cases.push({ calls, success: response?.success === true, failed: Boolean(response?.error) });
      }
    } finally {
      bridge.invoke = originalInvoke;
    }
    return cases;
  });

  const check = ["check_password", "test-track"];
  const init = ["init", { deviceId: "test-device" }];
  expect(results).toEqual([
    { calls: [check, init, check], success: true, failed: false },
    { calls: [check], success: false, failed: true },
    { calls: [check, init], success: false, failed: true },
    { calls: [check, init, check], success: false, failed: true },
  ]);
});
