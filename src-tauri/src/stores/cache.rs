use tauri::AppHandle;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::{LazyLock, RwLock},
};

use super::storage::{crypto_key, Paths, Storage};

pub static CACHE_INDEX_CACHE: LazyLock<RwLock<HashMap<u64, Value>>> =
    LazyLock::new(|| RwLock::new(HashMap::new()));

pub fn hash(src: &str) -> String {
    let mut hash: u32 = 2166136261;

    for b in src.bytes() {
        hash ^= b as u32;
        hash = hash.wrapping_mul(16777619);
    }

    base36(hash)
}

pub fn base36(mut value: u32) -> String {
    const CHARS: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";

    if value == 0 {
        return "0".into();
    }

    let mut out = Vec::new();

    while value > 0 {
        out.push(CHARS[(value % 36) as usize]);
        value /= 36;
    }

    out.reverse();

    String::from_utf8(out).unwrap()
}

pub fn derive_canonical_cache_key(src: &str) -> Option<String> {
    if src.contains("okcdn.ru") {
        let lower = src.to_ascii_lowercase();
        if let Some(pos) = lower.find("videopreview%3fid%3d").or_else(|| lower.find("videopreview?id=")) {
            let offset = if lower[pos..].starts_with("videopreview%3fid%3d") {
                pos + "videopreview%3fid%3d".len()
            } else {
                pos + "videopreview?id=".len()
            };
            let rest = &src[offset..];
            let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
            if digits.len() >= 5 {
                return Some(format!("okcdn_prev_{}", digits));
            }
        }
    }
    None
}

fn update_cache_index_entry(
    storage: &Storage,
    paths: &Paths,
    account: u64,
    key: &str,
    entry: Value,
) {
    let cached_opt = CACHE_INDEX_CACHE.read().ok().and_then(|g| g.get(&account).cloned());
    let mut index = cached_opt.unwrap_or_else(|| storage.load(paths.cache_index()).unwrap_or_else(|| json!({})));
    let unchanged = index
        .get(key)
        .and_then(|v| v.get(0))
        .and_then(|p| p.as_str())
        == entry.get(0).and_then(|p| p.as_str());
    if unchanged {
        return;
    }
    index[key] = entry;
    if let Ok(mut guard) = CACHE_INDEX_CACHE.write() {
        guard.insert(account, index.clone());
    }
    storage.save_coalesced(paths.cache_index(), &index);
}

pub fn is_file_encrypted(path: impl AsRef<Path>) -> bool {
    if let Ok(mut f) = fs::File::open(path) {
        let mut magic = [0u8; 3];
        if f.read_exact(&mut magic).is_ok() && &magic == b"ENC" {
            return true;
        }
    }
    false
}

pub fn get_cached_file_sync(
    app: &AppHandle,
    account: u64,
    src: &str,
) -> Result<Option<String>, String> {
    if account == 0 {
        let store = crate::stores::load_accounts(app);
        if let Some(arr) = store.get("accounts").and_then(|a| a.as_array()) {
            for acc in arr {
                if let Some(acc_id) = acc.get("id").and_then(|v| v.as_u64()) {
                    if let Ok(Some(found)) = get_cached_file_sync(app, acc_id, src) {
                        return Ok(Some(found));
                    }
                }
            }
        }
    }

    let key = crypto_key(app, account);
    let paths = Paths::new(app, account);
    let direct_file = paths.cache_file(&hash(src));
    if direct_file.exists() && fs::metadata(&direct_file).map(|m| m.len()).unwrap_or(0) > 0 {
        if !is_file_encrypted(&direct_file) || key.is_some() {
            return Ok(Some(direct_file.to_string_lossy().to_string()));
        }
    }

    let cached_opt = CACHE_INDEX_CACHE.read().ok().and_then(|g| g.get(&account).cloned());

    let (mut index, key, storage) = match cached_opt {
        Some(idx) => (idx, key, None),
        None => {
            let storage = Storage::new(key);
            let loaded = storage
                .load(paths.cache_index())
                .unwrap_or(json!({}));
            if let Ok(mut guard) = CACHE_INDEX_CACHE.write() {
                guard.insert(account, loaded.clone());
            }
            (loaded, key, Some(storage))
        }
    };

    let canonical = derive_canonical_cache_key(src);
    let lookup_keys: Vec<&str> = match canonical.as_deref() {
        Some(c) if c != src => vec![src, c],
        _ => vec![src],
    };

    let matched_key = lookup_keys
        .iter()
        .find(|&&k| index.get(k).is_some())
        .copied();

    let Some(matched_key) = matched_key else {
        return Ok(None);
    };

    let path = index
        .get(matched_key)
        .and_then(|entry| entry[0].as_str())
        .ok_or("Invalid cache entry")?
        .to_string();

    let full = PathBuf::from(&path);

    if !full.exists() {
        if let Some(map) = index.as_object_mut() {
            for &k in &lookup_keys {
                map.remove(k);
            }
        }

        if let Ok(mut guard) = CACHE_INDEX_CACHE.write() {
            guard.insert(account, index.clone());
        }

        let key = key.or_else(|| crypto_key(app, account));
        let storage = storage.unwrap_or_else(|| Storage::new(key));
        storage.save_coalesced(paths.cache_index(), &index);

        return Ok(None);
    }

    if is_file_encrypted(&full) && key.is_none() && crypto_key(app, account).is_none() {
        return Ok(None);
    }

    Ok(Some(path))
}

#[tauri::command]
pub async fn get_cached_file(
    app: AppHandle,
    account: u64,
    src: String,
) -> Result<Option<String>, String> {
    tokio::task::spawn_blocking(move || {
        get_cached_file_sync(&app, account, &src)
    })
    .await
    .map_err(|e| e.to_string())?
}

pub fn set_cached_file_with_meta_sync(
    app: &AppHandle,
    account: u64,
    src: String,
    bytes: Vec<u8>,
    chat_id: Option<i64>,
    media_type: Option<String>,
) -> Result<String, String> {
    let key = crypto_key(app, account);
    let storage = Storage::new(key);
    let paths = Paths::new(app, account);

    fs::create_dir_all(paths.cache_files()).map_err(|e| e.to_string())?;

    let mut hasher = Sha256::new();
    hasher.update(&bytes);
    let digest = hex::encode(hasher.finalize());
    let sha_name = format!("sha_{}", &digest[..24.min(digest.len())]);
    let file = paths.cache_file(&sha_name);

    if !file.exists() || fs::metadata(&file).map(|m| m.len()).unwrap_or(0) == 0 {
        let to_write = if let Some(ref k) = key {
            Storage::encrypt(&bytes, k)?
        } else {
            bytes.clone()
        };
        fs::write(&file, &to_write).map_err(|e| e.to_string())?;
    }

    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);

    let entry = json!([
        file.to_string_lossy(),
        (bytes.len() + 1023) / 1024,
        chat_id,
        media_type,
        now
    ]);

    update_cache_index_entry(&storage, &paths, account, &src, entry.clone());
    if let Some(canonical) = derive_canonical_cache_key(&src) {
        if canonical != src {
            update_cache_index_entry(&storage, &paths, account, &canonical, entry);
        }
    }

    Ok(file.to_string_lossy().to_string())
}

pub fn set_cached_file_with_meta(
    app: AppHandle,
    account: u64,
    src: String,
    bytes: Vec<u8>,
    chat_id: Option<i64>,
    media_type: Option<String>,
) -> Result<String, String> {
    set_cached_file_with_meta_sync(&app, account, src, bytes, chat_id, media_type)
}

#[tauri::command]
pub async fn set_cached_file(
    app: AppHandle,
    account: u64,
    src: String,
    bytes: Vec<u8>,
) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        set_cached_file_with_meta_sync(&app, account, src, bytes, None, None)
    })
    .await
    .map_err(|e| e.to_string())?
}

pub fn add_cache_index_alias(
    app: AppHandle,
    account: u64,
    alias: String,
    file_path: String,
    size_kb: usize,
    chat_id: Option<i64>,
    media_type: Option<String>,
) -> Result<(), String> {
    let key = crypto_key(&app, account);
    let storage = Storage::new(key);
    let paths = Paths::new(&app, account);

    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);

    let entry = json!([
        file_path,
        size_kb,
        chat_id,
        media_type,
        now
    ]);

    update_cache_index_entry(&storage, &paths, account, &alias, entry);

    Ok(())
}

pub fn delete_chat_cache_sync(
    app: &AppHandle,
    account: u64,
    chat_id: i64,
    media_type: Option<String>,
) -> Result<usize, String> {
    let key = crypto_key(app, account);
    let storage = Storage::new(key);
    let paths = Paths::new(app, account);

    let cached_opt = CACHE_INDEX_CACHE.read().ok().and_then(|g| g.get(&account).cloned());

    let mut index = match cached_opt {
        Some(idx) => idx,
        None => storage
            .load(paths.cache_index())
            .unwrap_or(json!({})),
    };

    let mut to_remove = Vec::new();
    let mut candidate_files = Vec::new();
    let mut deleted_count = 0;

    if let Some(map) = index.as_object_mut() {
        for (src, entry) in map.iter() {
            if let Some(arr) = entry.as_array() {
                let entry_chat_id = arr.get(2).and_then(|v| v.as_i64());
                let entry_type = arr.get(3).and_then(|v| v.as_str());

                if entry_chat_id == Some(chat_id) {
                    if let Some(ref m_type) = media_type {
                        if entry_type != Some(m_type.as_str()) {
                            continue;
                        }
                    }
                    if let Some(file_path) = arr.get(0).and_then(|v| v.as_str()) {
                        candidate_files.push(file_path.to_string());
                    }
                    to_remove.push(src.clone());
                    deleted_count += 1;
                }
            }
        }
        for src in to_remove {
            map.remove(&src);
        }
        for file_path in candidate_files {
            let still_referenced = map.values().any(|entry| {
                entry.as_array().and_then(|a| a.first()).and_then(|v| v.as_str()) == Some(file_path.as_str())
            });
            if !still_referenced {
                let _ = fs::remove_file(file_path);
            }
        }
    }

    if let Ok(mut guard) = CACHE_INDEX_CACHE.write() {
        guard.insert(account, index.clone());
    }

    storage.save_coalesced(paths.cache_index(), &index);
    Ok(deleted_count)
}

#[tauri::command]
pub async fn delete_chat_cache(
    app: AppHandle,
    account: u64,
    chat_id: i64,
    media_type: Option<String>,
) -> Result<usize, String> {
    tokio::task::spawn_blocking(move || {
        delete_chat_cache_sync(&app, account, chat_id, media_type)
    })
    .await
    .map_err(|e| e.to_string())?
}

pub fn delete_safe_avatars_cache_sync(
    app: &AppHandle,
    account: Option<u64>,
) -> Result<usize, String> {
    let accounts: Vec<u64> = if let Some(acc) = account.filter(|&a| a != 0) {
        vec![acc]
    } else {
        let store = super::accounts::load_accounts(app);
        let mut list = Vec::new();
        if let Some(cur) = store.get("current").and_then(|v| v.as_u64()) {
            list.push(cur);
        }
        if let Some(arr) = store.get("accounts").and_then(|v| v.as_array()) {
            for item in arr {
                if let Some(id) = item.get("id").and_then(|v| v.as_u64()) {
                    if !list.contains(&id) {
                        list.push(id);
                    }
                }
            }
        }
        if list.is_empty() {
            list.push(0);
        }
        list
    };

    let mut total_deleted = 0;

    for acc in accounts {
        let key = crypto_key(app, acc);
        let storage = Storage::new(key);
        let paths = Paths::new(app, acc);

        let cached_opt = CACHE_INDEX_CACHE.read().ok().and_then(|g| g.get(&acc).cloned());

        let mut index = match cached_opt {
            Some(idx) => idx,
            None => storage
                .load(paths.cache_index())
                .unwrap_or(json!({})),
        };

        let mut to_remove = Vec::new();

        if let Some(map) = index.as_object_mut() {
            for (src, entry) in map.iter() {
                if src.contains("/api/avatars/") {
                    if let Some(arr) = entry.as_array() {
                        if let Some(file_path) = arr.get(0).and_then(|v| v.as_str()) {
                            let _ = fs::remove_file(file_path);
                        }
                    }
                    to_remove.push(src.clone());
                    total_deleted += 1;
                }
            }
            for src in to_remove {
                map.remove(&src);
            }
        }

        if let Ok(mut guard) = CACHE_INDEX_CACHE.write() {
            guard.insert(acc, index.clone());
        }

        storage.save_coalesced(paths.cache_index(), &index);
    }

    Ok(total_deleted)
}

#[tauri::command]
pub async fn delete_safe_avatars_cache(
    app: AppHandle,
    account: Option<u64>,
) -> Result<usize, String> {
    tokio::task::spawn_blocking(move || {
        delete_safe_avatars_cache_sync(&app, account)
    })
    .await
    .map_err(|e| e.to_string())?
}
