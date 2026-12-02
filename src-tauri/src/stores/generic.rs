use tauri::{AppHandle, Manager};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

use super::accounts::{check_account_encryption, load_accounts};
use super::storage::{crypto_key, get_crypto_key, Paths, Storage};

static SETTINGS_FILE_LOCK: LazyLock<Mutex<()>> = LazyLock::new(|| Mutex::new(()));

const GLOBAL_SETTINGS_KEYS: &[&str] = &[
    "theme",
    "language",
    "avatar_settings",
    "avatar_debug",
    "maxplus_custom_uplink",
    "call_recorder",
    "webapp_filter_rules",
    "ui_state",
];

const ACCOUNT_SETTINGS_KEYS: &[&str] = &[
    "client_settings",
    "recent_stickers",
    "reaction_emojis",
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

fn common_store_path(app: &AppHandle, store: &str) -> Result<PathBuf, String> {
    let app_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    match store {
        "device" => Ok(app_dir.join("data").join("device")),
        "dictionary" => Ok(app_dir.join("data").join("dictionary")),
        "credits_cache" => Ok(app_dir.join("data").join("common").join("credits_cache")),
        "plugin_meta" => Ok(app_dir.join("data").join("common").join("plugin_meta")),
        "plugin_settings" => Ok(app_dir.join("data").join("common").join("plugin_settings")),
        "app_version_tracker" => Ok(app_dir.join("data").join("common").join("app_version_tracker")),
        "stories_cache" => Ok(app_dir.join("data").join("common").join("stories_cache")),
        "camouflage" => Ok(app_dir.join("data").join("common").join("camouflage")),
        "safe_avatar_map" => Ok(app_dir.join("data").join("common").join("safe_avatar_map")),
        "chat_drafts" => {
            let acc = load_accounts(app).get("current").and_then(|x| x.as_u64()).unwrap_or(0);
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
            let acc = load_accounts(&app).get("current").and_then(|x| x.as_u64()).unwrap_or(0);
            if acc > 0 {
                if let Ok(key) = check_account_encryption(&app, acc) {
                    let acc_path = Paths::from_root(&app_dir, acc).account_settings();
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

        let path = common_store_path(&app, &store)?;
        let key = if store == "chat_drafts" {
            let acc = load_accounts(&app).get("current").and_then(|x| x.as_u64()).unwrap_or(0);
            if acc > 0 { crypto_key(&app, acc) } else { None }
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
) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let app_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
        if GLOBAL_SETTINGS_KEYS.contains(&store.as_str()) {
            return update_global_settings_root(&app_dir, |obj| {
                obj.insert(store.clone(), data);
            });
        }

        if ACCOUNT_SETTINGS_KEYS.contains(&store.as_str()) {
            let acc = load_accounts(&app).get("current").and_then(|x| x.as_u64()).unwrap_or(0);
            if acc > 0 {
                let key = check_account_encryption(&app, acc)?;
                return update_account_settings_root(&app_dir, acc, key, |obj| {
                    obj.insert(store.clone(), data);
                });
            }
            return update_global_settings_root(&app_dir, |obj| {
                obj.insert(store.clone(), data);
            });
        }

        let path = common_store_path(&app, &store)?;
        let key = if store == "chat_drafts" {
            let acc = load_accounts(&app).get("current").and_then(|x| x.as_u64()).unwrap_or(0);
            if acc > 0 { crypto_key(&app, acc) } else { None }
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

fn plugin_path(app: &AppHandle, plugin_id: &str) -> Result<PathBuf, String> {
    let safe_id: String = plugin_id
        .chars()
        .filter(|c| c.is_alphanumeric() || *c == '.' || *c == '_' || *c == '-')
        .collect();
    let name = if safe_id.is_empty() { "default" } else { &safe_id };
    Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join("data").join("common").join("plugins").join(name))
}

#[tauri::command]
pub async fn plugin_storage_set(
    app: AppHandle,
    plugin_id: String,
    key: String,
    value: Option<String>,
) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let path = plugin_path(&app, &plugin_id)?;
        let storage = Storage::new(None);
        let mut data = storage.load(&path).unwrap_or_else(|| json!({}));
        let obj = data.as_object_mut().ok_or_else(|| "Invalid store format".to_string())?;
        match value {
            Some(val) => {
                if !obj.contains_key(&key) && obj.len() >= 1000 {
                    return Err("Storage limit reached".to_string());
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
pub async fn plugin_storage_get(
    app: AppHandle,
    plugin_id: String,
    key: String,
) -> Result<Option<String>, String> {
    tokio::task::spawn_blocking(move || {
        let path = plugin_path(&app, &plugin_id)?;
        let storage = Storage::new(None);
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
pub async fn plugin_storage_get_all(
    app: AppHandle,
    plugin_id: String,
) -> Result<Value, String> {
    tokio::task::spawn_blocking(move || {
        let path = plugin_path(&app, &plugin_id)?;
        let storage = Storage::new(None);
        Ok(storage.load(&path).unwrap_or_else(|| json!({})))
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
        let path = plugin_path(&app, &plugin_id)?;
        if path.exists() {
            std::fs::remove_file(&path).map_err(|e| e.to_string())?;
        }
        Ok(())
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
