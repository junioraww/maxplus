use tauri::{AppHandle, Manager};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

use super::accounts::{check_account_encryption, load_accounts};
use super::storage::{crypto_key, get_crypto_key, Paths, Storage};

static SETTINGS_FILE_LOCK: LazyLock<Mutex<()>> = LazyLock::new(|| Mutex::new(()));
static PLUGIN_KV_FILE_LOCK: LazyLock<Mutex<()>> = LazyLock::new(|| Mutex::new(()));
pub(crate) static STORIES_CACHE_LOCK: LazyLock<Mutex<()>> = LazyLock::new(|| Mutex::new(()));

const GLOBAL_SETTINGS_KEYS: &[&str] = &[
    "theme",
    "language",
    "avatar_settings",
    "avatar_debug",
    "maxplus_custom_uplink",
    "call_recorder",
    "webapp_filter_rules",
    "ui_state",
    "crypto_ui_prefs",
];

const ACCOUNT_SETTINGS_KEYS: &[&str] = &[
    "client_settings",
    "recent_stickers",
    "reaction_emojis",
    "animoji_catalog",
    "recent_emojis",
    "digital_id_device",
    "digital_id_biometry",
    "stego_transports",
    "known_app_ids",
    "complaints",
    "chat_scroll",
];

pub fn global_settings_path(root: &Path) -> PathBuf {
    root.join("data").join("common").join("settings")
}

pub fn load_global_settings_root(root: &Path) -> Value {
    let _guard = SETTINGS_FILE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    Storage::new(None)
        .load(global_settings_path(root))
        .filter(|v| v.is_object())
        .unwrap_or_else(|| json!({}))
}

pub fn update_global_settings_root<F>(root: &Path, f: F) -> Result<(), String>
where
    F: FnOnce(&mut serde_json::Map<String, Value>),
{
    let _guard = SETTINGS_FILE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let path = global_settings_path(root);
    let storage = Storage::new(None);
    let mut obj = storage
        .load(&path)
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();
    f(&mut obj);
    storage.save(&path, &Value::Object(obj))
}

pub fn load_account_settings_root(root: &Path, account: u64) -> Value {
    let _guard = SETTINGS_FILE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let path = Paths::from_root(root, account).account_settings();
    let key = get_crypto_key(account);
    Storage::new(key)
        .load(path)
        .filter(|v| v.is_object())
        .unwrap_or_else(|| json!({}))
}

pub fn update_account_settings_root<F>(
    root: &Path,
    account: u64,
    key: Option<[u8; 32]>,
    f: F,
) -> Result<(), String>
where
    F: FnOnce(&mut serde_json::Map<String, Value>),
{
    let _guard = SETTINGS_FILE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let path = Paths::from_root(root, account).account_settings();
    let storage = Storage::new(key);
    let mut obj = storage
        .load(&path)
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();
    f(&mut obj);
    storage.save(&path, &Value::Object(obj))
}

fn load_legacy_common_key(root: &Path, store: &str) -> Option<Value> {
    let common = root.join("data").join("common");
    let storage = Storage::new(None);
    match store {
        "theme" | "avatar_settings" | "avatar_debug" | "maxplus_custom_uplink" => {
            storage.load(common.join(store))
        }
        "language" => storage
            .load(common.join("client_settings"))
            .and_then(|v| v.get("language").cloned()),
        "client_settings" => {
            let mut val = storage.load(common.join("client_settings"))?;
            if let Some(map) = val.as_object_mut() {
                map.remove("androidBackgroundNotifications");
                map.remove("language");
            }
            Some(val)
        }
        _ => None,
    }
}

fn common_store_path(app: &AppHandle, store: &str, acc: u64) -> Result<PathBuf, String> {
    let app_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    match store {
        "device" => Ok(app_dir.join("data").join("device")),
        "dictionary" => Ok(app_dir.join("data").join("dictionary")),
        "credits_cache" => Ok(app_dir.join("data").join("common").join("credits_cache")),
        "plugin_meta" => Ok(app_dir.join("data").join("common").join("plugin_meta")),
        "plugin_settings" => Ok(app_dir.join("data").join("common").join("plugin_settings")),
        "app_version_tracker" => Ok(app_dir.join("data").join("common").join("app_version_tracker")),
        "stories_cache" => {
            if acc > 0 {
                Ok(Paths::new(app, acc).root.join("stories_cache"))
            } else {
                Ok(app_dir.join("data").join("common").join("stories_cache"))
            }
        }
        "camouflage" => Ok(app_dir.join("data").join("common").join("camouflage")),
        "safe_avatar_map" => Ok(app_dir.join("data").join("common").join("safe_avatar_map")),
        "chat_backgrounds" => Ok(app_dir.join("data").join("common").join("chat_backgrounds")),
        "chat_drafts" => {
            if acc > 0 {
                Ok(Paths::new(app, acc).root.join("drafts"))
            } else {
                Ok(app_dir.join("data").join("common").join("chat_drafts"))
            }
        }
        _ => Err(format!("Unknown common store: {store}")),
    }
}

#[tauri::command]
pub async fn common_store_load(
    app: AppHandle,
    store: String,
) -> Result<Option<Value>, String> {
    let pre_acc = load_accounts(&app).get("current").and_then(|x| x.as_u64()).unwrap_or(0);
    let pre_path = if !GLOBAL_SETTINGS_KEYS.contains(&store.as_str())
        && !ACCOUNT_SETTINGS_KEYS.contains(&store.as_str())
    {
        Some(common_store_path(&app, &store, pre_acc)?)
    } else {
        None
    };
    tokio::task::spawn_blocking(move || {
        let app_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
        if GLOBAL_SETTINGS_KEYS.contains(&store.as_str()) {
            let root_val = load_global_settings_root(&app_dir);
            if let Some(v) = root_val.get(&store) {
                return Ok(Some(v.clone()));
            }
            return Ok(load_legacy_common_key(&app_dir, &store));
        }

        if ACCOUNT_SETTINGS_KEYS.contains(&store.as_str()) {
            if pre_acc > 0 {
                if let Ok(key) = check_account_encryption(&app, pre_acc) {
                    let acc_path = Paths::from_root(&app_dir, pre_acc).account_settings();
                    let _guard = SETTINGS_FILE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
                    if let Some(acc_val) = Storage::new(key).load(acc_path) {
                        if let Some(v) = acc_val.get(&store) {
                            return Ok(Some(v.clone()));
                        }
                    }
                } else {
                    return Ok(None);
                }
            }
            let global_val = load_global_settings_root(&app_dir);
            if let Some(v) = global_val.get(&store) {
                return Ok(Some(v.clone()));
            }
            return Ok(load_legacy_common_key(&app_dir, &store));
        }

        let path = pre_path.ok_or_else(|| format!("Unknown common store: {store}"))?;
        let key = if (store == "chat_drafts" || store == "stories_cache") && pre_acc > 0 {
            crypto_key(&app, pre_acc)
        } else {
            None
        };
        let _stories_guard = if store == "stories_cache" {
            Some(STORIES_CACHE_LOCK.lock().unwrap_or_else(|e| e.into_inner()))
        } else {
            None
        };
        Ok(Storage::new(key).load(&path))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn common_store_save(
    app: AppHandle,
    store: String,
    data: Value,
    account_id: Option<u64>,
) -> Result<(), String> {
    let pre_acc = match account_id {
        Some(id) => id,
        None => load_accounts(&app).get("current").and_then(|x| x.as_u64()).unwrap_or(0),
    };
    if store == "stories_cache" && pre_acc == 0 {
        return Ok(());
    }
    let pre_path = if !GLOBAL_SETTINGS_KEYS.contains(&store.as_str())
        && !ACCOUNT_SETTINGS_KEYS.contains(&store.as_str())
    {
        Some(common_store_path(&app, &store, pre_acc)?)
    } else {
        None
    };
    tokio::task::spawn_blocking(move || {
        let app_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
        if GLOBAL_SETTINGS_KEYS.contains(&store.as_str()) {
            return update_global_settings_root(&app_dir, |obj| {
                obj.insert(store.clone(), data);
            });
        }

        if ACCOUNT_SETTINGS_KEYS.contains(&store.as_str()) {
            if pre_acc > 0 {
                let key = check_account_encryption(&app, pre_acc)?;
                return update_account_settings_root(&app_dir, pre_acc, key, |obj| {
                    obj.insert(store.clone(), data);
                });
            }
            return update_global_settings_root(&app_dir, |obj| {
                obj.insert(store.clone(), data);
            });
        }

        let path = pre_path.ok_or_else(|| format!("Unknown common store: {store}"))?;
        let key = if (store == "chat_drafts" || store == "stories_cache") && pre_acc > 0 {
            crypto_key(&app, pre_acc)
        } else {
            None
        };
        let _stories_guard = if store == "stories_cache" {
            Some(STORIES_CACHE_LOCK.lock().unwrap_or_else(|e| e.into_inner()))
        } else {
            None
        };
        Storage::new(key).save(&path, &data)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn get_webapp_path_and_storage(app: &AppHandle, account: Option<u64>, bot_id: &str) -> (PathBuf, Storage) {
    let acc_id = account.unwrap_or_else(|| {
        let store = load_accounts(app);
        store.get("current").and_then(|x| x.as_u64()).unwrap_or(0)
    });

    if acc_id > 0 {
        let paths = Paths::new(app, acc_id);
        let key = crypto_key(app, acc_id);
        (paths.webapp(bot_id), Storage::new(key))
    } else {
        let safe_name: String = bot_id
            .chars()
            .filter(|c| c.is_alphanumeric() || *c == '_' || *c == '-')
            .collect();
        let name = if safe_name.is_empty() {
            "default".to_string()
        } else {
            safe_name
        };
        let root = app.path().app_data_dir().unwrap().join("data").join("common").join("webapps");
        (root.join(name), Storage::new(None))
    }
}

#[tauri::command]
pub async fn webapp_storage_save_key(
    app: AppHandle,
    account: Option<u64>,
    bot_id: String,
    is_secure: bool,
    key: String,
    value: Option<String>,
) -> Result<bool, String> {
    tokio::task::spawn_blocking(move || {
        if key.is_empty() {
            return Ok(false);
        }
        let (path, storage) = get_webapp_path_and_storage(&app, account, &bot_id);
        let mut data = storage.load(&path).unwrap_or_else(|| json!({}));
        let scope_name = if is_secure { "sec" } else { "dev" };

        let obj = data.as_object_mut().ok_or_else(|| "Invalid store format".to_string())?;
        let scope_val = obj.entry(scope_name).or_insert_with(|| json!({}));
        let scope_obj = scope_val.as_object_mut().ok_or_else(|| "Invalid scope format".to_string())?;

        match value {
            Some(val) => {
                if !scope_obj.contains_key(&key) && scope_obj.len() >= 500 {
                    return Ok(false);
                }
                scope_obj.insert(key, Value::String(val));
            }
            None => {
                scope_obj.remove(&key);
            }
        }

        storage.save(&path, &data)?;
        Ok(true)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn webapp_storage_get_key(
    app: AppHandle,
    account: Option<u64>,
    bot_id: String,
    is_secure: bool,
    key: String,
) -> Result<Option<String>, String> {
    tokio::task::spawn_blocking(move || {
        let (path, storage) = get_webapp_path_and_storage(&app, account, &bot_id);
        let data = match storage.load(&path) {
            Some(d) => d,
            None => return Ok(None),
        };
        let scope_name = if is_secure { "sec" } else { "dev" };
        let val = data.get(scope_name)
            .and_then(|s| s.get(&key))
            .and_then(|v| {
                if let Some(s) = v.as_str() {
                    Some(s.to_string())
                } else if !v.is_null() {
                    Some(v.to_string())
                } else {
                    None
                }
            });
        Ok(val)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn webapp_storage_clear(
    app: AppHandle,
    account: Option<u64>,
    bot_id: String,
    is_secure: bool,
) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let (path, storage) = get_webapp_path_and_storage(&app, account, &bot_id);
        let mut data = storage.load(&path).unwrap_or_else(|| json!({}));
        let scope_name = if is_secure { "sec" } else { "dev" };
        if let Some(obj) = data.as_object_mut() {
            obj.insert(scope_name.to_string(), json!({}));
            storage.save(&path, &data)?;
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn webapp_storage_get_keys(
    app: AppHandle,
    account: Option<u64>,
    bot_id: String,
    is_secure: bool,
) -> Result<Vec<String>, String> {
    tokio::task::spawn_blocking(move || {
        let (path, storage) = get_webapp_path_and_storage(&app, account, &bot_id);
        let data = match storage.load(&path) {
            Some(d) => d,
            None => return Ok(Vec::new()),
        };
        let scope_name = if is_secure { "sec" } else { "dev" };
        let keys = data.get(scope_name)
            .and_then(|s| s.as_object())
            .map(|obj| obj.keys().cloned().collect())
            .unwrap_or_default();
        Ok(keys)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn webapp_biometry_get(
    app: AppHandle,
    account: Option<u64>,
    bot_id: String,
) -> Result<Value, String> {
    tokio::task::spawn_blocking(move || {
        let (path, storage) = get_webapp_path_and_storage(&app, account, &bot_id);
        let data = storage.load(&path).unwrap_or_else(|| json!({}));
        let bio = data.get("biometry").cloned().unwrap_or_else(|| json!({}));
        Ok(bio)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn webapp_biometry_set(
    app: AppHandle,
    account: Option<u64>,
    bot_id: String,
    biometry: Value,
) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let (path, storage) = get_webapp_path_and_storage(&app, account, &bot_id);
        let mut data = storage.load(&path).unwrap_or_else(|| json!({}));
        if let Some(obj) = data.as_object_mut() {
            obj.insert("biometry".to_string(), biometry);
            storage.save(&path, &data)?;
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

pub enum PluginKvScope {
    Global,
    Account(u64),
    Vault(u64, Option<[u8; 32]>),
}

fn sanitize_plugin_id(plugin_id: &str) -> String {
    let safe_id: String = plugin_id
        .chars()
        .filter(|c| c.is_alphanumeric() || *c == '.' || *c == '_' || *c == '-')
        .collect();
    if safe_id.is_empty() {
        "default".to_string()
    } else {
        safe_id
    }
}

fn encode_plugin_id_hex(plugin_id: &str) -> String {
    plugin_id
        .as_bytes()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn plugin_kv_target(
    root: &std::path::Path,
    scope: PluginKvScope,
    plugin_id: &str,
) -> (PathBuf, Option<[u8; 32]>) {
    let name = sanitize_plugin_id(plugin_id);
    match scope {
        PluginKvScope::Global => (
            root.join("data").join("common").join("plugins").join(name),
            None,
        ),
        PluginKvScope::Account(acc_id) => (
            Paths::from_root(root, acc_id)
                .root
                .join("plugin_storage")
                .join(encode_plugin_id_hex(plugin_id)),
            None,
        ),
        PluginKvScope::Vault(acc_id, enc_key) => (
            Paths::from_root(root, acc_id)
                .root
                .join("plugin_vault")
                .join(name),
            enc_key,
        ),
    }
}

pub fn load_plugin_meta_at(root: &std::path::Path) -> Option<Value> {
    let path = root.join("data").join("common").join("plugin_meta");
    Storage::new(None).load(&path)
}

pub fn plugin_kv_get_at(
    root: &std::path::Path,
    scope: PluginKvScope,
    plugin_id: &str,
    key: &str,
) -> Result<Option<String>, String> {
    let (path, enc_key) = plugin_kv_target(root, scope, plugin_id);
    let Some(data) = Storage::new(enc_key).load(&path) else {
        return Ok(None);
    };
    Ok(data.get(key).and_then(|v| {
        v.as_str()
            .map(String::from)
            .or_else(|| (!v.is_null()).then(|| v.to_string()))
    }))
}

fn acquire_plugin_kv_file_lock(path: &std::path::Path) -> Result<std::fs::File, String> {
    let parent = path
        .parent()
        .ok_or_else(|| "Invalid plugin storage path".to_string())?;
    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let lock_dir = parent.join(".locks");
    std::fs::create_dir_all(&lock_dir).map_err(|e| e.to_string())?;
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "Invalid plugin storage filename".to_string())?;
    let lock_path = lock_dir.join(format!("{file_name}.lock"));
    let file = std::fs::OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .truncate(false)
        .open(&lock_path)
        .map_err(|e| e.to_string())?;
    file.lock().map_err(|e| e.to_string())?;
    Ok(file)
}

pub fn plugin_kv_set_at(
    root: &std::path::Path,
    scope: PluginKvScope,
    plugin_id: &str,
    key: &str,
    value: Option<String>,
) -> Result<(), String> {
    let (path, enc_key) = plugin_kv_target(root, scope, plugin_id);
    let storage = Storage::new(enc_key);
    let _guard = PLUGIN_KV_FILE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _file_lock = acquire_plugin_kv_file_lock(&path)?;
    let mut data = storage.load(&path).unwrap_or_else(|| json!({}));
    let obj = data
        .as_object_mut()
        .ok_or_else(|| "Invalid store format".to_string())?;
    match value {
        Some(val) => {
            if !obj.contains_key(key) && obj.len() >= 1000 {
                return Err("Storage limit reached".to_string());
            }
            obj.insert(key.to_string(), Value::String(val));
        }
        None => {
            obj.remove(key);
        }
    }
    storage.save(&path, &data)
}

pub fn plugin_kv_get_all_at(
    root: &std::path::Path,
    scope: PluginKvScope,
    plugin_id: &str,
) -> Result<Value, String> {
    let (path, enc_key) = plugin_kv_target(root, scope, plugin_id);
    Ok(Storage::new(enc_key).load(&path).unwrap_or_else(|| json!({})))
}

fn plugin_kv_clear_at(
    root: &std::path::Path,
    scope: PluginKvScope,
    plugin_id: &str,
) -> Result<(), String> {
    let (path, _) = plugin_kv_target(root, scope, plugin_id);
    let _guard = PLUGIN_KV_FILE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _file_lock = acquire_plugin_kv_file_lock(&path)?;
    if path.exists() {
        std::fs::remove_file(&path).map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn app_root_and_scope(app: &AppHandle, per_account: bool) -> Result<(PathBuf, PluginKvScope), String> {
    let root = app.path().app_data_dir().map_err(|e| e.to_string())?;
    if !per_account {
        return Ok((root, PluginKvScope::Global));
    }
    let acc_id = load_accounts(app)
        .get("current")
        .and_then(|x| x.as_u64())
        .ok_or_else(|| "No active account".to_string())?;
    Ok((root, PluginKvScope::Account(acc_id)))
}

#[tauri::command]
pub async fn plugin_storage_set(
    app: AppHandle,
    plugin_id: String,
    key: String,
    value: Option<String>,
) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let (root, scope) = app_root_and_scope(&app, false)?;
        plugin_kv_set_at(&root, scope, &plugin_id, &key, value)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn plugin_storage_get(
    app: AppHandle,
    plugin_id: String,
    key: String,
) -> Result<Option<String>, String> {
    tokio::task::spawn_blocking(move || {
        let (root, scope) = app_root_and_scope(&app, false)?;
        plugin_kv_get_at(&root, scope, &plugin_id, &key)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn plugin_storage_get_all(
    app: AppHandle,
    plugin_id: String,
) -> Result<Value, String> {
    tokio::task::spawn_blocking(move || {
        let (root, scope) = app_root_and_scope(&app, false)?;
        plugin_kv_get_all_at(&root, scope, &plugin_id)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn plugin_storage_clear(
    app: AppHandle,
    plugin_id: String,
) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let (root, scope) = app_root_and_scope(&app, false)?;
        plugin_kv_clear_at(&root, scope, &plugin_id)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn plugin_account_storage_set(
    app: AppHandle,
    plugin_id: String,
    key: String,
    value: Option<String>,
) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let (root, scope) = app_root_and_scope(&app, true)?;
        plugin_kv_set_at(&root, scope, &plugin_id, &key, value)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn plugin_account_storage_get(
    app: AppHandle,
    plugin_id: String,
    key: String,
) -> Result<Option<String>, String> {
    tokio::task::spawn_blocking(move || {
        let (root, scope) = app_root_and_scope(&app, true)?;
        plugin_kv_get_at(&root, scope, &plugin_id, &key)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn plugin_account_storage_get_all(
    app: AppHandle,
    plugin_id: String,
) -> Result<Value, String> {
    tokio::task::spawn_blocking(move || {
        let (root, scope) = app_root_and_scope(&app, true)?;
        plugin_kv_get_all_at(&root, scope, &plugin_id)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn plugin_account_storage_clear(
    app: AppHandle,
    plugin_id: String,
) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let (root, scope) = app_root_and_scope(&app, true)?;
        plugin_kv_clear_at(&root, scope, &plugin_id)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn plugin_vault_path_and_storage(app: &AppHandle, plugin_id: &str) -> Result<(PathBuf, Storage), String> {
    let acc_id = load_accounts(app)
        .get("current")
        .and_then(|x| x.as_u64())
        .ok_or_else(|| "No active account".to_string())?;

    let key = check_account_encryption(app, acc_id)?;
    let safe_id: String = plugin_id
        .chars()
        .filter(|c| c.is_alphanumeric() || *c == '.' || *c == '_' || *c == '-')
        .collect();
    let name = if safe_id.is_empty() { "default" } else { &safe_id };
    let path = Paths::new(app, acc_id).root.join("plugin_vault").join(name);
    Ok((path, Storage::new(key)))
}

#[tauri::command]
pub async fn plugin_vault_set(
    app: AppHandle,
    plugin_id: String,
    key: String,
    value: Option<String>,
) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let (path, storage) = plugin_vault_path_and_storage(&app, &plugin_id)?;
        let mut data = storage.load(&path).unwrap_or_else(|| json!({}));
        let obj = data.as_object_mut().ok_or_else(|| "Invalid vault format".to_string())?;
        match value {
            Some(val) => {
                if !obj.contains_key(&key) && obj.len() >= 1000 {
                    return Err("Vault limit reached".to_string());
                }
                obj.insert(key, Value::String(val));
            }
            None => {
                obj.remove(&key);
            }
        }
        storage.save(&path, &data)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn plugin_vault_get(
    app: AppHandle,
    plugin_id: String,
    key: String,
) -> Result<Option<String>, String> {
    tokio::task::spawn_blocking(move || {
        let (path, storage) = plugin_vault_path_and_storage(&app, &plugin_id)?;
        let data = match storage.load(&path) {
            Some(d) => d,
            None => return Ok(None),
        };
        let val = data.get(&key).and_then(|v| {
            if let Some(s) = v.as_str() {
                Some(s.to_string())
            } else if !v.is_null() {
                Some(v.to_string())
            } else {
                None
            }
        });
        Ok(val)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn plugin_vault_list_keys(
    app: AppHandle,
    plugin_id: String,
) -> Result<Vec<String>, String> {
    tokio::task::spawn_blocking(move || {
        let (path, storage) = plugin_vault_path_and_storage(&app, &plugin_id)?;
        let data = match storage.load(&path) {
            Some(d) => d,
            None => return Ok(Vec::new()),
        };
        let keys = data
            .as_object()
            .map(|o| o.keys().cloned().collect())
            .unwrap_or_default();
        Ok(keys)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn plugin_vault_clear(
    app: AppHandle,
    plugin_id: String,
) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let (path, _) = plugin_vault_path_and_storage(&app, &plugin_id)?;
        if path.exists() {
            std::fs::remove_file(&path).map_err(|e| e.to_string())?;
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

fn chat_wallpapers_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("data")
        .join("common")
        .join("chat_wallpapers");
    if !dir.exists() {
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    }
    Ok(dir)
}

#[tauri::command]
pub async fn chat_wallpaper_save_image(
    app: AppHandle,
    account: i64,
    chat_key: String,
    kind: String,
    base64_data: String,
) -> Result<String, String> {
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    tokio::task::spawn_blocking(move || {
        let dir = chat_wallpapers_dir(&app)?;
        let safe_chat: String = chat_key
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
            .take(48)
            .collect();
        let safe_chat = if safe_chat.is_empty() { "global".to_string() } else { safe_chat };
        let safe_kind = match kind.as_str() {
            "orig" => "orig",
            "blur" => "blur",
            _ => return Err("Invalid wallpaper image kind".to_string()),
        };

        let raw_b64 = base64_data
            .split_once("base64,")
            .map(|(_, b)| b)
            .unwrap_or(&base64_data)
            .trim();
        if raw_b64.len() > 16 * 1024 * 1024 {
            return Err("Wallpaper image too large".to_string());
        }
        let bytes = STANDARD.decode(raw_b64).map_err(|e| e.to_string())?;
        if bytes.len() > 12 * 1024 * 1024 {
            return Err("Wallpaper image exceeds 12MB limit".to_string());
        }

        let ext = if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
            "webp"
        } else if bytes.starts_with(&[0x89, b'P', b'N', b'G']) {
            "png"
        } else {
            "jpg"
        };
        let ts = chrono::Utc::now().timestamp_millis();
        let filename = format!("{}_{}_{}_{}.{}", account, safe_chat, ts, safe_kind, ext);
        let target = dir.join(filename);
        std::fs::write(&target, &bytes).map_err(|e| e.to_string())?;
        Ok(target.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn chat_wallpaper_delete_file(
    app: AppHandle,
    path: String,
) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let dir = chat_wallpapers_dir(&app)?;
        let canon_dir = std::fs::canonicalize(&dir).unwrap_or(dir);
        let p = PathBuf::from(&path);
        if !p.exists() {
            return Ok(());
        }
        let canon_target = std::fs::canonicalize(&p).map_err(|e| e.to_string())?;
        if !canon_target.starts_with(&canon_dir) {
            return Err("Refusing to delete file outside chat_wallpapers".to_string());
        }
        std::fs::remove_file(&canon_target).map_err(|e| e.to_string())?;
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn chat_wallpaper_read_base64(
    app: AppHandle,
    path: String,
) -> Result<String, String> {
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    tokio::task::spawn_blocking(move || {
        let dir = chat_wallpapers_dir(&app)?;
        let canon_dir = std::fs::canonicalize(&dir).unwrap_or(dir);
        let p = PathBuf::from(&path);
        let canon_target = std::fs::canonicalize(&p).map_err(|e| e.to_string())?;
        if !canon_target.starts_with(&canon_dir) {
            return Err("Access denied outside chat_wallpapers".to_string());
        }
        let bytes = std::fs::read(&canon_target).map_err(|e| e.to_string())?;
        let mime = if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
            "image/webp"
        } else if bytes.starts_with(&[0x89, b'P', b'N', b'G']) {
            "image/png"
        } else {
            "image/jpeg"
        };
        Ok(format!("data:{};base64,{}", mime, STANDARD.encode(&bytes)))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn chat_wallpaper_motion_start() -> Result<bool, String> {
    #[cfg(target_os = "android")]
    {
        if let Some(vm) = crate::notifications::GLOBAL_JVM.get() {
            let res = vm.attach_current_thread(|env| -> Result<bool, jni::errors::Error> {
                if let Some(cls) = crate::notifications::GLOBAL_MAIN_ACTIVITY_CLASS.get() {
                    env.call_static_method(cls, jni::jni_str!("startWallpaperMotion"), jni::jni_sig!("()Z"), &[])?.z()
                } else {
                    let cls = env.find_class(jni::jni_str!("me/junioraww/max/MainActivity"))?;
                    env.call_static_method(cls, jni::jni_str!("startWallpaperMotion"), jni::jni_sig!("()Z"), &[])?.z()
                }
            });
            return Ok(res.unwrap_or(false));
        }
        Ok(false)
    }
    #[cfg(not(target_os = "android"))]
    {
        Ok(false)
    }
}

#[tauri::command]
pub async fn chat_wallpaper_motion_stop() -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        if let Some(vm) = crate::notifications::GLOBAL_JVM.get() {
            let _ = vm.attach_current_thread(|env| -> Result<(), jni::errors::Error> {
                if let Some(cls) = crate::notifications::GLOBAL_MAIN_ACTIVITY_CLASS.get() {
                    env.call_static_method(cls, jni::jni_str!("stopWallpaperMotion"), jni::jni_sig!("()V"), &[])?;
                } else {
                    let cls = env.find_class(jni::jni_str!("me/junioraww/max/MainActivity"))?;
                    env.call_static_method(cls, jni::jni_str!("stopWallpaperMotion"), jni::jni_sig!("()V"), &[])?;
                }
                Ok(())
            });
        }
    }
    Ok(())
}

#[cfg(target_os = "android")]
#[no_mangle]
pub extern "system" fn Java_me_junioraww_max_MainActivity_nativeOnWallpaperTilt<'local>(
    _env: jni::EnvUnowned<'local>,
    _cls: jni::objects::JObject<'local>,
    x: f32,
    y: f32,
) {
    use tauri::Emitter;
    if let Some(app) = crate::notifications::GLOBAL_APP_HANDLE.get() {
        let _ = app.emit("wallpaper-tilt", serde_json::json!({ "x": x, "y": y }));
    }
}
