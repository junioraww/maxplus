#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(target_os = "linux")]
const LINUX_GST_FIX_SO: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/libmaxplus_gst_fix.so"));

#[cfg(target_os = "linux")]
fn can_dlopen_shared(path: &std::path::Path) -> bool {
    extern "C" {
        fn dlopen(filename: *const std::os::raw::c_char, flags: std::os::raw::c_int) -> *mut std::os::raw::c_void;
        fn dlclose(handle: *mut std::os::raw::c_void) -> std::os::raw::c_int;
    }
    let Some(s) = path.to_str() else {
        return false;
    };
    let Ok(cstr) = std::ffi::CString::new(s) else {
        return false;
    };
    unsafe {
        let handle = dlopen(cstr.as_ptr(), 1);
        if handle.is_null() {
            return false;
        }
        dlclose(handle);
        true
    }
}

#[cfg(target_os = "linux")]
fn setup_linux_gst_preload() {
    use std::os::unix::fs::{MetadataExt, PermissionsExt};

    if LINUX_GST_FIX_SO.is_empty() {
        return;
    }

    let mut hash: u64 = 0xcbf29ce484222325;
    for &b in LINUX_GST_FIX_SO {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    let filename = format!("libmaxplus_gst_fix-{hash:016x}.so");

    let mut dirs = Vec::new();
    if let Some(runtime_dir) = std::env::var_os("XDG_RUNTIME_DIR").filter(|s| !s.is_empty()) {
        dirs.push(std::path::PathBuf::from(runtime_dir).join("maxplus"));
    }
    if let Some(cache_home) = std::env::var_os("XDG_CACHE_HOME").filter(|s| !s.is_empty()) {
        dirs.push(std::path::PathBuf::from(cache_home).join("maxplus"));
    } else if let Some(home) = std::env::var_os("HOME").filter(|s| !s.is_empty()) {
        dirs.push(std::path::PathBuf::from(home).join(".cache").join("maxplus"));
    }

    let mut installed_path = None;
    for dir in dirs {
        if std::fs::create_dir_all(&dir).is_err() {
            continue;
        }
        let Ok(dir_meta) = std::fs::symlink_metadata(&dir) else {
            continue;
        };
        if dir_meta.file_type().is_symlink() || !dir_meta.is_dir() {
            continue;
        }
        if std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700)).is_err() {
            continue;
        }

        let target = dir.join(&filename);
        let Some(target_str) = target.to_str() else {
            continue;
        };
        if target_str.contains(':') || target_str.contains(' ') {
            continue;
        }

        let up_to_date = match std::fs::symlink_metadata(&target) {
            Ok(m) if !m.file_type().is_symlink() && m.is_file() && m.uid() == dir_meta.uid() => {
                std::fs::read(&target).ok().as_deref() == Some(LINUX_GST_FIX_SO)
            }
            _ => false,
        };

        if !up_to_date {
            let tmp = dir.join(format!(".{filename}.{}.tmp", std::process::id()));
            if std::fs::write(&tmp, LINUX_GST_FIX_SO).is_err() {
                let _ = std::fs::remove_file(&tmp);
                continue;
            }
            if std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o700)).is_err() {
                let _ = std::fs::remove_file(&tmp);
                continue;
            }
            if std::fs::rename(&tmp, &target).is_err() {
                let _ = std::fs::remove_file(&tmp);
                continue;
            }
        } else if std::fs::set_permissions(&target, std::fs::Permissions::from_mode(0o700)).is_err() {
            continue;
        }

        if !can_dlopen_shared(&target) {
            continue;
        }

        installed_path = Some(target);
        break;
    }

    if let Some(so_path) = installed_path.and_then(|p| p.into_os_string().into_string().ok()) {
        let existing = std::env::var("LD_PRELOAD").unwrap_or_default();
        let already_present = existing
            .split(|c| c == ':' || c == ' ')
            .any(|entry| entry == so_path);
        if !already_present {
            let next = if existing.is_empty() {
                so_path
            } else {
                format!("{so_path}:{existing}")
            };
            std::env::set_var("LD_PRELOAD", next);
        }
    }
}

#[cfg(target_os = "linux")]
fn setup_linux_environment() {
    setup_linux_gst_preload();

    if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }
    // Prevent JavaScriptCore WebAssembly SIMD NeedDebuggerBreak traps in WebKitGTK (e.g. MediaPipe / Opus WASM)
    if std::env::var_os("JSC_useWebAssemblySIMD").is_none() {
        std::env::set_var("JSC_useWebAssemblySIMD", "0");
    }

    let has_plugins = |path: &std::path::Path| -> bool {
        if !path.is_dir() {
            return false;
        }
        std::fs::read_dir(path)
            .map(|mut entries| {
                entries.any(|e| {
                    e.map(|entry| {
                        entry.path().extension().and_then(|s| s.to_str()) == Some("so")
                    })
                    .unwrap_or(false)
                })
            })
            .unwrap_or(false)
    };

    let current_path = std::env::var("GST_PLUGIN_SYSTEM_PATH_1_0").unwrap_or_default();
    let current_dirs: Vec<&str> = current_path
        .split(':')
        .filter(|s| !s.is_empty())
        .collect();

    let current_valid = current_dirs
        .iter()
        .any(|d| has_plugins(std::path::Path::new(d)));

    if !current_valid {
        let candidates = [
            "/usr/lib/gstreamer-1.0",
            "/usr/lib64/gstreamer-1.0",
            "/usr/lib/x86_64-linux-gnu/gstreamer-1.0",
            "/usr/local/lib/gstreamer-1.0",
        ];
        let found: Vec<&str> = candidates
            .iter()
            .copied()
            .filter(|c| has_plugins(std::path::Path::new(c)))
            .collect();

        if !found.is_empty() {
            std::env::set_var("GST_PLUGIN_SYSTEM_PATH_1_0", found.join(":"));
        } else if !current_dirs.is_empty() {
            std::env::remove_var("GST_PLUGIN_SYSTEM_PATH_1_0");
        }
    }

    if let Ok(scanner) = std::env::var("GST_PLUGIN_SCANNER") {
        if !std::path::Path::new(&scanner).exists() {
            std::env::remove_var("GST_PLUGIN_SCANNER");
        }
    }

    if std::env::var_os("GST_PLUGIN_SCANNER").is_none() {
        let scanner_candidates = [
            "/usr/lib/gstreamer-1.0/gst-plugin-scanner",
            "/usr/lib64/gstreamer-1.0/gst-plugin-scanner",
            "/usr/lib/x86_64-linux-gnu/gstreamer1.0/gstreamer-1.0/gst-plugin-scanner",
            "/usr/libexec/gstreamer-1.0/gst-plugin-scanner",
        ];
        for candidate in scanner_candidates {
            if std::path::Path::new(candidate).exists() {
                std::env::set_var("GST_PLUGIN_SCANNER", candidate);
                break;
            }
        }
    }
}

fn main() {
    #[cfg(target_os = "linux")]
    setup_linux_environment();

    maxplus_lib::run();
}
