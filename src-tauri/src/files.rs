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

async fn fetch_media_bytes(app: &tauri::AppHandle, url: &str) -> Result<Vec<u8>, String> {
    let (local_src, remote_url) = unwrap_media_source(url);
    if let Some(local_path) = local_src {
        #[cfg(target_os = "android")]
        if local_path.starts_with("content://") {
            return read_file(app.clone(), local_path).await;
        }
        let _ = app;
        return tokio::fs::read(&local_path)
            .await
            .map_err(|e| e.to_string());
    }
    let _ = app;
    let target = remote_url.unwrap_or_else(|| url.to_string());
    if target.starts_with("content://") {
        return read_file(app.clone(), target).await;
    }
    let client = crate::session::manager().active_client().http_client().await;
    client
        .get(&target)
        .send()
        .await
        .map_err(|e| e.to_string())?
        .bytes()
        .await
        .map_err(|e| e.to_string())
        .map(|b| b.to_vec())
}

#[tauri::command]
#[allow(unused_variables)]
pub async fn download(
    app: tauri::AppHandle,
    url: String,
    name: String,
) -> Result<String, String> {
    let bytes = fetch_media_bytes(&app, &url).await?;

    #[cfg(target_os = "android")]
    {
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
    {
        let mut path = dirs::download_dir().ok_or("Cannot find download dir")?;
        path.push(name);
        tokio::fs::write(&path, &bytes)
            .await
            .map_err(|e| e.to_string())?;
        Ok(path.to_string_lossy().to_string())
    }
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

#[cfg(target_os = "android")]
async fn copy_content_uri_to_local_cache(
    app: &tauri::AppHandle,
    uri: &tauri_plugin_android_fs::FsUri,
    orig_name: Option<&str>,
    mime_type: &str,
) -> Result<std::path::PathBuf, String> {
    use tauri_plugin_android_fs::AndroidFsExt;

    let api = app.android_fs_async();
    let cache_dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("local");

    tokio::fs::create_dir_all(&cache_dir)
        .await
        .map_err(|e| e.to_string())?;

    let id = uuid::Uuid::new_v4().to_string();
    let name_ext = orig_name
        .and_then(|n| std::path::Path::new(n).extension())
        .and_then(|e| e.to_str())
        .filter(|e| !e.is_empty() && e.len() <= 16);
    let guessed_ext = name_ext.or_else(|| {
        mime_guess::get_mime_extensions_str(mime_type).and_then(|exts| exts.first().copied())
    });
    let file_id_name = match guessed_ext {
        Some(e) => format!("{id}.{e}"),
        None => id,
    };
    let dst = cache_dir.join(&file_id_name);

    let mut reader = api
        .open_file_readable(uri)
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

    Ok(dst)
}

async fn convert_media_if_needed(
    app: &tauri::AppHandle,
    path: &str,
    is_video: bool,
    orig_name: Option<&str>,
    mime_hint: Option<&str>,
) -> String {
    #[cfg_attr(not(target_os = "android"), allow(unused_mut))]
    let mut working_path = path.to_string();

    #[cfg(target_os = "android")]
    if is_video && path.starts_with("content://") {
        use tauri_plugin_android_fs::FsUri;
        let uri = FsUri::from_uri(path);
        let mime = mime_hint.unwrap_or("video/mp4");
        if let Ok(local_copy) = copy_content_uri_to_local_cache(app, &uri, orig_name, mime).await {
            working_path = local_copy.to_string_lossy().into_owned();
        }
    }
    #[cfg(not(target_os = "android"))]
    let _ = (app, orig_name, mime_hint);

    if is_video && !working_path.starts_with("content://") {
        ensure_mp4_faststart_and_strip_edts(&working_path);
        let clean_path = working_path.strip_prefix("file://").unwrap_or(&working_path);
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

    working_path
}

#[tauri::command]
#[allow(unused_variables)]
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
    let effective_path = if is_video {
        convert_media_if_needed(
            &app,
            &path,
            true,
            file_name.as_deref(),
            mime.as_deref(),
        )
        .await
    } else {
        path.clone()
    };

    let clean_fs_path = effective_path.strip_prefix("file://").unwrap_or(&effective_path);
    let file: File = {
        #[cfg(target_os = "android")]
        if effective_path.starts_with("content://") {
            use tauri_plugin_android_fs::{AndroidFsExt, FsUri};
            let api = app.android_fs_async();
            let uri = FsUri::from_uri(effective_path.clone());
            let std_file = api.open_file_readable(&uri).await.map_err(|e| e.to_string())?;
            tokio::fs::File::from_std(std_file)
        } else {
            let std_file = std::fs::File::open(clean_fs_path).map_err(|e| e.to_string())?;
            tokio::fs::File::from_std(std_file)
        }
        #[cfg(not(target_os = "android"))]
        {
            let std_file = std::fs::File::open(clean_fs_path).map_err(|e| e.to_string())?;
            tokio::fs::File::from_std(std_file)
        }
    };

    let upload_name = file_name.unwrap_or_else(|| {
        std::path::Path::new(clean_fs_path)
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

fn resolve_picked_mime(
    detected: Option<String>,
    orig_name: Option<&str>,
    kind: Option<&str>,
) -> String {
    if let Some(m) = detected.filter(|m| !m.is_empty() && m != "application/octet-stream" && m != "*/*") {
        return m;
    }
    if let Some(name) = orig_name {
        let guessed = mime_guess::from_path(name).first_or_octet_stream().to_string();
        if guessed != "application/octet-stream" {
            return guessed;
        }
    }
    match kind {
        Some("PHOTO") | Some("MEDIA") => "image/jpeg".to_string(),
        Some("VIDEO") => "video/mp4".to_string(),
        Some("AUDIO") => "audio/mpeg".to_string(),
        Some("JSON") => "application/json".to_string(),
        _ => "application/octet-stream".to_string(),
    }
}

fn build_pick_result(items: Vec<serde_json::Value>) -> Result<serde_json::Value, String> {
    let Some(first) = items.first().cloned() else {
        return Err("CANCEL".into());
    };
    Ok(serde_json::json!({
        "uri": first["uri"].clone(),
        "mime_type": first["mime_type"].clone(),
        "name": first["name"].clone(),
        "items": items
    }))
}

#[tauri::command]
#[allow(unused_variables)]
pub async fn pick(
    app: tauri::AppHandle,
    r#type: Option<String>,
    extensions: Option<Vec<String>>,
    mime: Option<String>,
    name: Option<String>,
    multiple: Option<bool>,
) -> Result<serde_json::Value, String> {
    let allow_multiple = multiple.unwrap_or(false);

    #[cfg(target_os = "android")]
    {
        use serde_json::json;
        use tauri_plugin_android_fs::{AndroidFsExt, FsUri, VisualMediaTarget};

        let api = app.android_fs_async();
        let kind = r#type.as_deref();
        let custom_mime = mime.as_deref();
        let mime_filter: Vec<&str> = if let Some(m) = custom_mime {
            vec![m]
        } else {
            match kind {
                Some("PHOTO") => vec!["image/*"],
                Some("VIDEO") => vec!["video/*"],
                Some("MEDIA") => vec!["image/*", "video/*"],
                Some("AUDIO") => vec!["audio/*"],
                Some("JSON") => vec!["application/json"],
                _ => vec!["*/*"],
            }
        };

        let visual_target = if custom_mime.is_none() {
            match kind {
                Some("PHOTO") => Some(VisualMediaTarget::ImageOnly),
                Some("VIDEO") => Some(VisualMediaTarget::VideoOnly),
                Some("MEDIA") => Some(VisualMediaTarget::ImageAndVideo),
                _ => None,
            }
        } else {
            None
        };

        let files: Vec<FsUri> = if let Some(target) = visual_target {
            let use_photo_picker = api
                .picker()
                .is_visual_media_picker_available()
                .await
                .unwrap_or(false);

            let visual_res = if use_photo_picker {
                if allow_multiple {
                    api.picker().pick_visual_medias(target, false).await
                } else {
                    api.picker()
                        .pick_visual_media(target, false)
                        .await
                        .map(|opt| opt.into_iter().collect())
                }
            } else {
                Err(std::io::Error::new(
                    std::io::ErrorKind::Unsupported,
                    "Visual media picker unavailable",
                )
                .into())
            };

            match visual_res {
                Ok(list) => list,
                Err(_) => {
                    #[allow(deprecated)]
                    let content_res = if allow_multiple {
                        api.picker().pick_contents(&mime_filter).await
                    } else {
                        api.picker()
                            .pick_content(&mime_filter)
                            .await
                            .map(|opt| opt.into_iter().collect())
                    };
                    match content_res {
                        Ok(list) => list,
                        Err(_) => {
                            if allow_multiple {
                                api.picker()
                                    .pick_files(None, &mime_filter, false)
                                    .await
                                    .map_err(|e| e.to_string())?
                            } else {
                                api.picker()
                                    .pick_file(None, &mime_filter, false)
                                    .await
                                    .map_err(|e| e.to_string())?
                                    .into_iter()
                                    .collect()
                            }
                        }
                    }
                }
            }
        } else {
            let doc_res = if allow_multiple {
                api.picker().pick_files(None, &mime_filter, false).await
            } else {
                api.picker()
                    .pick_file(None, &mime_filter, false)
                    .await
                    .map(|opt| opt.into_iter().collect())
            };
            match doc_res {
                Ok(list) => list,
                Err(first_err) => {
                    #[allow(deprecated)]
                    let content_res = if allow_multiple {
                        api.picker().pick_contents(&mime_filter).await
                    } else {
                        api.picker()
                            .pick_content(&mime_filter)
                            .await
                            .map(|opt| opt.into_iter().collect())
                    };
                    content_res.map_err(|_| first_err.to_string())?
                }
            }
        };

        if files.is_empty() {
            return Err("CANCEL".into());
        }

        let mut items = Vec::with_capacity(files.len());
        for file in files {
            let resolved_name = api.get_name_or_last_path_segment(&file).await;
            let orig_name = Some(resolved_name).filter(|n| !n.trim().is_empty());
            let detected_mime = api.get_mime_type(&file).await.ok();
            let mime_type = resolve_picked_mime(detected_mime, orig_name.as_deref(), kind);
            let dst = copy_content_uri_to_local_cache(
                &app,
                &file,
                orig_name.as_deref(),
                &mime_type,
            )
            .await?;

            items.push(json!({
                "uri": dst.to_string_lossy(),
                "mime_type": mime_type,
                "name": orig_name
            }));
        }

        build_pick_result(items)
    }

    #[cfg(not(target_os = "android"))]
    {
        use serde_json::json;
        use tauri_plugin_dialog::DialogExt;

        let _ = &mime;
        let kind = r#type.as_deref();
        let mut dialog = app.dialog().file();

        if let Some(ref exts) = extensions {
            let ext_slices: Vec<&str> = exts.iter().map(|s| s.as_str()).collect();
            let label = name.as_deref().unwrap_or("Файлы");
            dialog = dialog.add_filter(label, &ext_slices);
        } else {
            dialog = match kind {
                Some("PHOTO") => dialog.add_filter(
                    "Изображения",
                    &["png", "jpeg", "jpg", "gif", "webp", "bmp", "heic", "heif", "avif"],
                ),
                Some("VIDEO") => dialog.add_filter(
                    "Видео",
                    &["mp4", "avi", "mov", "mkv", "webm", "3gp", "ts", "m4v"],
                ),
                Some("MEDIA") => dialog.add_filter(
                    "Фото и видео",
                    &[
                        "png", "jpeg", "jpg", "gif", "webp", "bmp", "heic", "heif", "avif",
                        "mp4", "avi", "mov", "mkv", "webm", "3gp", "ts", "m4v",
                    ],
                ),
                Some("AUDIO") => dialog.add_filter(
                    "Аудио",
                    &["mp3", "ogg", "wav", "m4a", "aac", "flac", "opus", "wma"],
                ),
                Some("JSON") => dialog.add_filter("Конфиг", &["json"]),
                Some(other) => dialog.add_filter(name.as_deref().unwrap_or("Файлы"), &[other]),
                None => dialog,
            };
        }

        let picked_paths = if allow_multiple {
            dialog.blocking_pick_files().unwrap_or_default()
        } else {
            dialog.blocking_pick_file().into_iter().collect()
        };

        if picked_paths.is_empty() {
            return Err("CANCEL".into());
        }

        let mut items = Vec::with_capacity(picked_paths.len());
        for file_path in picked_paths {
            let path_str = file_path.to_string();
            let orig_name = std::path::Path::new(&path_str)
                .file_name()
                .and_then(|n| n.to_str())
                .map(|s| s.to_string());
            let detected = mime_guess::from_path(&path_str).first_raw().map(|s| s.to_string());
            let mime_type = resolve_picked_mime(detected, orig_name.as_deref(), kind);

            items.push(json!({
                "uri": path_str,
                "mime_type": mime_type,
                "name": orig_name
            }));
        }

        build_pick_result(items)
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

async fn build_zip_bytes(files: HashMap<String, Vec<u8>>) -> Result<Vec<u8>, String> {
    tokio::task::spawn_blocking(move || -> Result<Vec<u8>, String> {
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
    .map_err(|e| e.to_string())?
}

#[tauri::command]
#[allow(unused_variables)]
pub async fn save_trace_zip(
    app: tauri::AppHandle,
    name: String,
    bytes: Vec<u8>,
) -> Result<String, String> {
    #[cfg(target_os = "android")]
    {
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
        return Ok(uri.uri.as_str().to_string());
    }

    #[cfg(not(target_os = "android"))]
    {
        let mut path = dirs::download_dir().ok_or("Cannot find download dir")?;
        path.push(&name);
        tokio::fs::write(&path, &bytes).await.map_err(|e| e.to_string())?;
        Ok(path.to_string_lossy().to_string())
    }
}

#[tauri::command]
pub async fn save_trace_archive(
    app: tauri::AppHandle,
    name: String,
    files: HashMap<String, Vec<u8>>,
) -> Result<String, String> {
    let zip_bytes = build_zip_bytes(files).await?;
    save_trace_zip(app, name, zip_bytes).await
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
        let converted = convert_media_if_needed(&app, &path_str, video, None, None).await;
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

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BakeVideoEditsParams {
    pub source_path: String,
    pub overlay_png_base64: Option<String>,
    pub audio_path: Option<String>,
    pub is_still_image: Option<bool>,
    pub crop_x: Option<u32>,
    pub crop_y: Option<u32>,
    pub crop_width: Option<u32>,
    pub crop_height: Option<u32>,
    pub target_width: Option<u32>,
    pub target_height: Option<u32>,
    pub start_sec: Option<f64>,
    pub end_sec: Option<f64>,
    pub filter_id: Option<String>,
    pub muted: Option<bool>,
    pub job_id: Option<String>,
}

fn map_story_filter_to_ffmpeg(filter_id: Option<&str>) -> Option<&'static str> {
    match filter_id {
        Some("warm") => Some("eq=saturation=1.4:gamma_r=1.08:gamma_b=0.92"),
        Some("cool") => Some("hue=h=190:s=1.2"),
        Some("bw") => Some("hue=s=0"),
        Some("cyber") => Some("eq=contrast=1.3:saturation=1.8,hue=h=90"),
        Some("vintage") => Some("colorchannelmixer=.393:.769:.189:0:.349:.686:.168:0:.272:.534:.131,eq=contrast=1.1:brightness=-0.05"),
        _ => None,
    }
}

#[tauri::command]
pub async fn bake_video_edits(
    app: tauri::AppHandle,
    params: BakeVideoEditsParams,
) -> Result<String, String> {
    use base64::Engine;
    use std::io::{BufRead, BufReader};
    use std::process::{Command, Stdio};
    use tauri::{Emitter, Manager};

    let ffmpeg_ok = Command::new("ffmpeg")
        .arg("-version")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false);
    if !ffmpeg_ok {
        return Err("ffmpeg_unavailable".to_string());
    }

    let clean_src = params
        .source_path
        .strip_prefix("file://")
        .unwrap_or(&params.source_path)
        .to_string();

    if !std::path::Path::new(&clean_src).is_file() {
        return Err("source_not_found".to_string());
    }

    let cache_dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("temp_media");
    tokio::fs::create_dir_all(&cache_dir)
        .await
        .map_err(|e| e.to_string())?;

    let uid = uuid::Uuid::new_v4().to_string();
    let out_path = cache_dir.join(format!("{}_baked.mp4", uid));
    let out_str = out_path.to_string_lossy().to_string();

    let mut overlay_path: Option<std::path::PathBuf> = None;
    if let Some(ref b64_raw) = params.overlay_png_base64 {
        let b64_clean = b64_raw.split(',').next_back().unwrap_or(b64_raw);
        if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(b64_clean) {
            if !bytes.is_empty() {
                let p = cache_dir.join(format!("{}_overlay.png", uid));
                tokio::fs::write(&p, bytes).await.map_err(|e| e.to_string())?;
                overlay_path = Some(p);
            }
        }
    }

    let clean_audio = params
        .audio_path
        .as_deref()
        .map(|a| a.strip_prefix("file://").unwrap_or(a).to_string())
        .filter(|a| std::path::Path::new(a).is_file());

    let is_still = params.is_still_image.unwrap_or(false);
    let start_sec = params.start_sec.unwrap_or(0.0).max(0.0);
    let duration_sec = params
        .end_sec
        .filter(|e| e.is_finite() && *e > start_sec + 0.05)
        .map(|e| (e - start_sec).max(0.1));

    let explicit_target = match (params.target_width, params.target_height) {
        (Some(w), Some(h)) if w > 1 && h > 1 => Some((w.max(2) & !1, h.max(2) & !1)),
        _ => None,
    };
    let cw = params.crop_width.unwrap_or(0);
    let ch = params.crop_height.unwrap_or(0);
    let cx = params.crop_x.unwrap_or(0);
    let cy = params.crop_y.unwrap_or(0);
    let muted = params.muted.unwrap_or(false);
    let job_id = params.job_id.clone();

    let mut v_filters = Vec::new();
    if cw > 1 && ch > 1 {
        v_filters.push(format!(
            "crop='min({},iw)':'min({},ih)':'min({},iw-min({},iw))':'min({},ih-min({},ih))'",
            cw, ch, cx, cw, cy, ch
        ));
    }
    if let Some((tw, th)) = explicit_target {
        v_filters.push(format!(
            "scale={}:{}:force_original_aspect_ratio=decrease:flags=lanczos,pad={}:{}:(ow-iw)/2:(oh-ih)/2:black,setsar=1",
            tw, th, tw, th
        ));
    } else {
        v_filters.push("scale='min(1280,iw)':-2:flags=lanczos,setsar=1".to_string());
    }
    if let Some(f) = map_story_filter_to_ffmpeg(params.filter_id.as_deref()) {
        v_filters.push(f.to_string());
    }
    v_filters.push("format=yuv420p".to_string());

    let base_chain = format!("[0:v]{}[vbase]", v_filters.join(","));
    let (filter_complex, v_map) = if overlay_path.is_some() {
        if let Some((tw, th)) = explicit_target {
            (
                format!("{};[1:v]scale={}:{}[ov];[vbase][ov]overlay=0:0:format=auto[vout]", base_chain, tw, th),
                "[vout]".to_string(),
            )
        } else {
            (
                format!("{};[1:v][vbase]scale2ref=w=iw:h=ih[ov][vbase_ref];[vbase_ref][ov]overlay=0:0:format=auto[vout]", base_chain),
                "[vout]".to_string(),
            )
        }
    } else {
        (base_chain, "[vbase]".to_string())
    };

    let overlay_cleanup = overlay_path.clone();
    let app_clone = app.clone();
    let out_str_clone = out_str.clone();

    let res = tokio::task::spawn_blocking(move || -> Result<(), String> {
        let mut cmd = Command::new("ffmpeg");
        cmd.arg("-y").arg("-v").arg("error");
        if is_still {
            cmd.args(["-loop", "1", "-framerate", "24"]);
        } else if start_sec > 0.02 {
            cmd.args(["-ss", &format!("{:.3}", start_sec)]);
        }
        cmd.arg("-i").arg(&clean_src);

        let mut next_input_idx = 1usize;
        if let Some(ref ov) = overlay_path {
            cmd.arg("-i").arg(ov);
            next_input_idx += 1;
        }
        let audio_input_idx = if let Some(ref aud) = clean_audio {
            cmd.arg("-i").arg(aud);
            Some(next_input_idx)
        } else {
            None
        };

        if let Some(dur) = duration_sec {
            cmd.args(["-t", &format!("{:.3}", dur)]);
        } else if is_still {
            cmd.args(["-t", "5.0"]);
        }

        cmd.args(["-filter_complex", &filter_complex]);
        cmd.args(["-map", &v_map]);

        if let Some(a_idx) = audio_input_idx {
            cmd.args(["-map", &format!("{}:a:0", a_idx), "-c:a", "aac", "-b:a", "128k", "-shortest"]);
        } else if muted || is_still {
            cmd.arg("-an");
        } else {
            cmd.args(["-map", "0:a?", "-c:a", "aac", "-b:a", "128k"]);
        }

        cmd.args([
            "-c:v", "libx264",
            "-preset", "veryfast",
            "-crf", "23",
            "-pix_fmt", "yuv420p",
            "-movflags", "+faststart",
            "-progress", "pipe:1",
            "-nostats",
        ]);
        cmd.arg(&out_str_clone);
        cmd.stdout(Stdio::piped()).stderr(Stdio::piped());

        let mut child = cmd.spawn().map_err(|e| format!("ffmpeg spawn failed: {}", e))?;
        let total_us = duration_sec.unwrap_or(5.0).max(0.1) * 1_000_000.0;
        if let Some(stdout) = child.stdout.take() {
            let reader = BufReader::new(stdout);
            for line in reader.lines().map_while(Result::ok) {
                if let Some(val) = line.strip_prefix("out_time_us=") {
                    if let Ok(us) = val.trim().parse::<f64>() {
                        let ratio = (us / total_us).clamp(0.0, 0.99);
                        if let Some(ref jid) = job_id {
                            let _ = app_clone.emit(
                                "video-bake-progress",
                                serde_json::json!({ "jobId": jid, "ratio": ratio }),
                            );
                        }
                    }
                }
            }
        }

        let output = child.wait_with_output().map_err(|e| e.to_string())?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr).to_string();
            return Err(format!("ffmpeg failed: {}", stderr));
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?;

    if let Some(ov) = overlay_cleanup {
        let _ = tokio::fs::remove_file(ov).await;
    }

    res?;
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

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
pub struct MediaAlbum {
    pub id: String,
    pub name: String,
    pub count: usize,
    pub media_type: String,
    #[serde(default)]
    pub cover_path: Option<String>,
}

#[cfg(target_os = "android")]
async fn call_main_bool(method: &'static std::ffi::CStr) -> Result<bool, String> {
    let Some(method_str) = jni::strings::JNIStr::from_cstr(method) else {
        return Err("Invalid JNI method name".to_string());
    };
    let method_name = method.to_string_lossy().into_owned();
    tokio::task::spawn_blocking(move || {
        let (Some(vm), Some(main_class)) = (
            crate::notifications::GLOBAL_JVM.get(),
            crate::notifications::GLOBAL_MAIN_ACTIVITY_CLASS.get(),
        ) else {
            let msg = format!("{method_name}: GLOBAL_JVM or GLOBAL_MAIN_ACTIVITY_CLASS not initialized");
            crate::notifications::android_log(5, "MaxPlusMedia", &msg);
            return Err(msg);
        };
        match vm.attach_current_thread(|env| -> Result<bool, jni::errors::Error> {
            env.call_static_method(main_class, method_str, jni::jni_sig!("()Z"), &[])?.z()
        }) {
            Ok(val) => Ok(val),
            Err(e) => {
                let msg = format!("{method_name} JNI call failed: {e}");
                crate::notifications::android_log(6, "MaxPlusMedia", &msg);
                Err(msg)
            }
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(target_os = "android")]
async fn call_main_string(method: &'static std::ffi::CStr, fallback: &'static str) -> Result<String, String> {
    let Some(method_str) = jni::strings::JNIStr::from_cstr(method) else {
        return Err("Invalid JNI method name".to_string());
    };
    let method_name = method.to_string_lossy().into_owned();
    tokio::task::spawn_blocking(move || {
        let (Some(vm), Some(main_class)) = (
            crate::notifications::GLOBAL_JVM.get(),
            crate::notifications::GLOBAL_MAIN_ACTIVITY_CLASS.get(),
        ) else {
            let msg = format!("{method_name}: GLOBAL_JVM or GLOBAL_MAIN_ACTIVITY_CLASS not initialized");
            crate::notifications::android_log(5, "MaxPlusMedia", &msg);
            return Err(msg);
        };
        match vm.attach_current_thread(|env| -> Result<Option<String>, jni::errors::Error> {
            let obj = env
                .call_static_method(
                    main_class,
                    method_str,
                    jni::jni_sig!("()Ljava/lang/String;"),
                    &[],
                )?
                .l()?;
            if obj.is_null() {
                return Ok(None);
            }
            let jstr = env.cast_local::<jni::objects::JString>(obj)?;
            Ok(jstr.try_to_string(env).ok())
        }) {
            Ok(Some(val)) => Ok(val),
            Ok(None) => Ok(fallback.to_string()),
            Err(e) => {
                let msg = format!("{method_name} JNI call failed: {e}");
                crate::notifications::android_log(6, "MaxPlusMedia", &msg);
                Err(msg)
            }
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn check_media_permission() -> Result<bool, String> {
    #[cfg(target_os = "android")]
    {
        return call_main_bool(c"hasMediaPermissionStatic").await;
    }
    #[cfg(not(target_os = "android"))]
    Ok(true)
}

#[tauri::command]
pub async fn check_media_permission_state() -> Result<String, String> {
    #[cfg(target_os = "android")]
    {
        return call_main_string(c"getMediaPermissionStateStatic", "denied").await;
    }
    #[cfg(not(target_os = "android"))]
    Ok("full".to_string())
}

#[tauri::command]
pub async fn request_media_permission() -> Result<bool, String> {
    #[cfg(target_os = "android")]
    {
        return call_main_bool(c"requestMediaPermissionStatic").await;
    }
    #[cfg(not(target_os = "android"))]
    Ok(true)
}

#[tauri::command]
pub async fn request_media_permission_state() -> Result<String, String> {
    #[cfg(target_os = "android")]
    {
        return call_main_string(c"requestMediaPermissionStateStatic", "denied").await;
    }
    #[cfg(not(target_os = "android"))]
    Ok("full".to_string())
}

#[tauri::command]
pub async fn open_media_settings() -> Result<bool, String> {
    #[cfg(target_os = "android")]
    {
        return call_main_bool(c"openMediaSettingsStatic").await;
    }
    #[cfg(not(target_os = "android"))]
    Ok(false)
}

#[tauri::command]
pub async fn get_media_albums() -> Result<Vec<MediaAlbum>, String> {
    #[cfg(target_os = "android")]
    {
        let json_str = call_main_string(c"getMediaAlbumsJsonStatic", "[]").await?;
        return serde_json::from_str::<Vec<MediaAlbum>>(&json_str).map_err(|e| {
            let msg = format!("get_media_albums JSON parse failed: {e}");
            crate::notifications::android_log(6, "MaxPlusMedia", &msg);
            msg
        });
    }
    #[cfg(not(target_os = "android"))]
    {
        tokio::task::spawn_blocking(|| Ok(collect_desktop_albums()))
            .await
            .map_err(|e| e.to_string())?
    }
}

#[tauri::command]
pub async fn get_recent_media(
    limit: Option<usize>,
    offset: Option<usize>,
    album_id: Option<String>,
    media_type: Option<String>,
) -> Result<Vec<RecentMediaItem>, String> {
    tokio::task::spawn_blocking(move || {
        let max_items = limit.unwrap_or(36).clamp(1, 200);
        let offset_val = offset.unwrap_or(0);
        #[cfg(target_os = "android")]
        {
            let (Some(vm), Some(main_class)) = (
                crate::notifications::GLOBAL_JVM.get(),
                crate::notifications::GLOBAL_MAIN_ACTIVITY_CLASS.get(),
            ) else {
                let msg = "getRecentMediaJsonStatic: GLOBAL_JVM or GLOBAL_MAIN_ACTIVITY_CLASS not initialized".to_string();
                crate::notifications::android_log(5, "MaxPlusMedia", &msg);
                return Err(msg);
            };
            let album_arg = album_id.unwrap_or_default();
            let type_arg = media_type.unwrap_or_default();
            let json_opt = match vm.attach_current_thread(|env| -> Result<Option<String>, jni::errors::Error> {
                let j_album = env.new_string(&album_arg)?;
                let j_type = env.new_string(&type_arg)?;
                let obj = env
                    .call_static_method(
                        main_class,
                        jni::jni_str!("getRecentMediaJsonStatic"),
                        jni::jni_sig!("(IILjava/lang/String;Ljava/lang/String;)Ljava/lang/String;"),
                        &[
                            jni::objects::JValue::Int(max_items as i32),
                            jni::objects::JValue::Int(offset_val as i32),
                            jni::objects::JValue::Object(&j_album),
                            jni::objects::JValue::Object(&j_type),
                        ],
                    )?
                    .l()?;
                if obj.is_null() {
                    return Ok(None);
                }
                let jstr = env.cast_local::<jni::objects::JString>(obj)?;
                Ok(jstr.try_to_string(env).ok())
            }) {
                Ok(v) => v,
                Err(e) => {
                    let msg = format!("getRecentMediaJsonStatic JNI call failed: {e}");
                    crate::notifications::android_log(6, "MaxPlusMedia", &msg);
                    return Err(msg);
                }
            };
            let Some(json_str) = json_opt else {
                return Ok(Vec::new());
            };
            return serde_json::from_str::<Vec<RecentMediaItem>>(&json_str).map_err(|e| {
                let msg = format!("get_recent_media JSON parse failed: {e}");
                crate::notifications::android_log(6, "MaxPlusMedia", &msg);
                msg
            });
        }
        #[cfg(not(target_os = "android"))]
        {
            let mut results = collect_desktop_media(album_id.as_deref(), media_type.as_deref());
            results.sort_by(|a, b| b.modified.cmp(&a.modified));
            if offset_val >= results.len() {
                return Ok(Vec::new());
            }
            let end = (offset_val + max_items).min(results.len());
            Ok(results[offset_val..end].to_vec())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(not(target_os = "android"))]
fn collect_desktop_media_dirs() -> Vec<std::path::PathBuf> {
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
    let mut seen_dirs = std::collections::HashSet::new();
    for dir in candidates {
        if !dir.is_dir() {
            continue;
        }
        if seen_dirs.insert(dir.clone()) {
            all_dirs.push(dir.clone());
        }
        if let Ok(sub_entries) = std::fs::read_dir(&dir) {
            for sub in sub_entries.flatten() {
                let p = sub.path();
                let name = p.file_name().and_then(|s| s.to_str()).unwrap_or("");
                if p.is_dir() && !name.starts_with('.') && name != "node_modules" && name != "target" {
                    if seen_dirs.insert(p.clone()) {
                        all_dirs.push(p);
                    }
                }
            }
        }
    }
    all_dirs
}

#[cfg(not(target_os = "android"))]
fn collect_desktop_media_from_dir(
    dir: &std::path::Path,
    media_type: Option<&str>,
    seen_paths: &mut std::collections::HashSet<String>,
) -> Vec<RecentMediaItem> {
    let image_exts = ["jpg", "jpeg", "png", "webp", "gif", "bmp"];
    let video_exts = ["mp4", "mov", "webm", "mkv", "avi"];
    let filter = media_type.unwrap_or("all");

    let mut results = Vec::new();
    let Ok(entries) = std::fs::read_dir(dir) else {
        return results;
    };

    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }

        let Some(ext) = path.extension().and_then(|s| s.to_str()).map(|e| e.to_lowercase()) else {
            continue;
        };

        let is_image = image_exts.contains(&ext.as_str());
        let is_video = video_exts.contains(&ext.as_str());

        if !is_image && !is_video {
            continue;
        }
        if (filter == "photo" && !is_image) || (filter == "video" && !is_video) {
            continue;
        }

        let path_str = path.to_string_lossy().to_string();
        if !seen_paths.insert(path_str.clone()) {
            continue;
        }

        let Ok(metadata) = entry.metadata() else {
            continue;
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
    results
}

#[cfg(not(target_os = "android"))]
fn collect_desktop_media(album_id: Option<&str>, media_type: Option<&str>) -> Vec<RecentMediaItem> {
    let mut seen_paths = std::collections::HashSet::new();
    let mut results = Vec::new();

    let dirs: Vec<std::path::PathBuf> = match album_id {
        Some(id) if !id.is_empty() && id != "all" && id != "photos" && id != "videos" => {
            let p = std::path::PathBuf::from(id);
            if p.is_dir() { vec![p] } else { Vec::new() }
        }
        _ => collect_desktop_media_dirs(),
    };

    for dir in dirs {
        results.extend(collect_desktop_media_from_dir(&dir, media_type, &mut seen_paths));
    }
    results
}

#[cfg(not(target_os = "android"))]
fn collect_desktop_albums() -> Vec<MediaAlbum> {
    let dirs = collect_desktop_media_dirs();
    let mut seen_paths = std::collections::HashSet::new();
    let mut all_items = Vec::new();
    let mut folder_albums = Vec::new();

    for dir in dirs {
        let mut items = collect_desktop_media_from_dir(&dir, None, &mut seen_paths);
        if items.is_empty() {
            continue;
        }
        items.sort_by(|a, b| b.modified.cmp(&a.modified));
        let cover = items.first().filter(|i| !i.is_video).map(|i| i.path.clone());
        let name = dir
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| dir.to_string_lossy().to_string());
        folder_albums.push(MediaAlbum {
            id: dir.to_string_lossy().to_string(),
            name,
            count: items.len(),
            media_type: "all".to_string(),
            cover_path: cover,
        });
        all_items.extend(items);
    }

    all_items.sort_by(|a, b| b.modified.cmp(&a.modified));
    let mut albums = Vec::new();
    if !all_items.is_empty() {
        let all_cover = all_items.first().filter(|i| !i.is_video).map(|i| i.path.clone());
        albums.push(MediaAlbum {
            id: "all".to_string(),
            name: "Все медиа".to_string(),
            count: all_items.len(),
            media_type: "all".to_string(),
            cover_path: all_cover,
        });
        let photos: Vec<&RecentMediaItem> = all_items.iter().filter(|i| !i.is_video).collect();
        if !photos.is_empty() {
            albums.push(MediaAlbum {
                id: "photos".to_string(),
                name: "Фото".to_string(),
                count: photos.len(),
                media_type: "photo".to_string(),
                cover_path: photos.first().map(|i| i.path.clone()),
            });
        }
        let videos_count = all_items.iter().filter(|i| i.is_video).count();
        if videos_count > 0 {
            albums.push(MediaAlbum {
                id: "videos".to_string(),
                name: "Видео".to_string(),
                count: videos_count,
                media_type: "video".to_string(),
                cover_path: None,
            });
        }
    }
    folder_albums.sort_by(|a, b| b.count.cmp(&a.count));
    albums.extend(folder_albums);
    albums
}
