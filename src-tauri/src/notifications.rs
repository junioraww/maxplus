#[cfg(target_os = "android")]
use jni::{
    jni_sig, jni_str,
    objects::{JObject, JString},
    sys::{jboolean, jlong},
    EnvUnowned,
};
#[cfg(target_os = "android")]
use std::{collections::HashMap, fs, path::PathBuf, time::Duration};
#[cfg(target_os = "android")]
use serde_json::json;
#[cfg(target_os = "android")]
use tokio::time::timeout;

#[cfg(target_os = "android")]
#[link(name = "log")]
extern "C" {
    pub fn __android_log_write(
        prio: std::os::raw::c_int,
        tag: *const std::os::raw::c_char,
        text: *const std::os::raw::c_char,
    ) -> std::os::raw::c_int;
}

#[cfg(target_os = "android")]
pub fn android_log(level: i32, tag: &str, msg: &str) {
    if let (Ok(tag_c), Ok(msg_c)) = (std::ffi::CString::new(tag), std::ffi::CString::new(msg)) {
        unsafe {
            __android_log_write(level, tag_c.as_ptr(), msg_c.as_ptr());
        }
    }
}

#[cfg(target_os = "android")]
static BACKGROUND_SYNC_MUTEX: std::sync::OnceLock<tokio::sync::Mutex<()>> = std::sync::OnceLock::new();

#[cfg(target_os = "android")]
fn get_background_sync_mutex() -> &'static tokio::sync::Mutex<()> {
    BACKGROUND_SYNC_MUTEX.get_or_init(|| tokio::sync::Mutex::new(()))
}

#[cfg(target_os = "android")]
#[no_mangle]
pub extern "system" fn Java_me_junioraww_max_ReplyReceiver_sendReplyNative<'local>(
    mut unowned_env: EnvUnowned<'local>,
    _this: JObject<'local>,
    account: i64,
    chat_id: i64,
    mid: i64,
    text: JString<'local>,
    app_dir: JString<'local>,
) -> jboolean {
    let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        android_log(
            3,
            "MaxPlusJNI",
            &format!(
                "sendReplyNative called: account={}, chat_id={}, mid={}",
                account, chat_id, mid
            ),
        );

        let (rust_text, rust_app_dir) =
            match unowned_env.with_env(|_env| -> Result<_, jni::errors::Error> {
                let t = text.try_to_string(_env)?;
                let a = app_dir.try_to_string(_env)?;
                Ok((t, a))
            }).into_outcome() {
                jni::Outcome::Ok(v) => v,
                _ => {
                    android_log(6, "MaxPlusJNI", "sendReplyNative: failed to read strings from JNI");
                    return false;
                }
            };

        let handle = std::thread::spawn(move || {
            let rt = match tokio::runtime::Builder::new_current_thread().enable_all().build() {
                Ok(r) => r,
                Err(e) => {
                    android_log(6, "MaxPlusJNI", &format!("sendReplyNative: failed to create runtime: {:?}", e));
                    return false;
                }
            };

            rt.block_on(async {
                let creds = crate::stores::get_background_creds(&rust_app_dir, account as u64);
                if let Some((local_id, server_user_id, token, identity)) = creds {
                    android_log(
                        3,
                        "MaxPlusJNI",
                        &format!(
                            "sendReplyNative: found credentials: local_id={}, server_user_id={}",
                            local_id, server_user_id
                        ),
                    );

                    let network_task = async {
                        let shared_opt = crate::session::manager().client_for(local_id);
                        let reuse_shared = match shared_opt {
                            Some(ref shared) => {
                                shared.is_connected().await
                                    && shared.is_synced().await
                                    && shared.get_user_id().await == Some(server_user_id)
                            }
                            None => false,
                        };

                        let mut params = None;
                        if mid != 0 {
                            let mut map = HashMap::new();
                            map.insert("replyTo".to_string(), json!(mid.to_string()));
                            params = Some(map);
                        }

                        if reuse_shared {
                            if let Some(shared) = shared_opt {
                                return match shared.send_message(chat_id, rust_text, params).await {
                                    Ok(_) => {
                                        android_log(4, "MaxPlusJNI", "sendReplyNative: message sent via shared session!");
                                        true
                                    }
                                    Err(e) => {
                                        android_log(6, "MaxPlusJNI", &format!("sendReplyNative: send_message failed: {:?}", e));
                                        false
                                    }
                                };
                            }
                        }

                        let _guard = get_background_sync_mutex().lock().await;
                        let client = rumax::MaxClient::new();
                        client.set_user_id(server_user_id).await;
                        client.set_token(token).await;

                        android_log(3, "MaxPlusJNI", "sendReplyNative: connecting ephemeral client...");
                        let connected = client.connect(identity, true).await.is_ok();

                        if connected {
                            match client.sync(None).await {
                                Ok(_) => {
                                    let send_result = client.send_message(chat_id, rust_text, params).await;
                                    client.disconnect().await;
                                    match send_result {
                                        Ok(_) => {
                                            android_log(4, "MaxPlusJNI", "sendReplyNative: message sent successfully!");
                                            true
                                        }
                                        Err(e) => {
                                            android_log(6, "MaxPlusJNI", &format!("sendReplyNative: send_message failed: {:?}", e));
                                            false
                                        }
                                    }
                                }
                                Err(e) => {
                                    android_log(6, "MaxPlusJNI", &format!("sendReplyNative: sync failed: {:?}", e));
                                    client.disconnect().await;
                                    false
                                }
                            }
                        } else {
                            android_log(6, "MaxPlusJNI", "sendReplyNative: connection failed completely");
                            false
                        }
                    };

                    match timeout(Duration::from_secs(25), network_task).await {
                        Ok(result) => result,
                        Err(_) => {
                            android_log(6, "MaxPlusJNI", "sendReplyNative: timed out after 25s");
                            false
                        }
                    }
                } else {
                    android_log(6, "MaxPlusJNI", &format!("sendReplyNative: credentials not found for account={}", account));
                    false
                }
            })
        });

        let success = handle.join().unwrap_or(false);
        android_log(3, "MaxPlusJNI", &format!("sendReplyNative result: {}", success));
        success
    }));

    res.unwrap_or(false)
}

pub fn extract_contact_name(val: &serde_json::Value) -> Option<String> {
    if let Some(names) = val.get("names").and_then(|n| n.as_array()) {
        if let Some(first) = names.first() {
            let fn_str = first.get("firstName").and_then(|v| v.as_str()).unwrap_or("").trim();
            let ln_str = first.get("lastName").and_then(|v| v.as_str()).unwrap_or("").trim();
            let full = format!("{} {}", fn_str, ln_str).trim().to_string();
            if !full.is_empty() {
                return Some(full);
            }
            if let Some(n) = first.get("name").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()) {
                return Some(n.to_string());
            }
        }
    }
    if let Some(name) = val.get("name").and_then(|v| v.as_str()) {
        let trimmed = name.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }
    if let Some(first) = val.get("firstName").and_then(|v| v.as_str()) {
        let last = val.get("lastName").and_then(|v| v.as_str()).unwrap_or("");
        let full = format!("{} {}", first, last).trim().to_string();
        if !full.is_empty() {
            return Some(full);
        }
    }
    if let Some(title) = val.get("title").and_then(|v| v.as_str()) {
        let trimmed = title.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }
    None
}

pub fn extract_avatar_url(val: &serde_json::Value) -> Option<String> {
    val.get("baseRawUrl")
        .or_else(|| val.get("baseUrl"))
        .or_else(|| val.get("avatar"))
        .or_else(|| val.get("photo"))
        .or_else(|| val.get("baseIconUrl"))
        .or_else(|| val.get("baseRawIconUrl"))
        .or_else(|| val.get("iconUrl"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
}

pub async fn ensure_avatar_cached(
    url: &str,
    cache_dir: &std::path::Path,
    key: Option<[u8; 32]>,
    http_client: &reqwest::Client,
) -> Option<String> {
    let storage = crate::stores::Storage::new(key);
    let index_path = cache_dir.join("index");
    if let Some(index) = storage.load(&index_path) {
        if let Some(entry) = index.get(url) {
            if let Some(p) = entry.get(0).and_then(|v| v.as_str()) {
                let f = std::path::PathBuf::from(p);
                if f.exists() {
                    return Some(f.to_string_lossy().to_string());
                }
            }
        }
    }

    let files_dir = cache_dir.join("files");
    let _ = std::fs::create_dir_all(&files_dir);

    let hashed_name = crate::stores::hash(url);
    let file_path = files_dir.join(&hashed_name);

    if file_path.exists() {
        return Some(file_path.to_string_lossy().to_string());
    }

    if let Ok(resp) = http_client.get(url).send().await {
        if resp.status().is_success() {
            if let Ok(bytes) = resp.bytes().await {
                let to_write = if let Some(ref k) = key {
                    crate::stores::Storage::encrypt(&bytes, k).ok()?
                } else {
                    bytes.to_vec()
                };
                if std::fs::write(&file_path, to_write).is_ok() {
                    let mut index = storage.load(&index_path).unwrap_or_else(|| serde_json::json!({}));
                    if let Some(map) = index.as_object_mut() {
                        map.insert(url.to_string(), serde_json::json!([file_path.to_string_lossy()]));
                        let _ = storage.save(&index_path, &index);
                    }
                    return Some(file_path.to_string_lossy().to_string());
                }
            }
        }
    }

    None
}

pub struct PushNotificationMeta {
    pub sender_name: String,
    pub chat_title: String,
    pub is_group: bool,
    pub avatar_url: Option<String>,
    pub avatar_path: Option<String>,
}

pub async fn resolve_push_notification_meta(
    root: &std::path::Path,
    local_id: u64,
    key: Option<[u8; 32]>,
    can_persist: bool,
    chat_id: i64,
    sender_id: u64,
    fallback_user_name: Option<&str>,
    client: &rumax::MaxClient,
    cache_plain_avatar: bool,
) -> PushNotificationMeta {
    let data_dir = root.join("data").join(local_id.to_string());
    let cache_dir = root.join("cache").join(local_id.to_string());
    let storage = crate::stores::Storage::new(key);

    let contact_path = data_dir.join("contacts").join(sender_id.to_string());
    let contact_val = if sender_id > 0 {
        storage.load(&contact_path)
    } else {
        None
    };
    let mut sender_name = contact_val.as_ref().and_then(extract_contact_name);
    let mut sender_avatar_url = contact_val.as_ref().and_then(extract_avatar_url);

    let chat_dir = data_dir.join("chats").join(chat_id.to_string());
    let chat_path = chat_dir.join("info");
    let chat_val = if chat_id != 0 {
        storage.load(&chat_path)
    } else {
        None
    };
    let mut chat_title = chat_val.as_ref().and_then(extract_contact_name);
    let mut chat_avatar_url = chat_val.as_ref().and_then(extract_avatar_url);
    let mut is_group = chat_val
        .as_ref()
        .and_then(|c| c.get("type").and_then(|t| t.as_str()))
        .is_some_and(|t| t == "CHAT" || t == "GROUP");

    if sender_name.is_none() && sender_id > 0 {
        if let Ok(resp) = client.fetch_contacts(vec![sender_id]).await {
            if let Some(c) = resp
                .payload
                .get("contacts")
                .and_then(|v| v.as_array())
                .and_then(|a| a.first())
            {
                if can_persist {
                    let _ = std::fs::create_dir_all(data_dir.join("contacts"));
                    let _ = storage.save(&contact_path, c);
                }
                sender_name = extract_contact_name(c);
                sender_avatar_url = extract_avatar_url(c);
            }
        }
    }

    if chat_title.is_none() && chat_id != 0 {
        if let Ok(resp) = client.get_chats(vec![chat_id]).await {
            if let Some(c) = resp
                .payload
                .get("chats")
                .and_then(|v| v.as_array())
                .and_then(|a| a.first())
            {
                if can_persist {
                    let _ = std::fs::create_dir_all(&chat_dir);
                    let _ = storage.save(&chat_path, c);
                }
                chat_title = extract_contact_name(c);
                chat_avatar_url = extract_avatar_url(c);
                is_group = c
                    .get("type")
                    .and_then(|t| t.as_str())
                    .is_some_and(|t| t == "CHAT" || t == "GROUP");
            }
        }
    }

    if cache_plain_avatar {
        let http_client = client.http_client().await;
        if let Some(ref url) = sender_avatar_url {
            let _ = ensure_avatar_cached(url, &cache_dir, key, &http_client).await;
        }
        if let Some(ref url) = chat_avatar_url {
            let _ = ensure_avatar_cached(url, &cache_dir, key, &http_client).await;
        }
    }

    let chosen_url = if is_group {
        chat_avatar_url.clone().or(sender_avatar_url.clone())
    } else {
        sender_avatar_url.clone().or(chat_avatar_url.clone())
    };

    let avatar_path = if !cache_plain_avatar && can_persist && key.is_none() {
        if let Some(ref url) = chosen_url {
            let http_client = client.http_client().await;
            ensure_avatar_cached(url, &cache_dir, None, &http_client).await
        } else {
            None
        }
    } else {
        None
    };

    let effective_sender = sender_name
        .or_else(|| {
            fallback_user_name
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
        })
        .unwrap_or_else(|| {
            if sender_id > 0 {
                format!("Пользователь {}", sender_id)
            } else {
                "Собеседник".to_string()
            }
        });

    let effective_title = chat_title.unwrap_or_else(|| {
        if is_group || chat_id < 0 {
            "Чат".to_string()
        } else {
            effective_sender.clone()
        }
    });

    PushNotificationMeta {
        sender_name: effective_sender,
        chat_title: effective_title,
        is_group,
        avatar_url: chosen_url,
        avatar_path,
    }
}

#[cfg(target_os = "android")]
pub fn resolve_contact_info_internal(
    account: i64,
    id: i64,
    rust_app_dir: &str,
) -> (Option<String>, Option<String>) {
    let root = crate::stores::resolve_app_root(rust_app_dir);
    let creds = crate::stores::get_background_creds(rust_app_dir, account as u64);
    let local_id = creds.as_ref().map(|c| c.0).unwrap_or(0);
    let is_encrypted = crate::stores::is_account_encrypted_disk(rust_app_dir, local_id);
    let key = crate::stores::get_crypto_key(local_id);

    if is_encrypted && key.is_none() {
        return (None, None);
    }

    let data_dir = root.join("data").join(local_id.to_string());
    let cache_dir = root.join("cache").join(local_id.to_string());
    let cache_files_dir = cache_dir.join("files");
    let _ = fs::create_dir_all(&cache_files_dir);

    let storage = crate::stores::Storage::new(key);
    let mut resolved_name: Option<String> = None;
    let mut avatar_url: Option<String> = None;

    let contact_path = data_dir.join("contacts").join(id.to_string());
    if let Some(val) = storage.load(&contact_path) {
        resolved_name = extract_contact_name(&val);
        avatar_url = extract_avatar_url(&val);
    }

    if resolved_name.is_none() || avatar_url.is_none() {
        let chat_path = data_dir.join("chats").join(id.to_string()).join("info");
        if let Some(val) = storage.load(&chat_path) {
            if resolved_name.is_none() {
                resolved_name = extract_contact_name(&val);
            }
            if avatar_url.is_none() {
                avatar_url = extract_avatar_url(&val);
            }
        }
    }

    if (resolved_name.is_none() || avatar_url.is_none()) && id != 0 {
        if let Some((local_id, server_user_id, token, identity)) = creds {
            let data_dir_clone = data_dir.clone();
            let contact_path_clone = contact_path.clone();
            let client_proxy = crate::proxy_manager::resolve_account_client_proxy_at(&root, local_id);
            let fetched = std::thread::spawn(move || {
                let rt = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .ok()?;
                rt.block_on(async {
                    tokio::time::timeout(std::time::Duration::from_secs(3), async {
                        let shared_opt = crate::session::manager().client_for(local_id);
                        let reuse_shared = match shared_opt {
                            Some(ref shared) => {
                                shared.is_connected().await
                                    && shared.is_synced().await
                                    && shared.get_user_id().await == Some(server_user_id)
                            }
                            None => false,
                        };

                        let temp_client;
                        let active_client: &rumax::MaxClient = if reuse_shared {
                            shared_opt.as_ref().unwrap()
                        } else {
                            temp_client = rumax::MaxClient::new();
                            temp_client.set_proxy(client_proxy).await;
                            temp_client.set_user_id(server_user_id).await;
                            temp_client.set_token(token).await;
                            if temp_client.connect(identity, true).await.is_err() {
                                return None;
                            }
                            if temp_client.sync(None).await.is_err() {
                                temp_client.disconnect().await;
                                return None;
                            }
                            &temp_client
                        };

                        let mut found_name = None;
                        let mut found_url = None;
                        if id > 0 {
                            if let Ok(resp) = active_client.fetch_contacts(vec![id as u64]).await {
                                if let Some(contacts) = resp.payload.get("contacts").and_then(|c| c.as_array()) {
                                    if let Some(c) = contacts.first() {
                                        let storage = crate::stores::Storage::new(key);
                                        let _ = fs::create_dir_all(data_dir_clone.join("contacts"));
                                        let _ = storage.save(&contact_path_clone, c);
                                        found_name = extract_contact_name(c);
                                        found_url = extract_avatar_url(c);
                                    }
                                }
                            }
                        } else if let Ok(resp) = active_client.get_chats(vec![id]).await {
                            if let Some(chats) = resp.payload.get("chats").and_then(|c| c.as_array()) {
                                if let Some(c) = chats.first() {
                                    let storage = crate::stores::Storage::new(key);
                                    let chat_dir = data_dir_clone.join("chats").join(id.to_string());
                                    let _ = fs::create_dir_all(&chat_dir);
                                    let _ = storage.save(chat_dir.join("info"), c);
                                    found_name = extract_contact_name(c);
                                    found_url = extract_avatar_url(c);
                                }
                            }
                        }
                        if !reuse_shared {
                            active_client.disconnect().await;
                        }
                        Some((found_name, found_url))
                    }).await.ok().flatten()
                })
            }).join().ok().flatten();

            if let Some((name, url)) = fetched {
                if resolved_name.is_none() {
                    resolved_name = name;
                }
                if avatar_url.is_none() {
                    avatar_url = url;
                }
            }
        }
    }

    let mut local_avatar_path: Option<String> = None;
    if let Some(ref url) = avatar_url {
        if let Some(index) = storage.load(cache_dir.join("index")) {
            if let Some(entry) = index.get(url) {
                if let Some(p) = entry.get(0).and_then(|v| v.as_str()) {
                    let f = PathBuf::from(p);
                    if f.exists() {
                        local_avatar_path = Some(f.to_string_lossy().to_string());
                    }
                }
            }
        }

        if local_avatar_path.is_none() {
            let hashed_name = crate::stores::hash(url);
            let cached_file = cache_files_dir.join(&hashed_name);
            if cached_file.exists() {
                local_avatar_path = Some(cached_file.to_string_lossy().to_string());
            } else {
                let url_clone = url.clone();
                let target_file = cached_file.clone();
                let account_proxy = crate::proxy_manager::resolve_effective_proxy_at(&root, Some(local_id));
                let downloaded = std::thread::spawn(move || {
                    let builder = reqwest::blocking::Client::builder()
                        .user_agent(crate::proxy_manager::active_http_user_agent())
                        .timeout(Duration::from_secs(4));
                    let client = crate::proxy_manager::build_blocking_http_client(
                        account_proxy.as_ref(),
                        builder,
                    );
                    let resp = client.get(&url_clone).send().ok()?;
                    if resp.status().is_success() {
                        let bytes = resp.bytes().ok()?;
                        let to_write = if let Some(ref k) = key {
                            crate::stores::Storage::encrypt(&bytes, k).ok()?
                        } else {
                            bytes.to_vec()
                        };
                        let _ = fs::create_dir_all(target_file.parent()?);
                        fs::write(&target_file, to_write).ok()?;
                        Some(target_file.to_string_lossy().to_string())
                    } else {
                        None
                    }
                }).join().ok().flatten();
                local_avatar_path = downloaded;
            }
        }
    }

    (resolved_name, local_avatar_path)
}

#[cfg(target_os = "android")]
#[no_mangle]
pub extern "system" fn Java_me_junioraww_max_AvatarHelper_getAvatarPathNative<'local>(
    mut unowned_env: EnvUnowned<'local>,
    _this: JObject<'local>,
    account: i64,
    id: i64,
    app_dir: JString<'local>,
) -> JString<'local> {
    let res: Result<Option<String>, _> = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let rust_app_dir: String = match unowned_env.with_env(|_env| -> Result<_, jni::errors::Error> {
            let a = app_dir.try_to_string(_env)?;
            Ok(a)
        }).into_outcome() {
            jni::Outcome::Ok(v) => v,
            _ => return None,
        };

        let (_, avatar_path) = resolve_contact_info_internal(account, id, &rust_app_dir);
        avatar_path
    }));

    let path_str = match res {
        Ok(Some(p)) => p,
        _ => return JString::default(),
    };

    match unowned_env.with_env(|_env| _env.new_string(&path_str)).into_outcome() {
        jni::Outcome::Ok(jstr) => jstr,
        _ => JString::default(),
    }
}

#[cfg(target_os = "android")]
#[no_mangle]
pub extern "system" fn Java_me_junioraww_max_ContactHelper_getContactInfoNative<'local>(
    mut unowned_env: EnvUnowned<'local>,
    _this: JObject<'local>,
    account: i64,
    id: i64,
    app_dir: JString<'local>,
) -> JString<'local> {
    let res: Result<Option<String>, _> = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let rust_app_dir: String = match unowned_env.with_env(|_env| -> Result<_, jni::errors::Error> {
            let a = app_dir.try_to_string(_env)?;
            Ok(a)
        }).into_outcome() {
            jni::Outcome::Ok(v) => v,
            _ => return None,
        };

        let (name, avatar_path) = resolve_contact_info_internal(account, id, &rust_app_dir);
        let out = json!({
            "name": name,
            "avatarPath": avatar_path
        });
        Some(out.to_string())
    }));

    let out_str = match res {
        Ok(Some(s)) => s,
        _ => return JString::default(),
    };

    match unowned_env.with_env(|_env| _env.new_string(&out_str)).into_outcome() {
        jni::Outcome::Ok(jstr) => jstr,
        _ => JString::default(),
    }
}

#[cfg(target_os = "android")]
#[no_mangle]
pub extern "system" fn Java_me_junioraww_max_NotificationHelper_isChatMutedNative<'local>(
    mut unowned_env: EnvUnowned<'local>,
    _this: JObject<'local>,
    account: i64,
    chat_id: i64,
    app_dir: JString<'local>,
) -> jboolean {
    let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let rust_app_dir: String = match unowned_env.with_env(|_env| -> Result<_, jni::errors::Error> {
            let a = app_dir.try_to_string(_env)?;
            Ok(a)
        }).into_outcome() {
            jni::Outcome::Ok(v) => v,
            _ => return false,
        };

        let root = crate::stores::resolve_app_root(&rust_app_dir);
        let creds = crate::stores::get_background_creds(&rust_app_dir, account as u64);
        let local_id = creds.as_ref().map(|c| c.0).unwrap_or(0);
        let chat_info_path = root.join("data").join(local_id.to_string()).join("chats").join(chat_id.to_string()).join("info");

        let key = crate::stores::get_crypto_key(local_id);
        let storage = crate::stores::Storage::new(key);
        if let Some(val) = storage.load(&chat_info_path) {
            if let Some(ddu) = val.get("dontDisturbUntil") {
                if let Some(num) = ddu.as_i64() {
                    if num == -1 {
                        return true;
                    }
                    if num > 0 {
                        let now = chrono::Utc::now().timestamp_millis();
                        if num > now {
                            return true;
                        }
                    }
                }
            }
        }

        false
    }));

    res.unwrap_or(false)
}

#[cfg(target_os = "android")]
fn check_user_setting_enabled(
    unowned_env: &mut EnvUnowned<'_>,
    account: i64,
    app_dir: &JString<'_>,
    setting_key: &str,
) -> jboolean {
    let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let rust_app_dir: String = match unowned_env
            .with_env(|env| -> Result<_, jni::errors::Error> { app_dir.try_to_string(env) })
            .into_outcome()
        {
            jni::Outcome::Ok(v) => v,
            _ => return true,
        };

        let root = crate::stores::resolve_app_root(&rust_app_dir);
        let creds = crate::stores::get_background_creds(&rust_app_dir, account as u64);
        let local_id = creds.as_ref().map(|c| c.0).unwrap_or(account as u64);
        let user_settings_path = root.join("data").join(local_id.to_string()).join("user_settings");

        let key = crate::stores::get_crypto_key(local_id);
        let storage = crate::stores::Storage::new(key);
        if let Some(val) = storage.load(&user_settings_path) {
            if let Some(val_str) = val.get(setting_key).and_then(|v| v.as_str()) {
                if val_str == "OFF" {
                    return false;
                }
            }
        }
        true
    }));

    res.unwrap_or(true)
}

#[cfg(target_os = "android")]
#[no_mangle]
pub extern "system" fn Java_me_junioraww_max_NotificationHelper_isNotificationsEnabledNative<'local>(
    mut unowned_env: EnvUnowned<'local>,
    _this: JObject<'local>,
    account: i64,
    app_dir: JString<'local>,
) -> jboolean {
    check_user_setting_enabled(&mut unowned_env, account, &app_dir, "CHATS_PUSH_NOTIFICATION")
}

#[cfg(target_os = "android")]
#[no_mangle]
pub extern "system" fn Java_me_junioraww_max_CallNotificationManager_isCallNotificationsEnabledNative<'local>(
    mut unowned_env: EnvUnowned<'local>,
    _this: JObject<'local>,
    account: i64,
    app_dir: JString<'local>,
) -> jboolean {
    check_user_setting_enabled(&mut unowned_env, account, &app_dir, "M_CALL_PUSH_NOTIFICATION")
}

#[cfg(target_os = "android")]
#[no_mangle]
pub extern "system" fn Java_me_junioraww_max_NotificationHelper_isChatGroupNative<'local>(
    mut unowned_env: EnvUnowned<'local>,
    _this: JObject<'local>,
    account: i64,
    chat_id: i64,
    app_dir: JString<'local>,
) -> jboolean {
    let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let rust_app_dir: String = match unowned_env.with_env(|_env| -> Result<_, jni::errors::Error> {
            let a = app_dir.try_to_string(_env)?;
            Ok(a)
        }).into_outcome() {
            jni::Outcome::Ok(v) => v,
            _ => return chat_id < 0,
        };

        let root = crate::stores::resolve_app_root(&rust_app_dir);
        let creds = crate::stores::get_background_creds(&rust_app_dir, account as u64);
        let local_id = creds.as_ref().map(|c| c.0).unwrap_or(account as u64);
        let chat_info_path = root.join("data").join(local_id.to_string()).join("chats").join(chat_id.to_string()).join("info");

        let key = crate::stores::get_crypto_key(local_id);
        let storage = crate::stores::Storage::new(key);
        if let Some(val) = storage.load(&chat_info_path) {
            if let Some(t) = val.get("type").and_then(|v| v.as_str()) {
                if t == "DIALOG" {
                    return false;
                }
                return true;
            }
        }

        chat_id < 0
    }));

    res.unwrap_or(chat_id < 0)
}

#[cfg(target_os = "android")]
#[no_mangle]
pub extern "system" fn Java_me_junioraww_max_NotificationHelper_isAccountPrivacyActiveNative<'local>(
    mut unowned_env: EnvUnowned<'local>,
    _this: JObject<'local>,
    account: i64,
    app_dir: JString<'local>,
) -> jboolean {
    let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let rust_app_dir: String = match unowned_env.with_env(|_env| -> Result<_, jni::errors::Error> {
            let a = app_dir.try_to_string(_env)?;
            Ok(a)
        }).into_outcome() {
            jni::Outcome::Ok(v) => v,
            _ => return false,
        };

        crate::stores::is_account_privacy_active_disk(&rust_app_dir, account as u64)
    }));

    res.unwrap_or(false)
}

#[cfg(target_os = "android")]
#[no_mangle]
pub extern "system" fn Java_me_junioraww_max_NotificationHelper_resolveAccountForChatNative<'local>(
    mut unowned_env: EnvUnowned<'local>,
    _this: JObject<'local>,
    chat_id: i64,
    app_dir: JString<'local>,
) -> jlong {
    let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let rust_app_dir: String = match unowned_env.with_env(|_env| -> Result<_, jni::errors::Error> {
            let a = app_dir.try_to_string(_env)?;
            Ok(a)
        }).into_outcome() {
            jni::Outcome::Ok(v) => v,
            _ => return 0,
        };

        crate::stores::resolve_account_for_chat(&rust_app_dir, chat_id) as i64
    }));

    res.unwrap_or(0)
}

#[cfg(target_os = "android")]
#[no_mangle]
pub extern "system" fn Java_me_junioraww_max_NotificationHelper_resolveLocalAccountNative<'local>(
    mut unowned_env: EnvUnowned<'local>,
    _this: JObject<'local>,
    account: i64,
    app_dir: JString<'local>,
) -> jlong {
    if account <= 0 {
        return 0;
    }
    let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let rust_app_dir: String = match unowned_env.with_env(|_env| -> Result<_, jni::errors::Error> {
            let a = app_dir.try_to_string(_env)?;
            Ok(a)
        }).into_outcome() {
            jni::Outcome::Ok(v) => v,
            _ => return account,
        };

        crate::stores::get_background_creds(&rust_app_dir, account as u64)
            .map(|c| c.0 as i64)
            .unwrap_or(account)
    }));

    res.unwrap_or(account)
}

#[cfg(target_os = "android")]
#[no_mangle]
pub extern "system" fn Java_me_junioraww_max_NotificationHelper_isAccountEncryptedNative<'local>(
    mut unowned_env: EnvUnowned<'local>,
    _this: JObject<'local>,
    account: i64,
    app_dir: JString<'local>,
) -> jboolean {
    if account <= 0 {
        return false;
    }
    let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let rust_app_dir: String = match unowned_env.with_env(|_env| -> Result<_, jni::errors::Error> {
            let a = app_dir.try_to_string(_env)?;
            Ok(a)
        }).into_outcome() {
            jni::Outcome::Ok(v) => v,
            _ => return false,
        };

        let local_id = crate::stores::get_background_creds(&rust_app_dir, account as u64)
            .map(|c| c.0)
            .unwrap_or(account as u64);
        crate::stores::is_account_encrypted_disk(&rust_app_dir, local_id)
    }));

    res.unwrap_or(false)
}

#[cfg(target_os = "android")]
#[no_mangle]
pub extern "system" fn Java_me_junioraww_max_NotificationHelper_getAccountLabelNative<'local>(
    mut unowned_env: EnvUnowned<'local>,
    _this: JObject<'local>,
    account: i64,
    app_dir: JString<'local>,
) -> jni::sys::jstring {
    let mut label = String::new();
    if account > 0 {
        if let jni::Outcome::Ok(rust_app_dir) = unowned_env.with_env(|env| -> Result<String, jni::errors::Error> {
            app_dir.try_to_string(env)
        }).into_outcome() {
            label = crate::stores::accounts::get_account_label_disk(&rust_app_dir, account as u64);
        }
    }
    match unowned_env.with_env(|env| -> Result<jni::sys::jstring, jni::errors::Error> {
        Ok(env.new_string(&label)?.into_raw())
    }).into_outcome() {
        jni::Outcome::Ok(s) => s,
        _ => std::ptr::null_mut(),
    }
}

#[cfg(target_os = "android")]
#[no_mangle]
pub extern "system" fn Java_me_junioraww_max_CallNotificationManager_isAccountPrivacyActiveNative<'local>(
    unowned_env: EnvUnowned<'local>,
    this: JObject<'local>,
    account: i64,
    app_dir: JString<'local>,
) -> jboolean {
    Java_me_junioraww_max_NotificationHelper_isAccountPrivacyActiveNative(unowned_env, this, account, app_dir)
}

#[cfg(target_os = "android")]
use tauri::Emitter;

pub static GLOBAL_APP_HANDLE: std::sync::OnceLock<tauri::AppHandle> = std::sync::OnceLock::new();
static PENDING_OPEN_CHAT: std::sync::atomic::AtomicI64 = std::sync::atomic::AtomicI64::new(0);
static PENDING_OPEN_ACCOUNT: std::sync::atomic::AtomicI64 = std::sync::atomic::AtomicI64::new(0);
static PENDING_CALL_ACTION: std::sync::Mutex<Option<serde_json::Value>> = std::sync::Mutex::new(None);

pub fn set_app_handle(handle: tauri::AppHandle) {
    let _ = GLOBAL_APP_HANDLE.set(handle);
}

#[tauri::command]
pub fn check_pending_open_chat() -> Option<serde_json::Value> {
    let chat_id = PENDING_OPEN_CHAT.swap(0, std::sync::atomic::Ordering::SeqCst);
    let account = PENDING_OPEN_ACCOUNT.swap(0, std::sync::atomic::Ordering::SeqCst);
    if chat_id != 0 {
        Some(serde_json::json!({
            "chatId": chat_id,
            "accountId": account,
        }))
    } else {
        None
    }
}

#[cfg(target_os = "android")]
#[tauri::command]
pub async fn set_app_locked(locked: bool) -> Result<(), String> {
    if let Some(vm) = GLOBAL_JVM.get() {
        let _ = vm.attach_current_thread(|env| -> Result<(), jni::errors::Error> {
            let app_state_class = env.find_class(jni_str!("me/junioraww/max/AppState"))?;
            env.call_static_method(
                app_state_class,
                jni_str!("setAppLocked"),
                jni_sig!("(Z)V"),
                &[jni::objects::JValue::Bool(locked)],
            )?;
            Ok(())
        });
    }
    Ok(())
}

#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn set_app_locked(_locked: bool) -> Result<(), String> {
    Ok(())
}

#[cfg(target_os = "android")]
#[tauri::command]
pub async fn reset_locked_notification_counter(account: i64) -> Result<(), String> {
    if let Some(vm) = GLOBAL_JVM.get() {
        let _ = vm.attach_current_thread(|env| -> Result<(), jni::errors::Error> {
            let notif_class = env.find_class(jni_str!("me/junioraww/max/NotificationHelper"))?;
            let main_class = env.find_class(jni_str!("me/junioraww/max/MainActivity"))?;
            let ctx_obj = env.call_static_method(
                main_class,
                jni_str!("getApplicationContextStatic"),
                jni_sig!("()Landroid/content/Context;"),
                &[],
            )?.l()?;
            if !ctx_obj.is_null() {
                env.call_static_method(
                    notif_class,
                    jni_str!("resetSecurePrivacyNotification"),
                    jni_sig!("(Landroid/content/Context;J)V"),
                    &[jni::objects::JValue::Object(&ctx_obj), jni::objects::JValue::Long(account)],
                )?;
            }
            Ok(())
        });
    }
    Ok(())
}

#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn reset_locked_notification_counter(_account: i64) -> Result<(), String> {
    Ok(())
}

#[tauri::command]
pub fn check_pending_call_action() -> Option<serde_json::Value> {
    PENDING_CALL_ACTION.lock().ok().and_then(|mut guard| guard.take())
}

#[cfg(target_os = "android")]
#[no_mangle]
pub extern "system" fn Java_me_junioraww_max_MainActivity_notifyChatClickedNative<'local>(
    _unowned_env: EnvUnowned<'local>,
    _this: JObject<'local>,
    chat_id: i64,
    account: i64,
) {
    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        PENDING_OPEN_CHAT.store(chat_id, std::sync::atomic::Ordering::SeqCst);
        if account != 0 {
            PENDING_OPEN_ACCOUNT.store(account, std::sync::atomic::Ordering::SeqCst);
        }
        if let Some(app) = GLOBAL_APP_HANDLE.get() {
            let payload = serde_json::json!({
                "chatId": chat_id,
                "accountId": account,
            });
            let _ = app.emit("open_chat", payload);
        }
    }));
}

#[cfg(target_os = "android")]
#[no_mangle]
pub extern "system" fn Java_me_junioraww_max_MainActivity_notifyAppResumedNative<'local>(
    _unowned_env: EnvUnowned<'local>,
    _this: JObject<'local>,
) {
    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        if let Some(app) = GLOBAL_APP_HANDLE.get() {
            let _ = app.emit("app-resumed", ());
        }
    }));
}

#[cfg(target_os = "android")]
#[no_mangle]
pub extern "system" fn Java_me_junioraww_max_MainActivity_notifyCallActionNative<'local>(
    mut unowned_env: EnvUnowned<'local>,
    _this: JObject<'local>,
    action: JString<'local>,
    payload: JString<'local>,
) {
    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let (action_str, payload_str) = match unowned_env.with_env(|env| -> Result<_, jni::errors::Error> {
            let a = action.try_to_string(env)?;
            let p = payload.try_to_string(env)?;
            Ok((a, p))
        }).into_outcome() {
            jni::Outcome::Ok(pair) => pair,
            _ => return,
        };

        let action_val = serde_json::json!({
            "action": action_str,
            "payload": payload_str
        });

        if let Ok(mut guard) = PENDING_CALL_ACTION.lock() {
            *guard = Some(action_val.clone());
        }

        if let Some(app) = GLOBAL_APP_HANDLE.get() {
            let _ = app.emit("native_call_action", action_val);
        }
    }));
}

pub async fn send_call_reject(
    vcp_str: Option<&str>,
    endpoint_opt: Option<&str>,
    conversation_id_opt: Option<&str>,
) -> Result<(), String> {
    let mut ws_url = String::new();
    if let Some(endpoint) = endpoint_opt {
        if endpoint.contains("userId=") || endpoint.contains("token=") {
            if let Ok(mut u) = url::Url::parse(endpoint) {
                if let Some(cid) = conversation_id_opt {
                    if !cid.is_empty() && !endpoint.contains("conversationId=") {
                        u.query_pairs_mut().append_pair("conversationId", cid);
                    }
                }
                ws_url = u.to_string();
            } else {
                ws_url = endpoint.to_string();
            }
        }
    }

    if ws_url.is_empty() {
        if let Some(vcp) = vcp_str {
            if let Ok(parsed) = crate::commands::decode_call_push(vcp.to_string()) {
                let base = parsed.get("wse")
                    .or_else(|| parsed.get("wsEndpoint"))
                    .or_else(|| parsed.get("endpoint"))
                    .or_else(|| parsed.get("ws2url"))
                    .and_then(|v| v.as_str());

                if let Some(base_str) = base {
                    let mut url = if !base_str.starts_with("ws://") && !base_str.starts_with("wss://") {
                        url::Url::parse(&format!("wss://{}", base_str)).map_err(|e| e.to_string())?
                    } else {
                        url::Url::parse(base_str).map_err(|e| e.to_string())?
                    };

                    let token = parsed.get("tkn").or_else(|| parsed.get("token")).and_then(|v| v.as_str()).unwrap_or("");
                    let trnu = parsed.get("trnu").or_else(|| parsed.get("turnUser")).and_then(|v| v.as_str()).unwrap_or("");
                    let user_id = trnu.split(':').last().unwrap_or("");
                    let mut conv_id = parsed.get("cid").or_else(|| parsed.get("conversationId")).and_then(|v| {
                        if let Some(s) = v.as_str() {
                            Some(s.to_string())
                        } else if let Some(n) = v.as_u64() {
                            Some(n.to_string())
                        } else if let Some(n) = v.as_i64() {
                            Some(n.to_string())
                        } else {
                            None
                        }
                    }).unwrap_or_default();

                    if conv_id.is_empty() {
                        if let Some(cid) = conversation_id_opt {
                            conv_id = cid.to_string();
                        }
                    }

                    {
                        let mut q = url.query_pairs_mut();
                        if !user_id.is_empty() {
                            q.append_pair("userId", user_id);
                        }
                        if !conv_id.is_empty() {
                            q.append_pair("conversationId", &conv_id);
                        }
                        if !token.is_empty() {
                            q.append_pair("token", token);
                        }
                        q.append_pair("version", "5");
                        q.append_pair("capabilities", "3c02f");
                        q.append_pair("platform", "ANDROID");
                        q.append_pair("clientType", "ONE_ME");
                        q.append_pair("appVersion", "sdk-0.2.1.3");
                        q.append_pair("osVersion", "34");
                        q.append_pair("device", "Android/Unknown");
                    }
                    ws_url = url.to_string();
                }
            }
        }
    }

    if ws_url.is_empty() {
        return Err("No endpoint available for rejection".into());
    }

    let target_url = url::Url::parse(&ws_url).map_err(|e| e.to_string())?;
    let connect = yawc::WebSocket::connect(target_url);
    let mut ws = tokio::time::timeout(std::time::Duration::from_secs(5), connect)
        .await
        .map_err(|_| "Connect timeout".to_string())?
        .map_err(|e| format!("Connect error: {e}"))?;

    use futures_util::SinkExt;
    let reject_msg = serde_json::json!({
        "command": "hangup",
        "sequence": 1,
        "reason": "REJECTED"
    }).to_string();

    let _ = ws.send(yawc::FrameView::text(reject_msg)).await;
    tokio::time::sleep(std::time::Duration::from_millis(250)).await;
    let _ = ws.close().await;

    Ok(())
}

#[tauri::command]
pub async fn reject_call(
    vcp: Option<String>,
    endpoint: Option<String>,
    conversation_id: Option<String>,
) -> Result<(), String> {
    send_call_reject(vcp.as_deref(), endpoint.as_deref(), conversation_id.as_deref()).await
}

#[cfg(target_os = "android")]
#[no_mangle]
pub extern "system" fn Java_me_junioraww_max_CallDismissReceiver_rejectCallNative<'local>(
    mut unowned_env: EnvUnowned<'local>,
    _class: jni::objects::JClass<'local>,
    vcp: JString<'local>,
    conversation_id: JString<'local>,
) {
    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let (vcp_str, cid_str) = match unowned_env.with_env(|env| {
            let v = vcp.try_to_string(env)?;
            let c = conversation_id.try_to_string(env)?;
            Ok::<_, jni::errors::Error>((v, c))
        }).into_outcome() {
            jni::Outcome::Ok(pair) => pair,
            _ => return,
        };
        if vcp_str.is_empty() && cid_str.is_empty() {
            return;
        }

        let rt = match tokio::runtime::Builder::new_current_thread().enable_all().build() {
            Ok(r) => r,
            Err(_) => return,
        };

        rt.block_on(async move {
            let _ = send_call_reject(Some(&vcp_str), None, Some(&cid_str)).await;
        });
    }));
}

#[cfg(target_os = "android")]
pub static GLOBAL_JVM: std::sync::OnceLock<jni::JavaVM> = std::sync::OnceLock::new();
#[cfg(target_os = "android")]
static GLOBAL_NOTIFICATION_CLASS: std::sync::OnceLock<jni::refs::Global<jni::objects::JClass<'static>>> = std::sync::OnceLock::new();
#[cfg(target_os = "android")]
pub static GLOBAL_MAIN_ACTIVITY_CLASS: std::sync::OnceLock<jni::refs::Global<jni::objects::JClass<'static>>> = std::sync::OnceLock::new();
#[cfg(target_os = "android")]
static GLOBAL_CALL_MGR_CLASS: std::sync::OnceLock<jni::refs::Global<jni::objects::JClass<'static>>> = std::sync::OnceLock::new();
#[cfg(target_os = "android")]
pub static GLOBAL_BG_SERVICE_CLASS: std::sync::OnceLock<jni::refs::Global<jni::objects::JClass<'static>>> = std::sync::OnceLock::new();
#[cfg(target_os = "android")]
pub static GLOBAL_DISPATCHER_CLASS: std::sync::OnceLock<jni::refs::Global<jni::objects::JClass<'static>>> = std::sync::OnceLock::new();

#[cfg(target_os = "android")]
pub fn init_jni_globals(env: &mut jni::Env<'_>) -> Result<(), jni::errors::Error> {
    if GLOBAL_JVM.get().is_none() {
        let vm = env.get_java_vm()?;
        let _ = GLOBAL_JVM.set(vm);
    }
    if GLOBAL_NOTIFICATION_CLASS.get().is_none() {
        if let Ok(helper_class) = env.find_class(jni_str!("me/junioraww/max/NotificationHelper")) {
            if let Ok(global_helper) = env.new_global_ref(helper_class) {
                let _ = GLOBAL_NOTIFICATION_CLASS.set(global_helper);
            }
        }
    }
    if GLOBAL_MAIN_ACTIVITY_CLASS.get().is_none() {
        if let Ok(main_activity_class) = env.find_class(jni_str!("me/junioraww/max/MainActivity")) {
            if let Ok(global_main) = env.new_global_ref(main_activity_class) {
                let _ = GLOBAL_MAIN_ACTIVITY_CLASS.set(global_main);
            }
        }
    }
    if GLOBAL_CALL_MGR_CLASS.get().is_none() {
        if let Ok(call_mgr_class) = env.find_class(jni_str!("me/junioraww/max/CallNotificationManager")) {
            if let Ok(global_call_mgr) = env.new_global_ref(call_mgr_class) {
                let _ = GLOBAL_CALL_MGR_CLASS.set(global_call_mgr);
            }
        }
    }
    if GLOBAL_BG_SERVICE_CLASS.get().is_none() {
        if let Ok(bg_class) = env.find_class(jni_str!("me/junioraww/max/MaxBackgroundService")) {
            if let Ok(global_bg) = env.new_global_ref(bg_class) {
                let _ = GLOBAL_BG_SERVICE_CLASS.set(global_bg);
            }
        }
    }
    if GLOBAL_DISPATCHER_CLASS.get().is_none() {
        if let Ok(disp_class) = env.find_class(jni_str!("me/junioraww/max/NotificationDispatcher")) {
            if let Ok(global_disp) = env.new_global_ref(disp_class) {
                let _ = GLOBAL_DISPATCHER_CLASS.set(global_disp);
            }
        }
    }
    Ok(())
}

#[cfg(target_os = "android")]
#[no_mangle]
pub extern "system" fn Java_me_junioraww_max_MainActivity_initJni<'local>(
    mut unowned_env: EnvUnowned<'local>,
    _this: JObject<'local>,
) {
    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let _ = unowned_env.with_env(|env| -> Result<(), jni::errors::Error> {
            init_jni_globals(env)?;
            android_log(4, "MaxPlusJNI", "initJni: globals initialized");
            Ok(())
        });
    }));
}

#[cfg(target_os = "android")]
#[no_mangle]
pub extern "system" fn Java_me_junioraww_max_MainActivity_notifyScreenCaptureResultNative<'local>(
    mut _unowned_env: EnvUnowned<'local>,
    _this: JObject<'local>,
    success: jboolean,
    port: i32,
    width: i32,
    height: i32,
) {
    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        crate::screen_capture::on_screen_capture_result(success, port, width, height);
    }));
}

#[cfg(target_os = "android")]
#[no_mangle]
pub extern "system" fn Java_me_junioraww_max_MainActivity_notifyScreenCaptureStoppedNative<'local>(
    mut _unowned_env: EnvUnowned<'local>,
    _this: JObject<'local>,
) {
    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        crate::screen_capture::on_screen_capture_stopped();
    }));
}

#[cfg(target_os = "android")]
#[tauri::command]
pub async fn show_notification(
    chat_id: i64,
    title: String,
    text: String,
    sender_id: String,
    account: i64,
    sender_name: Option<String>,
    is_group: Option<bool>,
) -> Result<(), String> {
    if !crate::daemon::is_app_foreground() && crate::daemon::is_daemon_running() {
        return Ok(());
    }
    let sender_name_val = sender_name.unwrap_or_else(|| title.clone());
    let is_group_val = is_group.unwrap_or_else(|| chat_id < 0);
    android_log(
        3,
        "MaxPlusJNI",
        &format!(
            "show_notification: chat_id={}, title={}, sender_id={}, account={}, sender_name={}, is_group={}",
            chat_id, title, sender_id, account, sender_name_val, is_group_val
        ),
    );
    if let (Some(vm), Some(global_class)) = (GLOBAL_JVM.get(), GLOBAL_NOTIFICATION_CLASS.get()) {
        let res = vm.attach_current_thread(|env| -> Result<(), jni::errors::Error> {
            let j_title = env.new_string(&title)?;
            let j_text = env.new_string(&text)?;
            let j_sender = env.new_string(&sender_id)?;
            let j_sender_name = env.new_string(&sender_name_val)?;

            let j_title_obj = JObject::from(j_title);
            let j_text_obj = JObject::from(j_text);
            let j_sender_obj = JObject::from(j_sender);
            let j_sender_name_obj = JObject::from(j_sender_name);

            env.call_static_method(
                global_class,
                jni_str!("showNotificationDirect"),
                jni_sig!("(JLjava/lang/String;Ljava/lang/String;Ljava/lang/String;JLjava/lang/String;Z)V"),
                &[
                    jni::objects::JValue::Long(chat_id),
                    jni::objects::JValue::Object(&j_title_obj),
                    jni::objects::JValue::Object(&j_text_obj),
                    jni::objects::JValue::Object(&j_sender_obj),
                    jni::objects::JValue::Long(account),
                    jni::objects::JValue::Object(&j_sender_name_obj),
                    jni::objects::JValue::Bool(is_group_val),
                ],
            )?;
            Ok(())
        });
        match res {
            Ok(()) => {
                android_log(3, "MaxPlusJNI", "showNotificationDirect succeeded");
            }
            Err(e) => {
                android_log(6, "MaxPlusJNI", &format!("showNotificationDirect JNI call error: {:?}", e));
            }
        }
    } else {
        android_log(5, "MaxPlusJNI", "show_notification: GLOBAL_JVM or GLOBAL_NOTIFICATION_CLASS is None");
    }
    Ok(())
}

#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn show_notification(
    _chat_id: i64,
    _title: String,
    _text: String,
    _sender_id: String,
    _account: i64,
    _sender_name: Option<String>,
    _is_group: Option<bool>,
) -> Result<(), String> {
    Ok(())
}

#[cfg(target_os = "android")]
#[tauri::command]
pub async fn cancel_notification(chat_id: i64, account_id: Option<i64>) -> Result<(), String> {
    let account = account_id.unwrap_or(0);
    android_log(3, "MaxPlusJNI", &format!("cancel_notification: account={}, chat_id={}", account, chat_id));
    if let (Some(vm), Some(global_class)) = (GLOBAL_JVM.get(), GLOBAL_NOTIFICATION_CLASS.get()) {
        let res = vm.attach_current_thread(|env| -> Result<(), jni::errors::Error> {
            env.call_static_method(
                global_class,
                jni_str!("cancelNotificationDirect"),
                jni_sig!("(JJ)V"),
                &[
                    jni::objects::JValue::Long(account),
                    jni::objects::JValue::Long(chat_id),
                ],
            )?;
            Ok(())
        });
        match res {
            Ok(()) => {
                android_log(3, "MaxPlusJNI", "cancelNotificationDirect succeeded");
            }
            Err(e) => {
                android_log(6, "MaxPlusJNI", &format!("cancelNotificationDirect JNI call error: {:?}", e));
            }
        }
    } else {
        android_log(5, "MaxPlusJNI", "cancel_notification: GLOBAL_JVM or GLOBAL_NOTIFICATION_CLASS is None");
    }
    Ok(())
}

#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn cancel_notification(_chat_id: i64, _account_id: Option<i64>) -> Result<(), String> {
    Ok(())
}

#[cfg(target_os = "android")]
#[tauri::command]
pub async fn reset_privacy_notifications(account_id: Option<i64>) -> Result<(), String> {
    let account = account_id.unwrap_or(0);
    if let (Some(vm), Some(global_class)) = (GLOBAL_JVM.get(), GLOBAL_NOTIFICATION_CLASS.get()) {
        let _ = vm.attach_current_thread(|env| -> Result<(), jni::errors::Error> {
            env.call_static_method(
                global_class,
                jni_str!("resetPrivacyNotificationsDirect"),
                jni_sig!("(J)V"),
                &[jni::objects::JValue::Long(account)],
            )?;
            Ok(())
        });
    }
    Ok(())
}

#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn reset_privacy_notifications(_account_id: Option<i64>) -> Result<(), String> {
    Ok(())
}

#[cfg(target_os = "android")]
#[tauri::command]
pub async fn update_call_notification_config(sound: bool, vibration: bool, enabled: Option<bool>) -> Result<(), String> {
    let is_enabled = enabled.unwrap_or(true);
    if let (Some(vm), Some(mgr_class)) = (GLOBAL_JVM.get(), GLOBAL_CALL_MGR_CLASS.get()) {
        let _ = vm.attach_current_thread(|env| -> Result<(), jni::errors::Error> {
            env.call_static_method(
                mgr_class,
                jni_str!("syncCallSettings"),
                jni_sig!("(ZZZ)V"),
                &[
                    jni::objects::JValue::Bool(sound),
                    jni::objects::JValue::Bool(vibration),
                    jni::objects::JValue::Bool(is_enabled),
                ],
            )?;
            Ok(())
        });
    }
    Ok(())
}

#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn update_call_notification_config(_sound: bool, _vibration: bool, _enabled: Option<bool>) -> Result<(), String> {
    Ok(())
}

#[cfg(target_os = "android")]
#[tauri::command]
pub async fn cancel_call_notification() -> Result<(), String> {
    if let (Some(vm), Some(mgr_class)) = (GLOBAL_JVM.get(), GLOBAL_CALL_MGR_CLASS.get()) {
        let _ = vm.attach_current_thread(|env| -> Result<(), jni::errors::Error> {
            env.call_static_method(
                mgr_class,
                jni_str!("cancelCallNotificationFromNative"),
                jni_sig!("()V"),
                &[],
            )?;
            Ok(())
        });
    }
    Ok(())
}

#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn cancel_call_notification() -> Result<(), String> {
    Ok(())
}

#[cfg(target_os = "android")]
#[tauri::command]
pub async fn show_ongoing_call_notification(
    peer_id: i64,
    peer_name: String,
    start_time: Option<i64>,
    start_time_ms: Option<i64>,
    account: i64,
) -> Result<(), String> {
    let actual_start_time = start_time
        .or(start_time_ms)
        .unwrap_or_else(|| chrono::Utc::now().timestamp_millis());

    if let (Some(vm), Some(mgr_class)) = (GLOBAL_JVM.get(), GLOBAL_CALL_MGR_CLASS.get()) {
        let res = vm.attach_current_thread(|env| -> Result<(), jni::errors::Error> {
            let j_name = env.new_string(&peer_name)?;
            let j_name_obj = JObject::from(j_name);
            env.call_static_method(
                mgr_class,
                jni_str!("showOngoingCallNotificationFromNative"),
                jni_sig!("(JLjava/lang/String;JJ)V"),
                &[
                    jni::objects::JValue::Long(peer_id),
                    jni::objects::JValue::Object(&j_name_obj),
                    jni::objects::JValue::Long(actual_start_time),
                    jni::objects::JValue::Long(account),
                ],
            )?;
            Ok(())
        });
        if let Err(e) = res {
            android_log(6, "MaxPlusJNI", &format!("showOngoingCallNotificationFromNative error: {:?}", e));
        }
    }
    Ok(())
}

#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn show_ongoing_call_notification(
    _peer_id: i64,
    _peer_name: String,
    _start_time: Option<i64>,
    _start_time_ms: Option<i64>,
    _account: i64,
) -> Result<(), String> {
    Ok(())
}

#[cfg(target_os = "android")]
#[tauri::command]
pub async fn cancel_ongoing_call_notification() -> Result<(), String> {
    if let (Some(vm), Some(mgr_class)) = (GLOBAL_JVM.get(), GLOBAL_CALL_MGR_CLASS.get()) {
        let _ = vm.attach_current_thread(|env| -> Result<(), jni::errors::Error> {
            env.call_static_method(
                mgr_class,
                jni_str!("cancelOngoingCallNotificationFromNative"),
                jni_sig!("()V"),
                &[],
            )?;
            Ok(())
        });
    }
    Ok(())
}

#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn cancel_ongoing_call_notification() -> Result<(), String> {
    Ok(())
}

#[cfg(target_os = "android")]
#[tauri::command]
pub fn is_standalone_mode() -> bool {
    if let Some(vm) = GLOBAL_JVM.get() {
        let res = vm.attach_current_thread(|env| -> Result<bool, jni::errors::Error> {
            let main_class = env.find_class(jni_str!("me/junioraww/max/MainActivity"))?;
            let is_standalone = env.call_static_method(
                main_class,
                jni_str!("isStandaloneBuild"),
                jni_sig!("()Z"),
                &[],
            )?.z()?;
            Ok(is_standalone)
        });
        return res.unwrap_or(true);
    }
    true
}

#[cfg(target_os = "android")]
#[tauri::command]
pub fn get_push_token() -> Option<String> {
    if let Some(vm) = GLOBAL_JVM.get() {
        let res = vm.attach_current_thread(|env| -> Result<Option<String>, jni::errors::Error> {
            let main_class = env.find_class(jni_str!("me/junioraww/max/MainActivity"))?;
            let token_jobj = env.call_static_method(
                main_class,
                jni_str!("getPushTokenStatic"),
                jni_sig!("()Ljava/lang/String;"),
                &[],
            )?.l()?;
            if token_jobj.is_null() {
                return Ok(None);
            }
            let token_jstr: JString = env.cast_local::<JString>(token_jobj)?;
            let token = token_jstr.try_to_string(env).ok();
            Ok(token)
        });
        return res.unwrap_or(None);
    }
    None
}

#[cfg(not(target_os = "android"))]
#[tauri::command]
pub fn is_standalone_mode() -> bool {
    true
}

#[cfg(not(target_os = "android"))]
#[tauri::command]
pub fn get_push_token() -> Option<String> {
    None
}

