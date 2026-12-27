import { invoke } from "@tauri-apps/api/core";

export const addAccount = (token, device) => invoke("accounts_add", { token, device });
export const saveDataEntry = (id, file, value) => invoke("data_save", { id, file, value });
export const getAccounts = () => invoke("accounts_get");
export const loadAccount = async () => {
  const current = await invoke("current_get");
  if (!current) return null;
  const accounts = await invoke("accounts_get");
  const acc = Array.isArray(accounts) ? accounts.find(x => x.id === current) : null;
  return acc ? { id: acc.id, encryption: acc.encryption } : null;
};
export const getCurrentAccount = () => invoke("current_account_meta");
export const getAccount = id => invoke("account_get", { id });
export const setCurrentAccount = async (id) => {
  const res = await invoke("current_set", { id });
  await Promise.all([
    import("$lib/stores/animoji").then((m) => m.reloadAnimojiStore?.(id)),
    import("$lib/stores/reactions").then((m) => m.reloadReactionsStore?.(id)),
  ]).catch(() => {});
  return res;
};
export const init = () => invoke("accounts_init");
export const getAccountMeta = id => invoke("account_get", { id });
export const setAccountMeta = (id, key, value) => invoke("account_set_meta", { id: Number(id), key, value });
export const getAccountContact = id => invoke("account_contact", { id });
export const setAccountContact = (id, data) => invoke("account_contact", { id, data });
export const removeAccount = id => invoke("account_delete", { id: Number(id) });
export const removeAccountByUserId = async uid => {
  if (!uid) return;
  const accounts = await invoke("accounts_get");
  if (!Array.isArray(accounts)) return;
  for (const entry of accounts) {
    if (entry.id === uid) {
      return invoke("account_delete", { id: Number(entry.id) });
    }
    const acc = await invoke("account_get", { id: entry.id });
    if (acc?.contact?.id === uid || acc?.id === uid) {
      return invoke("account_delete", { id: Number(entry.id) });
    }
  }
};
export const setEncryption = (account, key, enabled, preview = null) => invoke("set_encryption", { account, key, enabled, preview });
export const setHardwareEncryption = (account, key, enabled, preview = null) => invoke("set_hardware_encryption", { account, key, enabled, preview });
export const setAccountPreview = (id, preview) => invoke("account_set_preview", { id: Number(id), preview });
export const generateHardwareKey = () => invoke("generate_hardware_key");
export const decryptHardware = (account, key) => invoke("decrypt_account_hardware", { account, key });
export const getDatabaseFilesCount = account => invoke("get_database_files_count", { account });
export const decrypt = (account, key) => invoke("decrypt_account", { account, key });
export const getDevice = () => invoke("common_store_load", { store: "device" });
export const saveDevice = device => invoke("common_store_save", { store: "device", data: device });
export const updateAccountToken = (id, token) => invoke("account_update_token", { id: Number(id), token });
