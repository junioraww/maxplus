// Keep the browser shim's local data and events, but exercise MobileApi.
/** @param {{ mode: string, delay?: number }} options */
export function startupBridge({ mode, delay = 0 }) {
  Object.defineProperty(window, "__TAURI_INTERNALS__", {
    configurable: true,
    set(bridge) {
      Object.defineProperty(window, "__TAURI_INTERNALS__", { value: bridge, configurable: true });
      bridge.isMock = false;
      const original = bridge.invoke;
      /** @param {string} cmd @param {any} args */
      bridge.invoke = async (cmd, args) => {
        const state = document.documentElement.dataset;
        if (cmd === "current_account_meta" || cmd === "account_get") {
          if (mode === "broken" && cmd === "current_account_meta") throw Error("Read failed");
          const account = await original(cmd, args);
          if (mode === "locked") return { ...account, encryption: { type: "pin-1" }, unlocked: false };
          return { ...account, meta: { device: { deviceId: "test" } } };
        }
        if (cmd === "load_chats") {
          state.cacheRead = "yes";
          if (mode === "slow-contacts") return [];
          if (mode === "late") await new Promise(resolve => window.addEventListener("release-cache", resolve, { once: true }));
          const chats = await original(cmd, args);
          state.cacheReturned = "yes";
          return [...chats, { ...chats[1], id: 99, status: "LEFT", title: "Removed chat" }];
        }
        if (cmd === "get_contacts" && mode === "slow-contacts") {
          state.contactsStarted = "yes";
          await new Promise(resolve => window.addEventListener("release-contacts", resolve, { once: true }));
          return [];
        }
        if (cmd === "fetch_contacts" && mode === "slow-contacts") {
          state.requestedContacts = args.userIds.join(",");
          return { contacts: [{ id: 20002, name: "Missing peer" }] };
        }
        if (cmd === "attach_ui_session") {
          if (mode === "retry" && !state.attaching) {
            state.attaching = "failed";
            state.firstFailure = "yes";
            return { error: "Offline" };
          }
          state.attaching = "yes";
          if (mode === "hold") {
            await new Promise(resolve => window.addEventListener("release-session", resolve, { once: true }));
          }
          if (delay) await new Promise(resolve => setTimeout(resolve, delay));
          const chats = await original("load_chats", { account: args.accountId });
          const online = [{ ...chats[1], title: "Online group" }];
          if (mode === "slow-contacts") online.push(chats[0]);
          return { snapshot: { chats: online, contacts: [] } };
        }
        return original(cmd, args);
      };
    },
  });
}
