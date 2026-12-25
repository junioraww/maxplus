use tauri::{AppHandle, Emitter, Manager};
use crate::AppState;
use serde_json::Value;
use argon2::{Argon2, Algorithm, Params, Version};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use sha2::{Digest, Sha256};
use rand::RngCore;
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc, Condvar, LazyLock, Mutex, RwLock,
    },
    time::Duration,
};
use chacha20poly1305::{
    aead::{Aead, KeyInit},
    ChaCha20Poly1305,
    Key,
    Nonce,
};

static DERIVE_KEY_CACHE: LazyLock<RwLock<HashMap<(String, String), [u8; 32]>>> =
    LazyLock::new(|| RwLock::new(HashMap::new()));

static PENDING_WRITES: LazyLock<Mutex<HashMap<PathBuf, (Value, Option<[u8; 32]>)>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

static SCHEDULED_PATHS: LazyLock<Mutex<HashSet<PathBuf>>> =
    LazyLock::new(|| Mutex::new(HashSet::new()));

static INFLIGHT_WRITES: LazyLock<(Mutex<usize>, Condvar)> =
    LazyLock::new(|| (Mutex::new(0), Condvar::new()));

struct InflightWriteGuard;

impl InflightWriteGuard {
    fn enter() -> Self {
        let (lock, _) = &*INFLIGHT_WRITES;
        let mut count = lock.lock().unwrap();
        *count += 1;
        Self
    }
}

impl Drop for InflightWriteGuard {
    fn drop(&mut self) {
        let (lock, cvar) = &*INFLIGHT_WRITES;
        let mut count = lock.lock().unwrap();
        *count = count.saturating_sub(1);
        if *count == 0 {
            cvar.notify_all();
        }
    }
}

pub fn flush_pending_writes() {
    loop {
        let (lock, cvar) = &*INFLIGHT_WRITES;
        let guard = lock.lock().unwrap();
        let (guard, _) = cvar
            .wait_timeout_while(guard, Duration::from_secs(5), |count| *count > 0)
            .unwrap();
        let remaining_inflight = *guard;
        drop(guard);

        let items: Vec<(PathBuf, (Value, Option<[u8; 32]>))> = {
            let mut pending = PENDING_WRITES.lock().unwrap();
            pending.drain().collect()
        };
        for (path, (val, key)) in items {
            let _ = Storage::new(key).save_direct(&path, &val);
        }

        let has_more_pending = !PENDING_WRITES.lock().unwrap().is_empty();
        let has_inflight = *INFLIGHT_WRITES.0.lock().unwrap() > 0;
        if (!has_more_pending && !has_inflight) || remaining_inflight > 0 {
            break;
        }
    }
}

pub fn save_coalesced(path: PathBuf, value: Value, key: Option<[u8; 32]>, delay: Duration) {
    {
        let mut pending = PENDING_WRITES.lock().unwrap();
        pending.insert(path.clone(), (value, key));
    }

    let should_spawn = {
        let mut scheduled = SCHEDULED_PATHS.lock().unwrap();
        scheduled.insert(path.clone())
    };

    if should_spawn {
        tauri::async_runtime::spawn(async move {
            loop {
                tokio::time::sleep(delay).await;

                let (item, guard) = {
                    let mut pending = PENDING_WRITES.lock().unwrap();
                    match pending.remove(&path) {
                        Some(entry) => (Some(entry), Some(InflightWriteGuard::enter())),
                        None => (None, None),
                    }
                };

                if let Some((val, k)) = item {
                    let path_clone = path.clone();
                    let _ = tokio::task::spawn_blocking(move || {
                        let _guard = guard;
                        Storage::new(k).save_direct(&path_clone, &val)
                    })
                    .await;
                }

                let done = {
                    let pending = PENDING_WRITES.lock().unwrap();
                    if pending.contains_key(&path) {
                        false
                    } else {
                        let mut scheduled = SCHEDULED_PATHS.lock().unwrap();
                        scheduled.remove(&path);
                        true
                    }
                };

                if done {
                    break;
                }
            }
        });
    }
}

pub struct Storage {
    key: Option<[u8; 32]>,
}

impl Storage {
    pub fn new(key: Option<[u8; 32]>) -> Self {
        Self { key }
    }

    pub fn encrypt(data: &[u8], key: &[u8; 32]) -> Result<Vec<u8>, String> {
        let cipher = ChaCha20Poly1305::new(&Key::from(*key));
        let mut nonce_bytes = [0u8; 12];
        rand::thread_rng().fill_bytes(&mut nonce_bytes);
        let nonce = Nonce::from(nonce_bytes);

        let encrypted = cipher.encrypt(&nonce, data).map_err(|e| e.to_string())?;
        let mut result = Vec::with_capacity(15 + encrypted.len());
        result.extend_from_slice(b"ENC");
        result.extend_from_slice(&nonce_bytes);
        result.extend_from_slice(&encrypted);

        Ok(result)
    }

    pub fn decrypt(data: &[u8], key: &[u8; 32]) -> Result<Vec<u8>, String> {
        if !data.starts_with(b"ENC") {
            return Ok(data.to_vec());
        }

        if data.len() < 15 {
            return Err("Encrypted data too short".into());
        }

        let cipher = ChaCha20Poly1305::new(&Key::from(*key));
        let nonce = Nonce::try_from(&data[3..15]).map_err(|e| e.to_string())?;
        let encrypted = &data[15..];

        cipher.decrypt(&nonce, encrypted).map_err(|e| e.to_string())
    }

    pub fn load(&self, path: impl AsRef<Path>) -> Option<Value> {
        let path_ref = path.as_ref();
        if let Ok(guard) = PENDING_WRITES.lock() {
            if let Some((val, _)) = guard.get(path_ref) {
                return Some(val.clone());
            }
        }

        let bytes = fs::read(path_ref).ok()?;

        let bytes = if bytes.starts_with(b"ENC") {
            let key = self.key?;
            Self::decrypt(&bytes, &key).ok()?
        } else {
            bytes
        };

        rmp_serde::from_slice(&bytes).ok()
    }

    pub fn save_direct(&self, path: impl AsRef<Path>, value: &Value) -> Result<(), String> {
        let path = path.as_ref();
        if let Ok(mut guard) = PENDING_WRITES.lock() {
            guard.remove(path);
        }

        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }

        let mut bytes = rmp_serde::to_vec(value).map_err(|e| e.to_string())?;

        if let Some(key) = &self.key {
            bytes = Self::encrypt(&bytes, key)?;
        }

        static TMP_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let seq = TMP_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let file_name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("store");
        let tmp_name = format!(".{file_name}.{}.{seq}.tmp", std::process::id());
        let tmp_path = path.with_file_name(tmp_name);

        if let Err(e) = fs::write(&tmp_path, &bytes) {
            let _ = fs::remove_file(&tmp_path);
            return Err(e.to_string());
        }
        if let Err(e) = fs::rename(&tmp_path, path) {
            let _ = fs::remove_file(&tmp_path);
            return Err(e.to_string());
        }
        Ok(())
    }

    pub fn save(&self, path: impl AsRef<Path>, value: &Value) -> Result<(), String> {
        self.save_direct(path, value)
    }

    pub fn save_coalesced(&self, path: impl AsRef<Path>, value: &Value) {
        save_coalesced(
            path.as_ref().to_path_buf(),
            value.clone(),
            self.key,
            Duration::from_millis(150),
        );
    }

    pub fn list(dir: impl AsRef<Path>) -> Vec<PathBuf> {
        let mut result = fs::read_dir(dir)
            .ok()
            .into_iter()
            .flat_map(|x| x.flatten())
            .map(|x| x.path())
            .collect::<Vec<_>>();
        result.sort();
        result
    }
}

static CRYPTO_KEY_POOL: LazyLock<RwLock<HashMap<u64, [u8; 32]>>> =
    LazyLock::new(|| RwLock::new(HashMap::new()));

pub fn insert_crypto_key_local_only(account: u64, key: [u8; 32]) {
    if let Ok(mut pool) = CRYPTO_KEY_POOL.write() {
        pool.insert(account, key);
    }
}

pub fn remove_crypto_key_local_only(account: u64) {
    if let Ok(mut pool) = CRYPTO_KEY_POOL.write() {
        pool.remove(&account);
    }
}

#[cfg(target_os = "android")]
static CRYPTO_IPC_LOCK: LazyLock<tokio::sync::Mutex<()>> =
    LazyLock::new(|| tokio::sync::Mutex::new(()));

#[cfg(target_os = "android")]
async fn send_crypto_key_to_bg(account: u64, key: [u8; 32]) -> Result<(), String> {
    let hex_key = hex::encode(key);
    crate::bg_ipc::ipc_call(
        "__sync_crypto_key",
        serde_json::json!({ "account": account, "key": hex_key }),
    )
    .await
    .map(|_| ())
    .map_err(|e| e.to_string())
}

#[cfg(target_os = "android")]
async fn sync_crypto_key_locked(
    account: u64,
    fallback_app: Option<&AppHandle>,
) -> Result<(), String> {
    let _guard = CRYPTO_IPC_LOCK.lock().await;
    let current_key = get_crypto_key(account)
        .or_else(|| fallback_app.and_then(|a| crypto_key(a, account)));
    if let Some(key) = current_key {
        send_crypto_key_to_bg(account, key).await?;
    }
    Ok(())
}

pub fn insert_crypto_key(account: u64, key: [u8; 32]) {
    insert_crypto_key_local_only(account, key);
    #[cfg(target_os = "android")]
    if crate::bg_ipc::is_ipc_client_active() {
        tauri::async_runtime::spawn(async move {
            if let Err(e) = sync_crypto_key_locked(account, None).await {
                eprintln!("[storage] failed to sync crypto key for account {account} to :bg: {e}");
            }
        });
    }
}

#[cfg(target_os = "android")]
pub async fn sync_crypto_key_to_bg(app: Option<&AppHandle>, account: u64) -> Result<(), String> {
    if crate::bg_ipc::is_ipc_client_active() {
        sync_crypto_key_locked(account, app).await?;
    }
    Ok(())
}

#[cfg(target_os = "android")]
pub async fn sync_all_crypto_keys_to_bg() -> Result<(), String> {
    if crate::bg_ipc::is_ipc_client_active() {
        let accounts: Vec<u64> = CRYPTO_KEY_POOL
            .read()
            .map(|p| p.keys().copied().collect())
            .unwrap_or_default();
        let mut first_err: Option<String> = None;
        for account in accounts {
            if let Err(e) = sync_crypto_key_locked(account, None).await {
                eprintln!("[storage] failed to sync crypto key for account {account} to :bg: {e}");
                if first_err.is_none() {
                    first_err = Some(e);
                }
            }
        }
        if let Some(e) = first_err {
            return Err(e);
        }
    }
    Ok(())
}

pub fn get_crypto_key(account: u64) -> Option<[u8; 32]> {
    CRYPTO_KEY_POOL.read().ok().and_then(|p| p.get(&account).copied())
}

pub fn remove_crypto_key(account: u64) {
    remove_crypto_key_local_only(account);
    #[cfg(target_os = "android")]
    if crate::bg_ipc::is_ipc_client_active() {
        tauri::async_runtime::spawn(async move {
            let _guard = CRYPTO_IPC_LOCK.lock().await;
            if get_crypto_key(account).is_none() {
                if let Err(e) = crate::bg_ipc::ipc_call(
                    "__remove_crypto_key",
                    serde_json::json!({ "account": account }),
                )
                .await
                {
                    eprintln!("[storage] failed to remove crypto key for account {account} in :bg: {e}");
                }
            }
        });
    }
}

pub fn crypto_key(app: &AppHandle, account: u64) -> Option<[u8; 32]> {
    if let Some(key) = get_crypto_key(account) {
        return Some(key);
    }
    app.state::<AppState>()
        .crypto
        .read()
        .unwrap()
        .as_ref()
        .filter(|x| x.account == account)
        .map(|x| x.key)
}

#[derive(Clone)]
pub struct Paths {
    pub root: PathBuf,
    pub cache: PathBuf,
}

impl Paths {
    pub fn from_root(app_root: &Path, account: u64) -> Self {
        Self {
            root: app_root.join("data").join(account.to_string()),
            cache: app_root.join("cache").join(account.to_string()),
        }
    }

    pub fn new(app: &AppHandle, account: u64) -> Self {
        let base = app.path().app_data_dir().unwrap();
        Self::from_root(&base, account)
    }

    pub fn contacts(&self) -> PathBuf {
        self.root.join("contacts")
    }

    pub fn contact(&self, id: u64) -> PathBuf {
        self.contacts().join(format!("{id}"))
    }

    pub fn chats(&self) -> PathBuf {
        self.root.join("chats")
    }

    pub fn chat(&self, id: i64) -> PathBuf {
        self.chats().join(id.to_string())
    }

    pub fn info(&self, chat: i64) -> PathBuf {
        self.chat(chat).join("info")
    }

    pub fn settings(&self, chat: i64) -> PathBuf {
        self.chat(chat).join("settings")
    }

    pub fn messages(&self, chat: i64) -> PathBuf {
        self.chat(chat).join("messages")
    }

    pub fn cache_index(&self) -> PathBuf {
        self.cache.join("index")
    }

    pub fn cache_files(&self) -> PathBuf {
        self.cache.join("files")
    }

    pub fn cache_file(&self, name: &str) -> PathBuf {
        self.cache_files().join(name)
    }

    pub fn sync_state(&self) -> PathBuf {
        self.root.join("sync_state")
    }

    pub fn user_settings(&self) -> PathBuf {
        self.root.join("user_settings")
    }

    pub fn chat_configs(&self) -> PathBuf {
        self.root.join("chat_configs")
    }

    pub fn folders(&self) -> PathBuf {
        self.root.join("folders")
    }

    pub fn server_config(&self) -> PathBuf {
        self.root.join("server_config")
    }

    pub fn self_contact(&self) -> PathBuf {
        self.root.join("self")
    }

    pub fn account_settings(&self) -> PathBuf {
        self.root.join("settings")
    }

    pub fn webapps(&self) -> PathBuf {
        self.root.join("webapps")
    }

    pub fn webapp(&self, bot_id: &str) -> PathBuf {
        let safe_name: String = bot_id
            .chars()
            .filter(|c| c.is_alphanumeric() || *c == '_' || *c == '-')
            .collect();
        let name = if safe_name.is_empty() {
            "default".to_string()
        } else {
            safe_name
        };
        self.webapps().join(name)
    }
}

pub fn generate_salt() -> String {
    let mut salt = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut salt);
    STANDARD.encode(salt)
}

pub fn derive_key(password: &str, salt: &str) -> Result<[u8; 32], String> {
    let cache_key = (password.to_string(), salt.to_string());
    if let Ok(guard) = DERIVE_KEY_CACHE.read() {
        if let Some(cached) = guard.get(&cache_key) {
            return Ok(*cached);
        }
    }

    let salt_bytes = STANDARD.decode(salt).map_err(|e| e.to_string())?;

    let argon = Argon2::new(
        Algorithm::Argon2id,
        Version::V0x13,
        Params::default(),
    );

    let mut key = [0u8; 32];
    argon
        .hash_password_into(password.as_bytes(), &salt_bytes, &mut key)
        .map_err(|e| e.to_string())?;

    if let Ok(mut guard) = DERIVE_KEY_CACHE.write() {
        guard.insert(cache_key, key);
    }

    Ok(key)
}

pub fn hash_key(key: &[u8; 32]) -> String {
    let first = Sha256::digest(key);
    let second = Sha256::digest(first);
    STANDARD.encode(second)
}

pub fn verify_hash(key: &[u8; 32], hash: &str) -> bool {
    hash_key(key) == hash
}

pub fn collect_db_files(root: &Path) -> Vec<PathBuf> {
    if !root.exists() {
        return Vec::new();
    }
    let mut files = Vec::new();
    for entry in walkdir::WalkDir::new(root).into_iter().filter_map(|e| e.ok()) {
        if entry.file_type().is_file() {
            let path = entry.path();
            if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                if !name.contains(".tmp") {
                    files.push(path.to_path_buf());
                }
            }
        }
    }
    files.sort();
    files
}

pub fn collect_all_account_files(paths: &Paths) -> Vec<PathBuf> {
    let mut files = collect_db_files(&paths.root);
    files.extend(collect_db_files(&paths.cache));
    files.sort();
    files
}

pub fn migrate_file_encrypt(path: &Path, key: &[u8; 32]) -> Result<(), String> {
    let bytes = fs::read(path).map_err(|e| e.to_string())?;
    if bytes.starts_with(b"ENC") {
        let path_str = path.to_string_lossy();
        if path_str.contains("/cache/") || path_str.contains("\\cache\\") {
            if Storage::decrypt(&bytes, key).is_err() {
                let _ = fs::remove_file(path);
                return Ok(());
            }
        }
        return Ok(());
    }
    let encrypted = Storage::encrypt(&bytes, key)?;
    let tmp_path = path.with_extension("tmp_enc");
    if fs::write(&tmp_path, &encrypted).is_ok() && fs::rename(&tmp_path, path).is_ok() {
        return Ok(());
    }
    let _ = fs::remove_file(&tmp_path);
    fs::write(path, encrypted).map_err(|e| e.to_string())
}

pub fn migrate_file_decrypt(path: &Path, key: &[u8; 32]) -> Result<(), String> {
    let bytes = fs::read(path).map_err(|e| e.to_string())?;
    if !bytes.starts_with(b"ENC") {
        return Ok(());
    }
    let decrypted = match Storage::decrypt(&bytes, key) {
        Ok(d) => d,
        Err(e) => {
            let path_str = path.to_string_lossy();
            if path_str.contains("/cache/") || path_str.contains("\\cache\\") {
                let _ = fs::remove_file(path);
                return Ok(());
            }
            return Err(e);
        }
    };
    let tmp_path = path.with_extension("tmp_dec");
    if fs::write(&tmp_path, &decrypted).is_ok() && fs::rename(&tmp_path, path).is_ok() {
        return Ok(());
    }
    let _ = fs::remove_file(&tmp_path);
    fs::write(path, decrypted).map_err(|e| e.to_string())
}

pub fn migrate_all_files(
    app: &AppHandle,
    files: Vec<PathBuf>,
    key: &[u8; 32],
    encrypt: bool,
) -> Result<(), String> {
    let total = files.len();
    let phase = if encrypt { "encrypt" } else { "decrypt" };

    if total == 0 {
        let _ = app.emit(
            "encryption-migration-progress",
            serde_json::json!({
                "current": 0,
                "total": 0,
                "percent": 100,
                "phase": phase
            }),
        );
        return Ok(());
    }

    let _ = app.emit(
        "encryption-migration-progress",
        serde_json::json!({
            "current": 0,
            "total": total,
            "percent": 0,
            "phase": phase
        }),
    );

    let cpus = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4);
    let num_workers = cpus.min(total).clamp(1, 16);

    let files = Arc::new(files);
    let next_idx = Arc::new(AtomicUsize::new(0));
    let done_counter = Arc::new(AtomicUsize::new(0));
    let error_slot = Arc::new(std::sync::Mutex::new(None::<String>));
    let key = *key;

    let mut handles = Vec::with_capacity(num_workers);

    for _ in 0..num_workers {
        let files = Arc::clone(&files);
        let next_idx = Arc::clone(&next_idx);
        let done_counter = Arc::clone(&done_counter);
        let error_slot = Arc::clone(&error_slot);
        let app = app.clone();

        handles.push(std::thread::spawn(move || {
            loop {
                if error_slot.lock().unwrap().is_some() {
                    break;
                }

                let idx = next_idx.fetch_add(1, Ordering::Relaxed);
                if idx >= total {
                    break;
                }

                let path = &files[idx];
                let res = if encrypt {
                    migrate_file_encrypt(path, &key)
                } else {
                    migrate_file_decrypt(path, &key)
                };

                if let Err(err) = res {
                    *error_slot.lock().unwrap() = Some(err);
                    break;
                }

                let done = done_counter.fetch_add(1, Ordering::Relaxed) + 1;
                let percent = ((done as f64 / total as f64) * 100.0).round() as usize;
                let step = (total / 50).max(1);
                if done == total || done == 1 || done % step == 0 {
                    let _ = app.emit(
                        "encryption-migration-progress",
                        serde_json::json!({
                            "current": done,
                            "total": total,
                            "percent": percent,
                            "phase": phase
                        }),
                    );
                }
            }
        }));
    }

    for handle in handles {
        let _ = handle.join();
    }

    if let Some(err) = error_slot.lock().unwrap().take() {
        return Err(err);
    }

    let _ = app.emit(
        "encryption-migration-progress",
        serde_json::json!({
            "current": total,
            "total": total,
            "percent": 100,
            "phase": phase
        }),
    );

    Ok(())
}
