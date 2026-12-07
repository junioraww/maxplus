use std::collections::HashMap;
use std::sync::{Arc, LazyLock};
use tauri::Manager;
use tokio::sync::Mutex;
use crate::state::AppState;

static IN_FLIGHT_CACHE: LazyLock<Mutex<HashMap<String, Arc<tokio::sync::Notify>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn unwrap_media_source(raw: &str) -> (Option<String>, Option<String>) {
    let mut s = raw.to_string();
    if let Some(idx) = s.find("127.0.0.1:") {
        if let Some(slash_idx) = s[idx..].find("/proxy?url=") {
            let after = &s[idx + slash_idx + 11..];
            if let Ok(dec) = urlencoding::decode(after) {
                s = dec.into_owned();
            }
        } else if let Some(slash_idx) = s[idx..].find('/') {
            let rest = &s[idx + slash_idx + 1..];
            let after = if let Some(next_slash) = rest.find('/') {
                let segment = &rest[..next_slash];
                if segment.len() == 64 && segment.chars().all(|c| c.is_ascii_hexdigit()) {
                    &rest[next_slash + 1..]
                } else {
                    rest
                }
            } else {
                rest
            };
            if let Ok(dec) = urlencoding::decode(after) {
                s = dec.into_owned();
            }
        }
    } else if let Some(idx) = s.find("proxy?url=") {
        let after = &s[idx + 10..];
        if let Ok(dec) = urlencoding::decode(after) {
            s = dec.into_owned();
        }
    }
    if s.starts_with("http://asset.localhost/") {
        let path = s.trim_start_matches("http://asset.localhost/");
        let path = urlencoding::decode(path).map(|c| c.into_owned()).unwrap_or_else(|_| path.to_string());
        #[cfg(not(target_os = "windows"))]
        let path = if path.starts_with('/') { path } else { format!("/{}", path) };
        return (Some(path), None);
    }
    if s.starts_with("asset://localhost/") {
        let path = s.trim_start_matches("asset://localhost/");
        let path = urlencoding::decode(path).map(|c| c.into_owned()).unwrap_or_else(|_| path.to_string());
        #[cfg(not(target_os = "windows"))]
        let path = if path.starts_with('/') { path } else { format!("/{}", path) };
        return (Some(path), None);
    }
    if s.starts_with("asset://") {
        let path = s.trim_start_matches("asset://");
        let path = urlencoding::decode(path).map(|c| c.into_owned()).unwrap_or_else(|_| path.to_string());
        #[cfg(not(target_os = "windows"))]
        let path = if path.starts_with('/') { path } else { format!("/{}", path) };
        return (Some(path), None);
    }
    if s.starts_with('/') {
        return (Some(s), None);
    }
    if s.starts_with("file://") {
        return (Some(s.trim_start_matches("file://").to_string()), None);
    }
    (None, Some(s))
}

#[cfg(target_os = "android")]
#[tauri::command]
pub async fn download(
    app: tauri::AppHandle,
    url: String,
    name: String,
) -> Result<String, String> {
    let (local_src, remote_url) = unwrap_media_source(&url);
    let bytes = if let Some(local_path) = local_src {
        tokio::fs::read(&local_path)
            .await
            .map_err(|e| e.to_string())?
    } else {
        let target = remote_url.unwrap_or(url);
        let client = crate::session::manager().active_client().http_client().await;
        client.get(&target)
            .send()
            .await
            .map_err(|e| e.to_string())?
            .bytes()
            .await
            .map_err(|e| e.to_string())?
            .to_vec()
    };

    use tauri_plugin_android_fs::{AndroidFsExt, PublicGeneralPurposeDir};

    let api = app.android_fs_async();

    if !api.public_storage().request_permission().await.map_err(|e| e.to_string())? {
        return Err("Permission denied".into());
    }

    let uri = api
        .public_storage()
        .create_new_file_with_pending(
            None,
            PublicGeneralPurposeDir::Download,
            &name,
            None,
        )
        .await
        .map_err(|e| e.to_string())?;

    let mut file = api
        .open_file_writable(&uri)
        .await
        .map_err(|e| e.to_string())?;

    use std::io::Write;
    file.write_all(&bytes).map_err(|e| e.to_string())?;
    file.flush().map_err(|e| e.to_string())?;
    let _ = file.sync_all();

    api.public_storage()
        .set_pending(&uri, false)
        .await
        .map_err(|e| e.to_string())?;

    api.public_storage().scan(&uri).await.ok();

    Ok(uri.uri.as_str().to_string())
}

#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn download(
    url: String,
    name: String,
) -> Result<String, String> {
    let (local_src, remote_url) = unwrap_media_source(&url);
    let bytes = if let Some(local_path) = local_src {
        tokio::fs::read(&local_path)
            .await
            .map_err(|e| e.to_string())?
    } else {
        let target = remote_url.unwrap_or(url);
        let client = crate::session::manager().active_client().http_client().await;
        client.get(&target)
            .send()
            .await
            .map_err(|e| e.to_string())?
            .bytes()
            .await
            .map_err(|e| e.to_string())?
            .to_vec()
    };

    use std::io::Write;

    let mut path = dirs::download_dir()
        .ok_or("Cannot find download dir")?;

    path.push(name);

    let mut file = std::fs::File::create(&path)
        .map_err(|e| e.to_string())?;

    file.write_all(&bytes)
        .map_err(|e| e.to_string())?;

    Ok(path.to_string_lossy().to_string())
}

fn ensure_mp4_faststart_and_strip_edts(path: &str) {
    let clean_path = path.strip_prefix("file://").unwrap_or(path);
    let mut bytes = match std::fs::read(clean_path) {
        Ok(b) => b,
        Err(_) => return,
    };
    if bytes.len() < 16 {
        return;
    }

    struct Atom {
        tag: [u8; 4],
        offset: usize,
        size: usize,
    }

    let mut atoms = Vec::new();
    let mut offset = 0;
    while offset + 8 <= bytes.len() {
        let size = u32::from_be_bytes([bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]]) as usize;
        let mut tag = [0u8; 4];
        tag.copy_from_slice(&bytes[offset + 4..offset + 8]);
        let actual_size = if size == 0 {
            bytes.len() - offset
        } else if size == 1 && offset + 16 <= bytes.len() {
            u64::from_be_bytes([
                bytes[offset + 8], bytes[offset + 9], bytes[offset + 10], bytes[offset + 11],
                bytes[offset + 12], bytes[offset + 13], bytes[offset + 14], bytes[offset + 15],
            ]) as usize
        } else {
            size
        };
        if actual_size < 8 || offset + actual_size > bytes.len() {
            break;
        }
        atoms.push(Atom { tag, offset, size: actual_size });
        offset += actual_size;
    }

    let mdat_pos = atoms.iter().position(|a| &a.tag == b"mdat");
    let moov_pos = atoms.iter().position(|a| &a.tag == b"moov");

    if let (Some(m_idx), Some(v_idx)) = (mdat_pos, moov_pos) {
        let moov_atom = &atoms[v_idx];
        let moov_len = moov_atom.size;
        let mut moov_bytes = bytes[moov_atom.offset..moov_atom.offset + moov_len].to_vec();

        for i in 0..moov_bytes.len().saturating_sub(4) {
            if &moov_bytes[i..i + 4] == b"edts" {
                moov_bytes[i..i + 4].copy_from_slice(b"free");
            }
        }

        if m_idx < v_idx {
            for i in 0..moov_bytes.len().saturating_sub(16) {
                if &moov_bytes[i..i + 4] == b"stco" {
                    let entry_count = u32::from_be_bytes([
                        moov_bytes[i + 12], moov_bytes[i + 13], moov_bytes[i + 14], moov_bytes[i + 15],
                    ]) as usize;
                    let table_start = i + 16;
                    let table_end = table_start + entry_count * 4;
                    if table_end <= moov_bytes.len() {
                        for c in (table_start..table_end).step_by(4) {
                            let curr = u32::from_be_bytes([
                                moov_bytes[c], moov_bytes[c + 1], moov_bytes[c + 2], moov_bytes[c + 3],
                            ]);
                            let shifted = curr.saturating_add(moov_len as u32);
                            moov_bytes[c..c + 4].copy_from_slice(&shifted.to_be_bytes());
                        }
                    }
                } else if &moov_bytes[i..i + 4] == b"co64" {
                    let entry_count = u32::from_be_bytes([
                        moov_bytes[i + 12], moov_bytes[i + 13], moov_bytes[i + 14], moov_bytes[i + 15],
                    ]) as usize;
                    let table_start = i + 16;
                    let table_end = table_start + entry_count * 8;
                    if table_end <= moov_bytes.len() {
                        for c in (table_start..table_end).step_by(8) {
                            let curr = u64::from_be_bytes([
                                moov_bytes[c], moov_bytes[c + 1], moov_bytes[c + 2], moov_bytes[c + 3],
                                moov_bytes[c + 4], moov_bytes[c + 5], moov_bytes[c + 6], moov_bytes[c + 7],
                            ]);
                            let shifted = curr.saturating_add(moov_len as u64);
                            moov_bytes[c..c + 8].copy_from_slice(&shifted.to_be_bytes());
                        }
                    }
                }
            }

            let mut reordered = Vec::with_capacity(bytes.len());
            for (idx, atom) in atoms.iter().enumerate() {
                if idx == m_idx {
                    reordered.extend_from_slice(&moov_bytes);
                }
                if idx != v_idx {
                    reordered.extend_from_slice(&bytes[atom.offset..atom.offset + atom.size]);
                }
            }
            let _ = std::fs::write(clean_path, reordered);
            return;
        } else {
            bytes[moov_atom.offset..moov_atom.offset + moov_len].copy_from_slice(&moov_bytes);
            let _ = std::fs::write(clean_path, bytes);
            return;
        }
    }
}

async fn convert_media_if_needed(path: &str, is_video: bool) -> String {
    if is_video {
        ensure_mp4_faststart_and_strip_edts(path);
        let clean_path = path.strip_prefix("file://").unwrap_or(path);
        if let Ok(mut bytes) = std::fs::read(clean_path) {
            if bytes.starts_with(b"\x1a\x45\xdf\xa3") {
                let limit = std::cmp::min(bytes.len(), 4096);
                if let Some(pos) = bytes[..limit].windows(4).position(|w| w == b"\x53\xc0\x81\x01") {
                    bytes[pos + 3] = 0;
                    let _ = std::fs::write(clean_path, bytes);
                }
            }
        }
    }
    path.to_string()
}



#[cfg(target_os = "android")]
#[tauri::command]
pub async fn upload(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    upload_url: String,
    path: String,
    attach_type: String,
    file_id: Option<u64>,
    video_id: Option<u64>,
    token: Option<String>,
    mime: Option<String>,
    _video_type: Option<i64>,
    file_name: Option<String>,
) -> Result<serde_json::Value, String> {
    use tokio::fs::File;

    let is_video = attach_type == "VIDEO";
    let is_audio = attach_type == "AUDIO";
    let effective_path = if is_audio {
        convert_media_if_needed(&path, false).await
    } else if is_video {
        convert_media_if_needed(&path, true).await
    } else {
        path.clone()
    };

    let file: File = {
        if effective_path.starts_with("content://") {
            use tauri_plugin_android_fs::{AndroidFsExt, FsUri};
            let api = app.android_fs_async();
            let uri = FsUri::from_uri(effective_path.clone());
            let std_file = api.open_file_readable(&uri).await.map_err(|e| e.to_string())?;
            tokio::fs::File::from_std(std_file)
        } else {
            let std_file = std::fs::File::open(&effective_path).map_err(|e| e.to_string())?;
            tokio::fs::File::from_std(std_file)
        }
    };

    let upload_name = file_name.unwrap_or_else(|| {
        std::path::Path::new(&effective_path)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("file")
            .to_string()
    });

    match attach_type.as_str() {
        "PHOTO" => Ok(state.client().upload_photo(upload_url, file, upload_name, mime).await),
        "VIDEO" | "AUDIO" => {
            let video_id = video_id.ok_or("No video_id")?;
            let token = token.ok_or("No token")?;
            Ok(state.client().upload_video(upload_url, video_id, token, file, upload_name).await)
        }
        "FILE" => {
            let file_id = file_id.ok_or("No file_id")?;
            Ok(state.client().upload_file(upload_url, file_id, file, upload_name).await)
        }
        _ => Err("Wrong type".into()),
    }
}

#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn upload(
    state: tauri::State<'_, AppState>,
    upload_url: String,
    path: String,
    attach_type: String,
    file_id: Option<u64>,
    video_id: Option<u64>,
    token: Option<String>,
    mime: Option<String>,
    _video_type: Option<i64>,
    file_name: Option<String>,
) -> Result<serde_json::Value, String> {
    use tokio::fs::File;

    let is_video = attach_type == "VIDEO";
    let is_audio = attach_type == "AUDIO";
    let effective_path = if is_audio {
        convert_media_if_needed(&path, false).await
    } else if is_video {
        convert_media_if_needed(&path, true).await
    } else {
        path.clone()
    };

    let file: File = {
        let std_file = std::fs::File::open(&effective_path).map_err(|e| e.to_string())?;
        tokio::fs::File::from_std(std_file)
    };

    let upload_name = file_name.unwrap_or_else(|| {
        std::path::Path::new(&effective_path)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("file")
            .to_string()
    });

    match attach_type.as_str() {
        "PHOTO" => Ok(state.client().upload_photo(upload_url, file, upload_name, mime).await),
        "VIDEO" | "AUDIO" => {
            let video_id = video_id.ok_or("No video_id")?;
            let token = token.ok_or("No token")?;
            Ok(state.client().upload_video(upload_url, video_id, token, file, upload_name).await)
        }
        "FILE" => {
            let file_id = file_id.ok_or("No file_id")?;
            Ok(state.client().upload_file(upload_url, file_id, file, upload_name).await)
        }
        _ => Err("Wrong type".into()),
    }
}

#[tauri::command]
#[allow(unused_variables)]
pub async fn pick(
    app: tauri::AppHandle,
    r#type: Option<String>,
    extensions: Option<Vec<String>>,
    mime: Option<String>,
    name: Option<String>,
) -> Result<serde_json::Value, String> {
    #[cfg(target_os = "android")]
    {
        use tauri_plugin_android_fs::AndroidFsExt;
        use serde_json::json;
        use std::path::PathBuf;
        use tauri::Manager;
        use tokio::fs;
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let _ = &name;
        let _ = &extensions;

        let api = app.android_fs_async();

        let custom_mime = mime.as_deref();
        let mime_filter: Vec<&str> = if let Some(m) = custom_mime {
            vec![m]
        } else {
            match r#type.as_deref() {
                Some("PHOTO") => vec!["image/*"],
                Some("VIDEO") => vec!["video/*"],
                Some("MEDIA") => vec!["image/*", "video/*"],
                Some("AUDIO") => vec!["audio/*"],
                Some("JSON") => vec!["application/json"],
                _ => vec!["*/*"],
            }
        };

        let files = api
        .picker()
        .pick_files(None, &mime_filter, false)
        .await
        .map_err(|e| e.to_string())?;

        if files.is_empty() {
            return Err("CANCEL".into());
        }

        let file = files.into_iter().next().unwrap();

        let mime_type = api
        .get_mime_type(&file)
        .await
        .map_err(|e| e.to_string())?;

        let orig_name = api
        .get_name(&file)
        .await
        .ok()
        .filter(|n| !n.trim().is_empty());

        // cache/local/<uuid>[.<ext>]
        let cache_dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("local");

        fs::create_dir_all(&cache_dir)
        .await
        .map_err(|e| e.to_string())?;

        let id = uuid::Uuid::new_v4().to_string();
        let ext = orig_name
        .as_deref()
        .and_then(|n| std::path::Path::new(n).extension())
        .and_then(|e| e.to_str())
        .filter(|e| !e.is_empty() && e.len() <= 16);
        let file_id_name = match ext {
            Some(e) => format!("{id}.{e}"),
            None => id,
        };
        let dst = cache_dir.join(&file_id_name);

        let mut reader = api
        .open_file_readable(&file)
        .await
        .map_err(|e| e.to_string())?;

        let dst_clone = dst.clone();

        tokio::task::spawn_blocking(move || -> Result<(), std::io::Error> {
            let mut writer = std::fs::File::create(dst_clone)?;
            std::io::copy(&mut reader, &mut writer)?;
            Ok(())
        })
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;

        Ok(json!({
            "uri": dst.to_string_lossy(),
            "mime_type": mime_type,
            "name": orig_name
        }))
    }

    #[cfg(not(target_os = "android"))]
    {
        use tauri_plugin_dialog::{DialogExt};
        use serde_json::json;

        let _ = &mime;

        let mut dialog = app.dialog().file();

        if let Some(ref exts) = extensions {
            let ext_slices: Vec<&str> = exts.iter().map(|s| s.as_str()).collect();
            let label = name.as_deref().unwrap_or("Файлы");
            dialog = dialog.add_filter(label, &ext_slices);
        } else {
            dialog = match r#type.as_deref() {
                Some("PHOTO") => dialog.add_filter("Изображения", &["png", "jpeg", "jpg", "gif", "webp", "bmp"]),
                Some("VIDEO") => dialog.add_filter("Видео", &["mp4", "avi", "mov", "mkv", "webm", "3gp", "ts"]),
                Some("MEDIA") => dialog.add_filter("Фото и видео", &["png", "jpeg", "jpg", "gif", "webp", "bmp", "mp4", "avi", "mov", "mkv", "webm", "3gp", "ts"]),
                Some("AUDIO") => dialog.add_filter("Аудио", &["mp3", "ogg", "wav", "m4a", "aac", "flac", "opus", "wma"]),
                Some("JSON") => dialog.add_filter("Конфиг", &["json"]),
                Some(other) => dialog.add_filter(name.as_deref().unwrap_or("Файлы"), &[other]),
                None => dialog,
            };
        }

        let file = dialog.blocking_pick_file();

        let Some(file_path) = file else {
            return Err("CANCEL".into());
        };

        let path_str = file_path.to_string();

        let mime_type = mime_guess::from_path(&path_str)
        .first_or_octet_stream()
        .to_string();

        let orig_name = std::path::Path::new(&path_str)
        .file_name()
        .and_then(|n| n.to_str())
        .map(|s| s.to_string());

        Ok(json!({
            "uri": path_str,
            "mime_type": mime_type,
            "name": orig_name
        }))
    }
}

// TODO !!! currently unsafe, add wrappers
#[tauri::command]
pub async fn read_file(app: tauri::AppHandle, path: String) -> Result<Vec<u8>, String> {
    #[cfg(target_os = "android")]
    if path.starts_with("content://") {
        use tauri_plugin_android_fs::{AndroidFsExt, FsUri};
        use tokio::io::AsyncReadExt;
        let api = app.android_fs_async();
        let uri = FsUri::from_uri(path);
        let std_file = api.open_file_readable(&uri).await.map_err(|e| e.to_string())?;
        let mut file = tokio::fs::File::from_std(std_file);
        let mut buffer = Vec::new();
        file.read_to_end(&mut buffer).await.map_err(|e| e.to_string())?;
        return Ok(buffer);
    }

    let _ = &app;
    tokio::fs::read(path)
        .await
        .map_err(|e| e.to_string())
}

pub(crate) async fn write_bytes_to_target(
    app: &tauri::AppHandle,
    path: String,
    bytes: Vec<u8>,
) -> Result<(), String> {
    #[cfg(target_os = "android")]
    if path.starts_with("content://") {
        use std::io::Write;
        use tauri_plugin_android_fs::{AndroidFsExt, FsUri};
        let api = app.android_fs_async();
        let uri = FsUri::from_uri(&path);
        let mut file = api.open_file_writable(&uri).await.map_err(|e| e.to_string())?;
        file.write_all(&bytes).map_err(|e| e.to_string())?;
        file.flush().map_err(|e| e.to_string())?;
        return Ok(());
    }

    let _ = app;
    tokio::fs::write(path, bytes)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn write_file_string(
    app: tauri::AppHandle,
    path: String,
    content: String,
) -> Result<(), String> {
    write_bytes_to_target(&app, path, content.into_bytes()).await
}

#[tauri::command]
pub async fn write_file_bytes(
    app: tauri::AppHandle,
    path: String,
    content: Vec<u8>,
) -> Result<(), String> {
    write_bytes_to_target(&app, path, content).await
}

#[tauri::command]
pub async fn append_file_bytes(path: String, content: Vec<u8>) -> Result<(), String> {
    use tokio::io::AsyncWriteExt;
    if let Some(parent) = std::path::Path::new(&path).parent() {
        let _ = tokio::fs::create_dir_all(parent).await;
    }
    let mut file = tokio::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .await
        .map_err(|e| e.to_string())?;
    file.write_all(&content).await.map_err(|e| e.to_string())
}

#[cfg(target_os = "android")]
#[tauri::command]
pub async fn finalize_call_recording(
    app: tauri::AppHandle,
    temp_path: String,
    name: String,
    target_path: Option<String>,
    duration_sec: Option<f64>,
) -> Result<String, String> {
    if !std::path::Path::new(&temp_path).exists() {
        return Err("Temporary recording file does not exist".into());
    }

    let is_ogg = name.ends_with(".ogg") || target_path.as_deref().unwrap_or("").ends_with(".ogg");

    let source_path = if is_ogg {
        let ogg_temp = format!("{}.converted.ogg", temp_path);
        let t_clone = temp_path.clone();
        let o_clone = ogg_temp.clone();
        let remux_res = tokio::task::spawn_blocking(move || {
            crate::media_remux::remux_webm_opus_to_ogg(&t_clone, &o_clone)
        })
        .await
        .map_err(|e| e.to_string())?;

        if remux_res.is_ok() && std::path::Path::new(&ogg_temp).exists() {
            let _ = tokio::fs::remove_file(&temp_path).await;
            ogg_temp
        } else {
            temp_path.clone()
        }
    } else {
        let t_clone = temp_path.clone();
        tokio::task::spawn_blocking(move || {
            crate::media_remux::normalize_webm_and_patch_duration(&t_clone, duration_sec);
        })
        .await
        .map_err(|e| e.to_string())?;
        temp_path.clone()
    };

    if let Some(target) = target_path {
        if !target.is_empty() {
            if target.starts_with("content://") {
                use tauri_plugin_android_fs::AndroidFsExt;
                use std::io::Write;
                let api = app.android_fs_async();
                let uri = tauri_plugin_android_fs::FsUri::from_uri(&target);
                let mut out_file = api.open_file_writable(&uri).await.map_err(|e| e.to_string())?;
                let mut in_file = tokio::fs::File::open(&source_path).await.map_err(|e| e.to_string())?;
                use tokio::io::AsyncReadExt;
                let mut buffer = [0u8; 65536];
                loop {
                    let bytes_read = in_file.read(&mut buffer).await.map_err(|e| e.to_string())?;
                    if bytes_read == 0 {
                        break;
                    }
                    out_file.write_all(&buffer[..bytes_read]).map_err(|e| e.to_string())?;
                }
                let _ = tokio::fs::remove_file(&source_path).await;
                return Ok(target);
            }

            if let Some(parent) = std::path::Path::new(&target).parent() {
                let _ = tokio::fs::create_dir_all(parent).await;
            }

            if tokio::fs::rename(&source_path, &target).await.is_err() {
                let mut in_file = tokio::fs::File::open(&source_path).await.map_err(|e| e.to_string())?;
                let mut out_file = tokio::fs::File::create(&target).await.map_err(|e| e.to_string())?;
                tokio::io::copy(&mut in_file, &mut out_file).await.map_err(|e| e.to_string())?;
                let _ = tokio::fs::remove_file(&source_path).await;
            }
            return Ok(target);
        }
    }

    use tauri_plugin_android_fs::{AndroidFsExt, PublicGeneralPurposeDir};
    let api = app.android_fs_async();

    if !api.public_storage().request_permission().await.map_err(|e| e.to_string())? {
        return Err("Permission denied".into());
    }

    let mime = if name.ends_with(".webm") {
        Some("video/webm")
    } else if name.ends_with(".mp4") {
        Some("video/mp4")
    } else if name.ends_with(".ogg") {
        Some("audio/ogg")
    } else {
        None
    };

    let uri = api
        .public_storage()
        .create_new_file_with_pending(
            None,
            PublicGeneralPurposeDir::Download,
            &name,
            mime,
        )
        .await
        .map_err(|e| e.to_string())?;

    use std::io::Write;
    let mut out_file = api
        .open_file_writable(&uri)
        .await
        .map_err(|e| e.to_string())?;

    let mut in_file = tokio::fs::File::open(&source_path).await.map_err(|e| e.to_string())?;
    use tokio::io::AsyncReadExt;
    let mut buffer = [0u8; 65536];
    loop {
        let bytes_read = in_file.read(&mut buffer).await.map_err(|e| e.to_string())?;
        if bytes_read == 0 {
            break;
        }
        out_file.write_all(&buffer[..bytes_read]).map_err(|e| e.to_string())?;
    }

    api.public_storage()
        .set_pending(&uri, false)
        .await
        .map_err(|e| e.to_string())?;

    api.public_storage().scan(&uri).await.ok();
    let _ = tokio::fs::remove_file(&source_path).await;

    Ok(uri.uri.as_str().to_string())
}

#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn finalize_call_recording(
    temp_path: String,
    name: String,
    target_path: Option<String>,
    duration_sec: Option<f64>,
) -> Result<String, String> {
    if !std::path::Path::new(&temp_path).exists() {
        return Err("Temporary recording file does not exist".into());
    }

    let is_ogg = name.ends_with(".ogg") || target_path.as_deref().unwrap_or("").ends_with(".ogg");

    let source_path = if is_ogg {
        let ogg_temp = format!("{}.converted.ogg", temp_path);
        let t_clone = temp_path.clone();
        let o_clone = ogg_temp.clone();
        let remux_res = tokio::task::spawn_blocking(move || {
            crate::media_remux::remux_webm_opus_to_ogg(&t_clone, &o_clone)
        })
        .await
        .map_err(|e| e.to_string())?;

        if remux_res.is_ok() && std::path::Path::new(&ogg_temp).exists() {
            let _ = tokio::fs::remove_file(&temp_path).await;
            ogg_temp
        } else {
            temp_path.clone()
        }
    } else {
        let t_clone = temp_path.clone();
        tokio::task::spawn_blocking(move || {
            crate::media_remux::normalize_webm_and_patch_duration(&t_clone, duration_sec);
        })
        .await
        .map_err(|e| e.to_string())?;
        temp_path.clone()
    };

    if let Some(target) = target_path {
        if !target.is_empty() {
            if let Some(parent) = std::path::Path::new(&target).parent() {
                let _ = tokio::fs::create_dir_all(parent).await;
            }

            if tokio::fs::rename(&source_path, &target).await.is_err() {
                let mut in_file = tokio::fs::File::open(&source_path).await.map_err(|e| e.to_string())?;
                let mut out_file = tokio::fs::File::create(&target).await.map_err(|e| e.to_string())?;
                tokio::io::copy(&mut in_file, &mut out_file).await.map_err(|e| e.to_string())?;
                let _ = tokio::fs::remove_file(&source_path).await;
            }
            return Ok(target);
        }
    }

    let download_dir = dirs::download_dir().unwrap_or_else(|| std::path::PathBuf::from("."));
    let mut final_path = download_dir.join(&name);
    if final_path.exists() {
        let stem = std::path::Path::new(&name)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("recording");
        let ext = std::path::Path::new(&name)
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("");
        let timestamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let unique_name = if ext.is_empty() {
            format!("{}_{}", stem, timestamp)
        } else {
            format!("{}_{}.{}", stem, timestamp, ext)
        };
        final_path = download_dir.join(unique_name);
    }

    let final_str = final_path.to_string_lossy().to_string();

    if tokio::fs::rename(&source_path, &final_path).await.is_err() {
        let mut in_file = tokio::fs::File::open(&source_path).await.map_err(|e| e.to_string())?;
        let mut out_file = tokio::fs::File::create(&final_path).await.map_err(|e| e.to_string())?;
        tokio::io::copy(&mut in_file, &mut out_file).await.map_err(|e| e.to_string())?;
        let _ = tokio::fs::remove_file(&source_path).await;
    }

    Ok(final_str)
}

#[cfg(target_os = "android")]
#[tauri::command]
pub async fn save_trace_zip(
    app: tauri::AppHandle,
    name: String,
    bytes: Vec<u8>,
) -> Result<String, String> {
    use tauri_plugin_android_fs::{AndroidFsExt, PublicGeneralPurposeDir};
    let api = app.android_fs_async();
    if !api.public_storage().request_permission().await.map_err(|e| e.to_string())? {
        return Err("Permission denied".into());
    }
    let uri = api
        .public_storage()
        .create_new_file_with_pending(
            None,
            PublicGeneralPurposeDir::Download,
            &name,
            Some("application/zip"),
        )
        .await
        .map_err(|e| e.to_string())?;

    use std::io::Write;
    let mut file = api
        .open_file_writable(&uri)
        .await
        .map_err(|e| e.to_string())?;
    file.write_all(&bytes).map_err(|e| e.to_string())?;
    api.public_storage().set_pending(&uri, false).await.map_err(|e| e.to_string())?;
    api.public_storage().scan(&uri).await.ok();
    Ok(uri.uri.as_str().to_string())
}

#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn save_trace_zip(
    name: String,
    bytes: Vec<u8>,
) -> Result<String, String> {
    use std::io::Write;
    let mut path = dirs::download_dir().ok_or("Cannot find download dir")?;
    path.push(&name);
    let mut file = std::fs::File::create(&path).map_err(|e| e.to_string())?;
    file.write_all(&bytes).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().to_string())
}

#[cfg(target_os = "android")]
#[tauri::command]
pub async fn save_trace_archive(
    app: tauri::AppHandle,
    name: String,
    files: HashMap<String, Vec<u8>>,
) -> Result<String, String> {
    let zip_bytes = tokio::task::spawn_blocking(move || -> Result<Vec<u8>, String> {
        use std::io::{Cursor, Write};
        let mut buffer = Cursor::new(Vec::new());
        {
            let mut writer = zip::ZipWriter::new(&mut buffer);
            let options = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated);
            for (filename, content) in files {
                writer.start_file(filename, options).map_err(|e| e.to_string())?;
                writer.write_all(&content).map_err(|e| e.to_string())?;
            }
            writer.finish().map_err(|e| e.to_string())?;
        }
        Ok(buffer.into_inner())
    })
    .await
    .map_err(|e| e.to_string())??;

    save_trace_zip(app, name, zip_bytes).await
}

#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn save_trace_archive(
    name: String,
    files: HashMap<String, Vec<u8>>,
) -> Result<String, String> {
    let zip_bytes = tokio::task::spawn_blocking(move || -> Result<Vec<u8>, String> {
        use std::io::{Cursor, Write};
        let mut buffer = Cursor::new(Vec::new());
        {
            let mut writer = zip::ZipWriter::new(&mut buffer);
            let options = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated);
            for (filename, content) in files {
                writer.start_file(filename, options).map_err(|e| e.to_string())?;
                writer.write_all(&content).map_err(|e| e.to_string())?;
            }
            writer.finish().map_err(|e| e.to_string())?;
        }
        Ok(buffer.into_inner())
    })
    .await
    .map_err(|e| e.to_string())??;

    save_trace_zip(name, zip_bytes).await
}

#[tauri::command]
pub async fn save_temp_media(
    app: tauri::AppHandle,
    bytes: Vec<u8>,
    extension: String,
    is_video: Option<bool>,
) -> Result<String, String> {
    use tauri::Manager;
    let cache_dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("temp_media");
    tokio::fs::create_dir_all(&cache_dir)
        .await
        .map_err(|e| e.to_string())?;
    let filename = format!("{}.{}", uuid::Uuid::new_v4(), extension);
    let path = cache_dir.join(filename);
    tokio::fs::write(&path, bytes)
        .await
        .map_err(|e| e.to_string())?;
    let path_str = path.to_string_lossy().to_string();
    if let Some(video) = is_video {
        let converted = convert_media_if_needed(&path_str, video).await;
        if converted != path_str {
            return Ok(converted);
        }
    }
    Ok(path_str)
}

#[tauri::command]
pub async fn prepare_video_for_preview(
    _app: tauri::AppHandle,
    source_path: String,
) -> Result<String, String> {
    Ok(source_path)
}

#[tauri::command]
pub async fn crop_video_note(
    app: tauri::AppHandle,
    source_path: String,
    _crop_x: u32,
    _crop_y: u32,
    _crop_size: u32,
    _start_sec: f64,
    _end_sec: f64,
) -> Result<String, String> {
    use tauri::Manager;
    let cache_dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("temp_media");
    tokio::fs::create_dir_all(&cache_dir)
        .await
        .map_err(|e| e.to_string())?;

    let out_path = cache_dir.join(format!("{}_cropped.mp4", uuid::Uuid::new_v4()));
    let out_str = out_path.to_string_lossy().to_string();

    tokio::fs::copy(&source_path, &out_path)
        .await
        .map_err(|e| e.to_string())?;

    ensure_mp4_faststart_and_strip_edts(&out_str);
    Ok(out_str)
}


#[tauri::command]
pub async fn cache_url(
    app: tauri::AppHandle,
    account: Option<u64>,
    src: String,
    chat_id: Option<i64>,
    media_type: Option<String>,
    key: Option<String>,
) -> Result<String, String> {
    let acc = match account.filter(|&a| a != 0) {
        Some(a) => a,
        None => {
            app.state::<AppState>()
                .crypto
                .read()
                .unwrap()
                .as_ref()
                .map(|s| s.account)
                .or_else(|| {
                    crate::stores::load_accounts(&app)
                        .get("current")
                        .and_then(|v| v.as_u64())
                })
                .unwrap_or(0)
        }
    };
    let cache_key = key.unwrap_or_else(|| src.clone());

    if let Ok(Some(existing_path)) = crate::stores::get_cached_file_sync(&app, acc, &cache_key) {
        if std::path::Path::new(&existing_path).exists() {
            return Ok(existing_path);
        }
    }
    if let Ok(Some(existing_path)) = crate::stores::get_cached_file_sync(&app, acc, &src) {
        if std::path::Path::new(&existing_path).exists() {
            return Ok(existing_path);
        }
    }

    let notify = {
        let mut map = IN_FLIGHT_CACHE.lock().await;
        if let Some(n) = map.get(&cache_key) {
            Some(Arc::clone(n))
        } else {
            let n = Arc::new(tokio::sync::Notify::new());
            map.insert(cache_key.clone(), Arc::clone(&n));
            None
        }
    };

    if let Some(n) = notify {
        n.notified().await;
        if let Ok(Some(existing_path)) = crate::stores::get_cached_file_sync(&app, acc, &cache_key) {
            if std::path::Path::new(&existing_path).exists() {
                return Ok(existing_path);
            }
        }
        if let Ok(Some(existing_path)) = crate::stores::get_cached_file_sync(&app, acc, &src) {
            if std::path::Path::new(&existing_path).exists() {
                return Ok(existing_path);
            }
        }
    }

    struct CacheCleanupGuard(String);
    impl Drop for CacheCleanupGuard {
        fn drop(&mut self) {
            let k = self.0.clone();
            tokio::spawn(async move {
                let mut map = IN_FLIGHT_CACHE.lock().await;
                if let Some(n) = map.remove(&k) {
                    n.notify_waiters();
                }
            });
        }
    }

    let _guard = CacheCleanupGuard(cache_key.clone());

    let root = app.path().app_data_dir().ok();
    let client = crate::proxy_manager::http_client_for_account_at(root.as_deref(), Some(acc));
    let resp = client.get(&src)
        .send()
        .await
        .map_err(|e| e.to_string())?;

    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status()));
    }

    let mut bytes = resp.bytes().await.map_err(|e| e.to_string())?.to_vec();
    if bytes.starts_with(b"{\"error\"") || bytes.is_empty() {
        return Err("Server returned error payload".to_string());
    }
    if bytes.starts_with(b"\x1a\x45\xdf\xa3") {
        let limit = std::cmp::min(bytes.len(), 4096);
        if let Some(pos) = bytes[..limit].windows(4).position(|w| w == b"\x53\xc0\x81\x01") {
            bytes[pos + 3] = 0;
        }
    }
    let size_kb = (bytes.len() + 1023) / 1024;
    let saved_path = crate::stores::set_cached_file_with_meta(app.clone(), acc, cache_key.clone(), bytes, chat_id, media_type.clone())?;
    if cache_key != src {
        let _ = crate::stores::add_cache_index_alias(app, acc, src, saved_path.clone(), size_kb, chat_id, media_type);
    }
    Ok(saved_path)
}

#[tauri::command]
pub async fn fetch_url_text(url: String) -> Result<String, String> {
    let client = crate::proxy_manager::active_http_client();
    let resp = client.get(&url)
        .send()
        .await
        .map_err(|e| e.to_string())?;

    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status()));
    }

    resp.text().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn fetch_url_bytes(url: String) -> Result<Vec<u8>, String> {
    let client = crate::proxy_manager::active_http_client();
    let resp = client.get(&url)
        .send()
        .await
        .map_err(|e| e.to_string())?;

    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status()));
    }

    let bytes = resp.bytes().await.map_err(|e| e.to_string())?;
    Ok(bytes.to_vec())
}

#[derive(Clone, serde::Serialize)]
pub struct DownloadProgress {
    pub progress: usize,
    pub total: usize,
}

#[tauri::command]
pub async fn download_to_path(
    app: tauri::AppHandle,
    url: String,
    path: String,
    on_progress: tauri::ipc::Channel<DownloadProgress>,
) -> Result<(), String> {
    let _ = &app;
    let (local_src, remote_url) = unwrap_media_source(&url);
    if let Some(src) = local_src {
        #[cfg(target_os = "android")]
        if path.starts_with("content://") {
            let bytes = tokio::fs::read(&src).await.map_err(|e| e.to_string())?;
            let len = bytes.len();
            write_bytes_to_target(&app, path, bytes).await?;
            let _ = on_progress.send(DownloadProgress { progress: len, total: len });
            return Ok(());
        }

        tokio::fs::copy(&src, &path)
            .await
            .map_err(|e| e.to_string())?;
        let len = tokio::fs::metadata(&path).await.map(|m| m.len() as usize).unwrap_or(0);
        let _ = on_progress.send(DownloadProgress { progress: len, total: len });
        return Ok(());
    }

    let target = remote_url.unwrap_or(url);
    let client = crate::proxy_manager::active_http_client();
    let resp = client.get(&target)
        .send()
        .await
        .map_err(|e| e.to_string())?;

    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status()));
    }

    let total = resp.content_length().unwrap_or(0) as usize;
    let mut downloaded = 0usize;

    #[cfg(target_os = "android")]
    if path.starts_with("content://") {
        use tauri_plugin_android_fs::AndroidFsExt;
        let api = app.android_fs_async();
        let uri = tauri_plugin_android_fs::FsUri::from_uri(&path);
        let mut file = api.open_file_writable(&uri).await.map_err(|e| e.to_string())?;
        use futures_util::StreamExt;
        use std::io::Write;
        let mut stream = resp.bytes_stream();
        while let Some(chunk_res) = stream.next().await {
            let chunk = chunk_res.map_err(|e| e.to_string())?;
            file.write_all(&chunk).map_err(|e| e.to_string())?;
            downloaded += chunk.len();
            let _ = on_progress.send(DownloadProgress { progress: downloaded, total });
        }
        file.flush().map_err(|e| e.to_string())?;
        let _ = file.sync_all();
        return Ok(());
    }

    use futures_util::StreamExt;
    use tokio::io::AsyncWriteExt;
    let mut file = tokio::fs::File::create(&path).await.map_err(|e| e.to_string())?;
    let mut stream = resp.bytes_stream();
    while let Some(chunk_res) = stream.next().await {
        let chunk = chunk_res.map_err(|e| e.to_string())?;
        file.write_all(&chunk).await.map_err(|e| e.to_string())?;
        downloaded += chunk.len();
        let _ = on_progress.send(DownloadProgress { progress: downloaded, total });
    }
    file.flush().await.map_err(|e| e.to_string())?;
    Ok(())
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
pub struct RecentMediaItem {
    pub path: String,
    #[serde(default)]
    pub thumb_path: Option<String>,
    pub name: String,
    pub size: u64,
    pub modified: u64,
    pub is_video: bool,
    pub mime_type: String,
}

#[tauri::command]
pub async fn check_media_permission() -> Result<bool, String> {
    #[cfg(target_os = "android")]
    {
        return tokio::task::spawn_blocking(|| {
            if let (Some(vm), Some(main_class)) = (
                crate::notifications::GLOBAL_JVM.get(),
                crate::notifications::GLOBAL_MAIN_ACTIVITY_CLASS.get(),
            ) {
                if let Ok(granted) = vm.attach_current_thread(|env| -> Result<bool, jni::errors::Error> {
                    env.call_static_method(
                        main_class,
                        jni::jni_str!("hasMediaPermissionStatic"),
                        jni::jni_sig!("()Z"),
                        &[],
                    )?
                    .z()
                }) {
                    return granted;
                }
            }
            false
        })
        .await
        .map_err(|e| e.to_string());
    }
    #[cfg(not(target_os = "android"))]
    Ok(true)
}

#[tauri::command]
pub async fn request_media_permission() -> Result<bool, String> {
    #[cfg(target_os = "android")]
    {
        return tokio::task::spawn_blocking(|| {
            if let (Some(vm), Some(main_class)) = (
                crate::notifications::GLOBAL_JVM.get(),
                crate::notifications::GLOBAL_MAIN_ACTIVITY_CLASS.get(),
            ) {
                if let Ok(granted) = vm.attach_current_thread(|env| -> Result<bool, jni::errors::Error> {
                    env.call_static_method(
                        main_class,
                        jni::jni_str!("requestMediaPermissionStatic"),
                        jni::jni_sig!("()Z"),
                        &[],
                    )?
                    .z()
                }) {
                    return granted;
                }
            }
            false
        })
        .await
        .map_err(|e| e.to_string());
    }
    #[cfg(not(target_os = "android"))]
    Ok(true)
}

#[tauri::command]
pub async fn get_recent_media(
    limit: Option<usize>,
) -> Result<Vec<RecentMediaItem>, String> {
    tokio::task::spawn_blocking(move || {
        let max_items = limit.unwrap_or(36);
        #[cfg(target_os = "android")]
        {
            if let (Some(vm), Some(main_class)) = (
                crate::notifications::GLOBAL_JVM.get(),
                crate::notifications::GLOBAL_MAIN_ACTIVITY_CLASS.get(),
            ) {
                if let Ok(Some(json_str)) = vm.attach_current_thread(|env| -> Result<Option<String>, jni::errors::Error> {
                    let obj = env
                        .call_static_method(
                            main_class,
                            jni::jni_str!("getRecentMediaJsonStatic"),
                            jni::jni_sig!("(I)Ljava/lang/String;"),
                            &[jni::objects::JValue::Int(max_items as i32)],
                        )?
                        .l()?;
                    if obj.is_null() {
                        return Ok(None);
                    }
                    let jstr = env.cast_local::<jni::objects::JString>(obj)?;
                    Ok(jstr.try_to_string(env).ok())
                }) {
                    if let Ok(items) = serde_json::from_str::<Vec<RecentMediaItem>>(&json_str) {
                        return Ok(items);
                    }
                }
            }
            return Ok(Vec::new());
        }
        #[cfg(not(target_os = "android"))]
        {
        let mut candidates = Vec::new();

        if let Some(p) = dirs::picture_dir() {
            candidates.push(p.clone());
            candidates.push(p.join("Screenshots"));
            candidates.push(p.join("Снимки экрана"));
            candidates.push(p.join("Telegram Desktop"));
        }
        if let Some(d) = dirs::download_dir() {
            candidates.push(d.clone());
            candidates.push(d.join("Telegram Desktop"));
        }
        if let Some(v) = dirs::video_dir() {
            candidates.push(v);
        }

        if let Some(home) = dirs::home_dir() {
            candidates.push(home.join("Pictures"));
            candidates.push(home.join("Изображения"));
            candidates.push(home.join("Изображения/Снимки экрана"));
            candidates.push(home.join("Downloads"));
            candidates.push(home.join("Загрузки"));
            candidates.push(home.join("Videos"));
            candidates.push(home.join("Видео"));
        }

        let mut all_dirs = Vec::new();
        for dir in candidates {
            if !dir.is_dir() {
                continue;
            }
            all_dirs.push(dir.clone());
            if let Ok(sub_entries) = std::fs::read_dir(&dir) {
                for sub in sub_entries.flatten() {
                    let p = sub.path();
                    let name = p.file_name().and_then(|s| s.to_str()).unwrap_or("");
                    if p.is_dir() && !name.starts_with('.') && name != "node_modules" && name != "target" {
                        all_dirs.push(p);
                    }
                }
            }
        }

        let mut seen_paths = std::collections::HashSet::new();
        let mut results = Vec::new();

        let image_exts = ["jpg", "jpeg", "png", "webp", "gif", "bmp"];
        let video_exts = ["mp4", "mov", "webm", "mkv", "avi"];

        for dir in all_dirs {
            let entries = match std::fs::read_dir(&dir) {
                Ok(e) => e,
                Err(_) => continue,
            };

            for entry in entries.flatten() {
                let path = entry.path();
                if !path.is_file() {
                    continue;
                }

                let ext = match path.extension().and_then(|s| s.to_str()) {
                    Some(e) => e.to_lowercase(),
                    None => continue,
                };

                let is_image = image_exts.contains(&ext.as_str());
                let is_video = video_exts.contains(&ext.as_str());

                if !is_image && !is_video {
                    continue;
                }

                let path_str = path.to_string_lossy().to_string();
                if seen_paths.contains(&path_str) {
                    continue;
                }
                seen_paths.insert(path_str.clone());

                let metadata = match entry.metadata() {
                    Ok(m) => m,
                    Err(_) => continue,
                };

                let modified_time = metadata
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_secs())
                    .unwrap_or(0);

                let file_name = path
                    .file_name()
                    .map(|s| s.to_string_lossy().to_string())
                    .unwrap_or_else(|| "file".to_string());

                let mime_type = mime_guess::from_path(&path)
                    .first_or_octet_stream()
                    .to_string();

                results.push(RecentMediaItem {
                    path: path_str,
                    thumb_path: None,
                    name: file_name,
                    size: metadata.len(),
                    modified: modified_time,
                    is_video,
                    mime_type,
                });
            }
        }

        results.sort_by(|a, b| b.modified.cmp(&a.modified));
        results.truncate(max_items);

        Ok(results)
        }
    })
    .await
    .map_err(|e| e.to_string())?
}
