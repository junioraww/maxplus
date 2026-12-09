use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use tauri::{Emitter, Manager};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShareItem {
    pub path: String,
    pub name: Option<String>,
    pub mime_type: String,
    #[serde(default)]
    pub size: u64,
    #[serde(default)]
    pub is_video: bool,
    #[serde(default)]
    pub is_image: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SharePayload {
    #[serde(default)]
    pub items: Vec<ShareItem>,
    pub text: Option<String>,
    pub subject: Option<String>,
    #[serde(default)]
    pub source: String,
}

static PENDING_SHARE: LazyLock<Mutex<Option<SharePayload>>> = LazyLock::new(|| Mutex::new(None));

fn has_meaningful_content(payload: &SharePayload) -> bool {
    !payload.items.is_empty()
        || payload
            .text
            .as_deref()
            .is_some_and(|t| !t.trim().is_empty())
}

pub fn enqueue_share(app: Option<&tauri::AppHandle>, payload: SharePayload) {
    if !has_meaningful_content(&payload) {
        return;
    }

    if let Ok(mut guard) = PENDING_SHARE.lock() {
        *guard = Some(payload.clone());
    }

    #[cfg(target_os = "android")]
    let fallback_app = crate::notifications::GLOBAL_APP_HANDLE.get();
    #[cfg(not(target_os = "android"))]
    let fallback_app: Option<&tauri::AppHandle> = None;

    if let Some(handle) = app.or(fallback_app) {
        let _ = handle.emit("native-share-received", &payload);
    }
}

pub fn normalize_file_arg(raw: &str) -> Option<PathBuf> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.starts_with('-') {
        return None;
    }
    if trimmed.starts_with("file://") {
        if let Ok(url) = url::Url::parse(trimmed) {
            if let Ok(path) = url.to_file_path() {
                if path.is_file() {
                    return Some(path);
                }
            }
        }
        return None;
    }
    if trimmed.contains("://") {
        return None;
    }
    let path = PathBuf::from(trimmed);
    if path.is_file() {
        Some(path)
    } else {
        None
    }
}

pub fn enqueue_desktop_paths(app: Option<&tauri::AppHandle>, raw_paths: Vec<String>, source: &str) {
    let mut items = Vec::new();
    for raw in raw_paths {
        let Some(path) = normalize_file_arg(&raw) else {
            continue;
        };
        let path_str = path.to_string_lossy().into_owned();
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .map(|s| s.to_string());
        let mime_type = mime_guess::from_path(&path)
            .first_or_octet_stream()
            .to_string();
        let is_gif = mime_type == "image/gif";
        let is_video = mime_type.starts_with("video/") || is_gif;
        let is_image = mime_type.starts_with("image/") && !is_gif;
        let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);

        items.push(ShareItem {
            path: path_str,
            name,
            mime_type,
            size,
            is_video,
            is_image,
        });
    }

    if !items.is_empty() {
        enqueue_share(
            app,
            SharePayload {
                items,
                text: None,
                subject: None,
                source: source.to_string(),
            },
        );
    }
}

#[tauri::command]
pub async fn consume_pending_share() -> Result<Option<SharePayload>, String> {
    Ok(PENDING_SHARE
        .lock()
        .ok()
        .and_then(|mut guard| guard.take()))
}

#[tauri::command]
pub async fn clear_shared_intake_cache(app: tauri::AppHandle) -> Result<(), String> {
    let Ok(cache_dir) = app.path().app_cache_dir() else {
        return Ok(());
    };
    let intake_dir = Path::new(&cache_dir).join("shared_intake");
    if intake_dir.exists() {
        let _ = tokio::fs::remove_dir_all(&intake_dir).await;
    }
    Ok(())
}

#[cfg(target_os = "android")]
#[no_mangle]
pub extern "system" fn Java_me_junioraww_max_ShareBridge_notifyShareReceivedNative<'local>(
    mut unowned_env: jni::EnvUnowned<'local>,
    _class: jni::objects::JObject<'local>,
    payload_json: jni::objects::JString<'local>,
) {
    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let json_str: String = match unowned_env
            .with_env(|env| -> Result<String, jni::errors::Error> {
                payload_json.try_to_string(env)
            })
            .into_outcome()
        {
            jni::Outcome::Ok(s) => s,
            _ => return,
        };

        match serde_json::from_str::<SharePayload>(&json_str) {
            Ok(payload) => {
                enqueue_share(crate::notifications::GLOBAL_APP_HANDLE.get(), payload);
            }
            Err(e) => {
                crate::notifications::android_log(
                    6,
                    "MaxPlusShare",
                    &format!("Failed to parse share payload JSON: {}", e),
                );
            }
        }
    }));
}
