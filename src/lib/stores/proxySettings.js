import { writable, get } from "svelte/store";
import { invoke } from "@tauri-apps/api/core";
import { showAlert } from "$lib/utils/alert";

export const DEFAULT_BYPASS_HOSTS = [
  "maxplus.dev",
  "*.maxplus.dev",
  "localhost",
  "127.0.0.1",
];

export function sanitizeBypassHosts(hosts) {
  let list = Array.isArray(hosts) ? hosts.map(h => String(h).trim()).filter(Boolean) : [];
  if (list.length === 0) {
    list = [...DEFAULT_BYPASS_HOSTS];
  }
  if (!list.some(h => h.toLowerCase() === "localhost")) {
    list.push("localhost");
  }
  if (!list.some(h => h.toLowerCase() === "127.0.0.1")) {
    list.push("127.0.0.1");
  }
  return list;
}

export function protocolToType(proto) {
  if (proto === "socks5") return "socks5";
  if (proto === "httpconnect" || proto === "http") return "http";
  return "none";
}

function normalizeSummary(summary) {
  const proxy_type = protocolToType(summary?.protocol);
  return {
    active: Boolean(summary?.active),
    proxy_type,
    host: summary?.host || "",
    port: Number(summary?.port) || 1080,
    bypass_hosts: sanitizeBypassHosts(summary?.bypass_hosts),
  };
}

const defaultSummary = {
  active: false,
  proxy_type: "none",
  host: "",
  port: 1080,
  bypass_hosts: [...DEFAULT_BYPASS_HOSTS],
};

const defaultSettings = {
  scope: "account",
  account_id: null,
  mode: "inherit",
  proxy_type: "none",
  host: "",
  port: 1080,
  username: "",
  password: "",
  bypass_hosts: [...DEFAULT_BYPASS_HOSTS],
  vpn_bypass_enabled: false,
  proxy_webapps: true,
  proxy_calls: true,
  global_proxy: { ...defaultSummary },
  effective: { ...defaultSummary },
};

export const proxyConfig = writable({ ...defaultSettings });
export const proxyLoading = writable(false);
export const vpnStatus = writable({
  is_vpn: false,
  server_detected: false,
  local_detected: false,
  vpn_bypass_supported: false,
  vpn_bypass_active: false,
});
export const vpnWarningDismissed = writable(false);

export async function loadProxyConfig(scope = null, accountId = null) {
  try {
    proxyLoading.set(true);
    const args = {};
    if (scope) args.scope = scope;
    if (accountId != null) args.accountId = accountId;
    const settings = await invoke("fetch_proxy_config", args);
    if (settings && typeof settings === "object") {
      const normalized = {
        scope: settings.scope || (settings.account_id ? "account" : "global"),
        account_id: settings.account_id ?? null,
        mode: settings.mode || "inherit",
        proxy_type: settings.proxy_type || protocolToType(settings.protocol),
        host: settings.host || "",
        port: Number(settings.port) || 1080,
        username: settings.username || "",
        password: settings.password || "",
        bypass_hosts: sanitizeBypassHosts(settings.bypass_hosts),
        vpn_bypass_enabled: Boolean(settings.vpn_bypass_enabled),
        proxy_webapps: settings.proxy_webapps !== false,
        proxy_calls: settings.proxy_calls !== false,
        global_proxy: normalizeSummary(settings.global_proxy),
        effective: normalizeSummary(settings.effective),
      };
      proxyConfig.set(normalized);
      return normalized;
    }
  } catch (e) {
    console.error(e);
  } finally {
    proxyLoading.set(false);
  }
  return get(proxyConfig);
}

export async function saveProxyConfig(newSettings) {
  try {
    proxyLoading.set(true);
    const scope = newSettings.scope || "account";
    const mode =
      scope === "global"
        ? (newSettings.proxy_type && newSettings.proxy_type !== "none" ? "custom" : "direct")
        : (newSettings.mode || "inherit");

    const effectiveType =
      mode === "custom" ? (newSettings.proxy_type || "none") : "none";

    const payload = {
      scope,
      account_id: newSettings.account_id ?? null,
      mode,
      proxy_type: effectiveType,
      host: (newSettings.host || "").trim(),
      port: Number(newSettings.port) || 1080,
      username: newSettings.username ? newSettings.username.trim() : null,
      password: newSettings.password ? newSettings.password : null,
      bypass_hosts: sanitizeBypassHosts(newSettings.bypass_hosts),
      vpn_bypass_enabled:
        typeof newSettings.vpn_bypass_enabled === "boolean"
          ? newSettings.vpn_bypass_enabled
          : undefined,
      proxy_webapps:
        typeof newSettings.proxy_webapps === "boolean"
          ? newSettings.proxy_webapps
          : undefined,
      proxy_calls:
        typeof newSettings.proxy_calls === "boolean"
          ? newSettings.proxy_calls
          : undefined,
    };
    await invoke("update_proxy_config", { settings: payload });
    await loadProxyConfig(scope, newSettings.account_id ?? null);
    await checkVpn();
    showAlert("Настройки прокси сохранены", "Изменения применены, соединения переподключены");
  } catch (e) {
    showAlert("Ошибка сохранения прокси", e?.message || String(e));
    throw e;
  } finally {
    proxyLoading.set(false);
  }
}

export async function testProxy(settings) {
  try {
    const payload = {
      mode: settings.mode || "custom",
      proxy_type: settings.proxy_type || "none",
      host: (settings.host || "").trim(),
      port: Number(settings.port) || 1080,
      username: settings.username ? settings.username.trim() : null,
      password: settings.password ? settings.password : null,
      bypass_hosts: sanitizeBypassHosts(settings.bypass_hosts),
    };
    return await invoke("ping_proxy_endpoint", { settings: payload });
  } catch (e) {
    return { success: false, error: e?.message || String(e) };
  }
}

export async function checkVpn() {
  try {
    const res = await invoke("query_vpn_condition");
    if (res && typeof res === "object") {
      vpnStatus.set(res);
      return res;
    }
  } catch (e) {
    console.error(e);
  }
  return get(vpnStatus);
}

export async function toggleVpnBypass(enabled) {
  try {
    const ok = await invoke("switch_vpn_bypass", { enabled: Boolean(enabled) });
    proxyConfig.update(c => ({ ...c, vpn_bypass_enabled: Boolean(enabled) }));
    await checkVpn();
    return ok;
  } catch (e) {
    showAlert("Ошибка переключения обхода VPN", e?.message || String(e));
    throw e;
  }
}
