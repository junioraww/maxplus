use tauri::AppHandle;
use serde_json::{json, Map, Value};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, LazyLock, Mutex, RwLock},
};

use super::storage::{crypto_key, Paths, Storage};

pub static CHAT_SETTINGS_CACHE: LazyLock<RwLock<HashMap<(u64, i64), Value>>> =
    LazyLock::new(|| RwLock::new(HashMap::new()));

static CHAT_LOCKS: LazyLock<Mutex<HashMap<(u64, i64), Arc<Mutex<()>>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

static CHAT_INFO_LOCKS: LazyLock<Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

pub fn with_chat_info_lock<T>(path: &Path, f: impl FnOnce() -> T) -> T {
    let lock = {
        let mut map = CHAT_INFO_LOCKS.lock().unwrap_or_else(|e| e.into_inner());
        map.entry(path.to_path_buf())
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    };
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    f()
}

pub fn extract_ddu_from_value(val: &Value) -> Option<Value> {
    val.get("dontDisturbUntil")
        .filter(|v| !v.is_null())
        .or_else(|| val.pointer("/settings/dontDisturbUntil").filter(|v| !v.is_null()))
        .or_else(|| val.pointer("/chatSettings/dontDisturbUntil").filter(|v| !v.is_null()))
        .or_else(|| val.pointer("/options/sound/dontDisturbUntil").filter(|v| !v.is_null()))
        .or_else(|| val.pointer("/options/dontDisturbUntil").filter(|v| !v.is_null()))
        .cloned()
}

pub fn normalize_ddu_i64(val: &Value) -> Option<i64> {
    let raw = val
        .as_i64()
        .or_else(|| val.as_str().and_then(|s| s.trim().parse::<i64>().ok()))?;
    if raw > 0 && raw < 1_000_000_000_000 {
        Some(raw.saturating_mul(1000))
    } else {
        Some(raw)
    }
}

pub fn is_ddu_muted(val: &Value, now_ms: i64) -> bool {
    let Some(ts) = normalize_ddu_i64(val) else {
        return false;
    };
    ts == -1 || (ts > 0 && ts > now_ms)
}

pub fn resolve_chat_muted(
    chat_info: Option<&Value>,
    chat_cfg: Option<&Value>,
    now_ms: i64,
) -> bool {
    if let Some(ddu) = chat_info.and_then(extract_ddu_from_value) {
        return is_ddu_muted(&ddu, now_ms);
    }
    if let Some(ddu) = chat_cfg.and_then(extract_ddu_from_value) {
        return is_ddu_muted(&ddu, now_ms);
    }
    false
}

pub fn load_chat_configs_at(paths: &Paths, key: Option<[u8; 32]>) -> Map<String, Value> {
    let path = paths.chat_configs();
    with_chat_info_lock(&path, || {
        Storage::new(key)
            .load(&path)
            .and_then(|v| v.as_object().cloned())
            .unwrap_or_default()
    })
}

pub fn upsert_chat_configs_at(
    paths: &Paths,
    key: Option<[u8; 32]>,
    chats_cfg: &Map<String, Value>,
    replace: bool,
) -> Result<(), String> {
    let path = paths.chat_configs();
    with_chat_info_lock(&path, || {
        let storage = Storage::new(key);
        let mut current = if replace {
            Map::new()
        } else {
            storage
                .load(&path)
                .and_then(|v| v.as_object().cloned())
                .unwrap_or_default()
        };
        for (cid, cfg_val) in chats_cfg {
            let Some(src_obj) = cfg_val.as_object() else {
                continue;
            };
            let incoming_ddu = extract_ddu_from_value(cfg_val);
            let entry = current.entry(cid.clone()).or_insert_with(|| json!({}));
            if !entry.is_object() {
                *entry = json!({});
            }
            if let Some(dst_obj) = entry.as_object_mut() {
                for (k, v) in src_obj {
                    dst_obj.insert(k.clone(), v.clone());
                }
                if let Some(ddu) = incoming_ddu {
                    dst_obj.insert("dontDisturbUntil".to_string(), ddu);
                }
            }
        }
        storage.save(&path, &Value::Object(current))
    })
}

pub fn enrich_chats_with_configs(
    paths: &Paths,
    key: Option<[u8; 32]>,
    chats: Vec<Value>,
) -> Vec<Value> {
    let configs = load_chat_configs_at(paths, key);
    if configs.is_empty() {
        return chats;
    }
    chats
        .into_iter()
        .map(|mut chat| {
            let cid = chat.get("id").and_then(|v| {
                v.as_str()
                    .map(str::to_string)
                    .or_else(|| v.as_i64().map(|n| n.to_string()))
                    .or_else(|| v.as_u64().map(|n| n.to_string()))
            });
            if let Some(id) = cid {
                if let Some(cfg) = configs.get(&id) {
                    if let Some(ddu) = extract_ddu_from_value(cfg) {
                        if let Some(obj) = chat.as_object_mut() {
                            obj.insert("dontDisturbUntil".to_string(), ddu);
                        }
                    }
                }
            }
            chat
        })
        .collect()
}

pub fn with_chat_settings_lock<T>(account: u64, chat_id: i64, f: impl FnOnce() -> T) -> T {
    let lock = {
        let mut map = CHAT_LOCKS.lock().unwrap();
        map.entry((account, chat_id))
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    };
    let _guard = lock.lock().unwrap();
    f()
}

pub fn archive_session_into_keys(
    session: &serde_json::Map<String, Value>,
    target: &mut Value,
    until_ts: i64,
) {
    let Some(secret) = session.get("shared_secret").and_then(|s| s.as_str()) else {
        return;
    };
    if secret.is_empty() {
        return;
    }
    if !target.get("keys").map_or(false, |k| k.is_object()) {
        target["keys"] = json!({ "current": null, "keys": [], "messages": [] });
    }
    if !target["keys"].get("keys").map_or(false, |k| k.is_array()) {
        target["keys"]["keys"] = json!([]);
    }
    let Some(arr) = target["keys"]["keys"].as_array_mut() else {
        return;
    };
    let existing_msg_keys = session.get("msg_keys").and_then(|m| m.as_object());
    let role_val = session.get("role").cloned().unwrap_or(json!(0));
    let fp_val = session.get("fingerprint").cloned().unwrap_or(json!(""));
    let from_val = session.get("established_at").cloned().unwrap_or(json!(0));

    let mut target_idx = arr
        .iter()
        .position(|item| item.get("shared_secret").and_then(|s| s.as_str()) == Some(secret));
    if target_idx.is_none() {
        arr.push(json!({
            "shared_secret": secret,
            "fingerprint": fp_val,
            "role": role_val,
            "message_from": from_val,
            "message_until": until_ts,
            "msg_keys": {},
        }));
        target_idx = Some(arr.len() - 1);
    }
    if let Some(obj) = arr[target_idx.unwrap()].as_object_mut() {
        obj.insert("message_until".into(), json!(until_ts));
        obj.entry("role").or_insert(role_val);
        if let Some(mk_map) = existing_msg_keys {
            let dst = obj.entry("msg_keys").or_insert_with(|| json!({}));
            if !dst.is_object() {
                *dst = json!({});
            }
            if let Some(dst_obj) = dst.as_object_mut() {
                for (k, v) in mk_map {
                    dst_obj.insert(k.clone(), v.clone());
                }
            }
        }
    }
}

pub fn save_chat_settings_raw_locked(
    app: &AppHandle,
    account: u64,
    chat_id: i64,
    data: &Value,
) -> Result<(), String> {
    let key = crypto_key(app, account);
    Storage::new(key).save_direct(Paths::new(app, account).settings(chat_id), data)?;
    if let Ok(mut guard) = CHAT_SETTINGS_CACHE.write() {
        guard.insert((account, chat_id), data.clone());
    }
    Ok(())
}

#[tauri::command]
pub async fn get_contact(
    app: AppHandle,
    state: tauri::State<'_, crate::state::AppState>,
    account: u64,
    contact_id: u64,
) -> Result<Option<Value>, String> {
    let app_clone = app.clone();
    let (local, is_locked) = tokio::task::spawn_blocking(move || {
        let key = match crate::stores::accounts::check_account_encryption(&app_clone, account) {
            Ok(k) => k,
            Err(_) => return (None, true),
        };
        let storage = Storage::new(key.clone());
        if let Some(val) = storage.load(Paths::new(&app_clone, account).contact(contact_id)) {
            return (Some(val), false);
        }
        (storage.load(Paths::new(&app_clone, account).chat(contact_id as i64).join("info")), false)
    })
    .await
    .map_err(|e| e.to_string())?;

    if local.is_some() {
        return Ok(local);
    }

    if is_locked {
        return Ok(None);
    }

    if let Ok(resp) = state.client().fetch_contacts(vec![contact_id]).await {
        if let Some(contacts) = resp.payload.get("contacts").and_then(|c| c.as_array()) {
            if let Some(first) = contacts.first().cloned() {
                let app_save = app.clone();
                let to_save = first.clone();
                let _ = tokio::task::spawn_blocking(move || {
                    let key = crypto_key(&app_save, account);
                    Storage::new(key).save(Paths::new(&app_save, account).contact(contact_id), &to_save)
                }).await;
                return Ok(Some(first));
            }
        }
    }

    Ok(None)
}

pub fn save_contact_at(
    paths: &Paths,
    key: Option<[u8; 32]>,
    contact_id: u64,
    data: &Value,
) -> Result<(), String> {
    Storage::new(key).save(paths.contact(contact_id), data)
}

pub fn save_chats_at(
    paths: &Paths,
    key: Option<[u8; 32]>,
    chats: Vec<Value>,
) -> Result<(), String> {
    let storage = Storage::new(key);
    let chat_configs = load_chat_configs_at(paths, key);

    for chat in chats {
        let chat_id = chat.get("id").and_then(|v| {
            v.as_i64()
                .or_else(|| v.as_str().and_then(|s| s.parse::<i64>().ok()))
        });

        if let Some(id) = chat_id {
            let path = paths.info(id);
            let cfg_ddu = chat_configs
                .get(&id.to_string())
                .and_then(extract_ddu_from_value);
            with_chat_info_lock(&path, || {
                let incoming_ddu = extract_ddu_from_value(&chat);
                let mut to_save = if let Some(mut existing) = storage.load(&path) {
                    if let Some(existing_obj) = existing.as_object_mut() {
                        if let Some(new_obj) = chat.as_object() {
                            for (k, v) in new_obj {
                                existing_obj.insert(k.clone(), v.clone());
                            }
                        }
                        Value::Object(existing_obj.clone())
                    } else {
                        chat
                    }
                } else {
                    chat
                };

                if let Some(obj) = to_save.as_object_mut() {
                    if let Some(ddu) = incoming_ddu {
                        obj.insert("dontDisturbUntil".to_string(), ddu);
                    } else {
                        let has_top_ddu = obj
                            .get("dontDisturbUntil")
                            .map(|v| !v.is_null())
                            .unwrap_or(false);
                        if !has_top_ddu {
                            if let Some(nested) = extract_ddu_from_value(&Value::Object(obj.clone())) {
                                obj.insert("dontDisturbUntil".to_string(), nested);
                            } else if let Some(ddu) = cfg_ddu {
                                obj.insert("dontDisturbUntil".to_string(), ddu);
                            }
                        }
                    }
                }
                storage.save(&path, &to_save)
            })?;
        }
    }

    Ok(())
}

pub fn update_chat_info_at<F>(paths: &Paths, key: Option<[u8; 32]>, chat_id: i64, f: F)
where
    F: FnOnce(&mut Map<String, Value>),
{
    let path = paths.info(chat_id);
    with_chat_info_lock(&path, || {
        let storage = Storage::new(key);
        if let Some(mut chat_obj) = storage.load(&path) {
            if let Some(obj) = chat_obj.as_object_mut() {
                f(obj);
                let _ = storage.save(&path, &chat_obj);
            }
        }
    });
}

pub fn load_chats_at(paths: &Paths, key: Option<[u8; 32]>) -> Vec<Value> {
    let storage = Storage::new(key);
    let mut chat_ids: Vec<i64> = Storage::list(paths.chats())
        .into_iter()
        .filter(|p| p.is_dir())
        .filter_map(|p| {
            p.file_name()?
                .to_str()?
                .parse::<i64>()
                .ok()
        })
        .collect();
    chat_ids.sort();
    chat_ids
        .into_iter()
        .filter_map(|id| storage.load(paths.info(id)))
        .collect()
}

pub fn get_contacts_at(paths: &Paths, key: Option<[u8; 32]>) -> Vec<Value> {
    let storage = Storage::new(key);
    Storage::list(paths.contacts())
        .into_iter()
        .filter_map(|x| storage.load(x))
        .collect()
}

#[tauri::command]
pub async fn set_contact(
    app: AppHandle,
    account: u64,
    contact_id: u64,
    data: Value,
) -> Result<(), String> {
    #[cfg(target_os = "android")]
    if crate::bg_ipc::is_ipc_client_active() {
        crate::stores::storage::sync_crypto_key_to_bg(Some(&app), account).await?;
        crate::bg_ipc::ipc_call(
            "set_contact",
            json!({ "account": account, "contactId": contact_id, "data": data }),
        )
        .await
        .map_err(|e| e.to_string())?;
        return Ok(());
    }
    tokio::task::spawn_blocking(move || {
        let key = crypto_key(&app, account);
        save_contact_at(&Paths::new(&app, account), key, contact_id, &data)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn get_contacts(
    app: AppHandle,
    account: u64,
) -> Result<Vec<Value>, String> {
    tokio::task::spawn_blocking(move || {
        let key = crate::stores::accounts::check_account_encryption(&app, account)?;
        Ok(get_contacts_at(&Paths::new(&app, account), key))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn save_chats(
    app: AppHandle,
    account: u64,
    chats: Vec<Value>,
) -> Result<(), String> {
    #[cfg(target_os = "android")]
    if crate::bg_ipc::is_ipc_client_active() {
        crate::stores::storage::sync_crypto_key_to_bg(Some(&app), account).await?;
        crate::bg_ipc::ipc_call(
            "save_chats",
            json!({ "account": account, "chats": chats }),
        )
        .await
        .map_err(|e| e.to_string())?;
        return Ok(());
    }
    tokio::task::spawn_blocking(move || {
        let key = crate::stores::accounts::check_account_encryption(&app, account)?;
        save_chats_at(&Paths::new(&app, account), key, chats)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn load_chats(
    app: AppHandle,
    account: u64,
) -> Result<Vec<Value>, String> {
    tokio::task::spawn_blocking(move || {
        let key = crate::stores::accounts::check_account_encryption(&app, account)?;
        Ok(load_chats_at(&Paths::new(&app, account), key))
    })
    .await
    .map_err(|e| e.to_string())?
}

pub fn get_chat_settings_sync(
    app: &AppHandle,
    account: u64,
    chat_id: i64,
) -> Result<Value, String> {
    let cache_key = (account, chat_id);
    if let Ok(guard) = CHAT_SETTINGS_CACHE.read() {
        if let Some(val) = guard.get(&cache_key) {
            return Ok(val.clone());
        }
    }

    let key = crypto_key(app, account);
    let val = Storage::new(key)
        .load(Paths::new(app, account).settings(chat_id))
        .unwrap_or_else(|| {
            json!({
                "version": 1,
                "keys": {
                    "current": null,
                    "keys": [],
                    "messages": []
                },
                "password": null,
                "obfs": null,
                "reader": true
            })
        });

    if let Ok(mut guard) = CHAT_SETTINGS_CACHE.write() {
        guard.insert(cache_key, val.clone());
    }

    Ok(val)
}

#[tauri::command]
pub async fn get_chat_settings(
    app: AppHandle,
    account: u64,
    chat_id: i64,
) -> Result<Value, String> {
    tokio::task::spawn_blocking(move || {
        get_chat_settings_sync(&app, account, chat_id)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn merge_archived_keys(existing: &Value, data: &mut Value) {
    let Some(existing_arr) = existing
        .get("keys")
        .and_then(|k| k.get("keys"))
        .and_then(|k| k.as_array())
    else {
        return;
    };
    if existing_arr.is_empty() {
        return;
    }
    if !data.get("keys").map_or(false, |k| k.is_object()) {
        data["keys"] = json!({ "current": null, "keys": [], "messages": [] });
    }
    if !data["keys"].get("keys").map_or(false, |k| k.is_array()) {
        data["keys"]["keys"] = json!([]);
    }
    let Some(dst_arr) = data["keys"]["keys"].as_array_mut() else {
        return;
    };
    for ex_item in existing_arr {
        let Some(secret) = ex_item.get("shared_secret").and_then(|s| s.as_str()) else {
            continue;
        };
        if let Some(dst_item) = dst_arr
            .iter_mut()
            .find(|it| it.get("shared_secret").and_then(|s| s.as_str()) == Some(secret))
        {
            if let (Some(ex_obj), Some(dst_obj)) = (ex_item.as_object(), dst_item.as_object_mut()) {
                if let Some(role) = ex_obj.get("role") {
                    dst_obj.insert("role".into(), role.clone());
                }
                if let Some(ex_mks) = ex_obj.get("msg_keys").and_then(|m| m.as_object()) {
                    let dst_mks = dst_obj.entry("msg_keys").or_insert_with(|| json!({}));
                    if !dst_mks.is_object() {
                        *dst_mks = json!({});
                    }
                    if let Some(dst_mks_obj) = dst_mks.as_object_mut() {
                        for (k, v) in ex_mks {
                            dst_mks_obj.entry(k.clone()).or_insert_with(|| v.clone());
                        }
                    }
                }
            }
        } else {
            dst_arr.push(ex_item.clone());
        }
    }
}

pub fn set_chat_settings_sync(
    app: &AppHandle,
    account: u64,
    chat_id: i64,
    data: Value,
) -> Result<(), String> {
    with_chat_settings_lock(account, chat_id, || {
        let mut data = data;
        if let Ok(existing) = get_chat_settings_sync(app, account, chat_id) {
            if let Some(pinned) = existing.get("pinned_peer_ed_pk") {
                if data.get("pinned_peer_ed_pk").is_none() {
                    data["pinned_peer_ed_pk"] = pinned.clone();
                }
            }
            if data.get("pending").map_or(false, |p| p.is_boolean() && p.as_bool() == Some(true)) {
                if let Some(existing_pending) = existing.get("pending") {
                    if existing_pending.is_object() {
                        data["pending"] = existing_pending.clone();
                    }
                }
            } else if data.get("pending").map_or(false, |p| p.is_object()) {
                if let Some(existing_pending) = existing.get("pending") {
                    if existing_pending.get("x_sk").is_some() && data["pending"].get("x_sk").is_none() {
                        data["pending"] = existing_pending.clone();
                    }
                }
            }
            merge_archived_keys(&existing, &mut data);
            if let Some(existing_session) = existing.get("session").and_then(|s| s.as_object()) {
                if data.get("session").map_or(false, |s| s.is_object()) {
                    data["session"] = Value::Object(existing_session.clone());
                } else {
                    archive_session_into_keys(
                        existing_session,
                        &mut data,
                        chrono::Utc::now().timestamp_millis(),
                    );
                }
            }
        }

        save_chat_settings_raw_locked(app, account, chat_id, &data)
    })
}

#[tauri::command]
pub async fn set_chat_settings(
    app: AppHandle,
    account: u64,
    chat_id: i64,
    data: Value,
) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        set_chat_settings_sync(&app, account, chat_id, data)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_paths(tag: &str) -> (PathBuf, Paths) {
        let base = std::env::temp_dir().join(format!(
            "maxplus_chats_test_{tag}_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&base);
        let paths = Paths::from_root(&base, 1);
        (base, paths)
    }

    #[test]
    fn resolve_chat_muted_handles_all_formats_and_config_fallback() {
        let now = 1_700_000_000_000i64;
        assert!(resolve_chat_muted(Some(&json!({ "dontDisturbUntil": -1 })), None, now));
        assert!(resolve_chat_muted(Some(&json!({ "dontDisturbUntil": "-1" })), None, now));
        assert!(!resolve_chat_muted(Some(&json!({ "dontDisturbUntil": 0 })), None, now));
        assert!(!resolve_chat_muted(
            Some(&json!({ "dontDisturbUntil": now - 1000 })),
            None,
            now
        ));
        assert!(resolve_chat_muted(
            Some(&json!({ "dontDisturbUntil": now + 60_000 })),
            None,
            now
        ));
        assert!(resolve_chat_muted(
            Some(&json!({ "dontDisturbUntil": (now / 1000) + 60 })),
            None,
            now
        ));
        assert!(resolve_chat_muted(
            Some(&json!({ "options": { "sound": { "dontDisturbUntil": -1 } } })),
            None,
            now
        ));
        assert!(resolve_chat_muted(
            Some(&json!({ "id": -100, "type": "CHANNEL" })),
            Some(&json!({ "dontDisturbUntil": -1 })),
            now
        ));
        assert!(resolve_chat_muted(
            None,
            Some(&json!({ "dontDisturbUntil": -1 })),
            now
        ));
    }

    #[test]
    fn uncached_channel_inherits_mute_from_persisted_chat_configs() {
        let (base, paths) = temp_paths("uncached_inherit");
        let mut cfg_map = Map::new();
        cfg_map.insert(
            "-100555".to_string(),
            json!({ "dontDisturbUntil": -1, "sound": false, "vibr": false, "led": false }),
        );
        upsert_chat_configs_at(&paths, None, &cfg_map, false).expect("upsert chat_configs");

        save_chats_at(
            &paths,
            None,
            vec![json!({ "id": -100555i64, "type": "CHANNEL", "title": "News" })],
        )
        .expect("save_chats_at");

        let loaded = load_chats_at(&paths, None);
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0]["dontDisturbUntil"], -1);

        save_chats_at(
            &paths,
            None,
            vec![json!({ "id": -100555i64, "title": "News Renamed" })],
        )
        .expect("save_chats_at 135");
        let reloaded = load_chats_at(&paths, None);
        assert_eq!(reloaded[0]["dontDisturbUntil"], -1);
        assert_eq!(reloaded[0]["title"], "News Renamed");

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn nested_incoming_mute_overrides_stale_top_level_value() {
        let (base, paths) = temp_paths("nested_override");
        let mut initial_cfg = Map::new();
        initial_cfg.insert("-200".to_string(), json!({ "dontDisturbUntil": -1 }));
        upsert_chat_configs_at(&paths, None, &initial_cfg, false).expect("initial cfg");

        let mut nested_cfg = Map::new();
        nested_cfg.insert(
            "-200".to_string(),
            json!({ "options": { "sound": { "dontDisturbUntil": 0 } } }),
        );
        upsert_chat_configs_at(&paths, None, &nested_cfg, false).expect("nested cfg");
        let configs = load_chat_configs_at(&paths, None);
        assert_eq!(configs["-200"]["dontDisturbUntil"], 0);

        save_chats_at(
            &paths,
            None,
            vec![json!({ "id": -200i64, "dontDisturbUntil": -1 })],
        )
        .expect("initial chat");
        save_chats_at(
            &paths,
            None,
            vec![json!({ "id": -200i64, "options": { "dontDisturbUntil": 0 } })],
        )
        .expect("nested chat update");
        let chats = load_chats_at(&paths, None);
        assert_eq!(chats[0]["dontDisturbUntil"], 0);

        let _ = std::fs::remove_dir_all(&base);
    }
}
