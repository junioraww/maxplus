fn build_linux_gst_fix() {
    use std::env;
    use std::fs;
    use std::io::ErrorKind;
    use std::path::PathBuf;
    use std::process::Command;

    if env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("linux") {
        return;
    }

    println!("cargo:rerun-if-changed=src/linux_gst_fix.c");
    println!("cargo:rerun-if-env-changed=CC");

    let out_dir = PathBuf::from(env::var_os("OUT_DIR").expect("OUT_DIR not set"));
    let out_so = out_dir.join("libmaxplus_gst_fix.so");

    let target = env::var("TARGET").unwrap_or_default();
    let host = env::var("HOST").unwrap_or_default();
    let cc_target_key = format!("CC_{}", target.replace('-', "_"));

    let mut candidates = Vec::new();
    if let Ok(cc) = env::var(&cc_target_key) {
        candidates.push(cc);
    }
    if target == host || env::var_os(&cc_target_key).is_none() {
        if let Ok(cc) = env::var("CC") {
            candidates.push(cc);
        }
    }
    if !target.is_empty() && target != host {
        let arch_prefix = target.split('-').next().unwrap_or_default();
        if !arch_prefix.is_empty() {
            candidates.push(format!("{arch_prefix}-linux-gnu-gcc"));
        }
    }
    candidates.extend(["cc".to_string(), "gcc".to_string(), "clang".to_string()]);

    for compiler in candidates {
        match Command::new(&compiler)
            .args(["-shared", "-fPIC", "-O2", "-Wall", "-Wextra", "-Wl,-s"])
            .arg("src/linux_gst_fix.c")
            .arg("-o")
            .arg(&out_so)
            .arg("-ldl")
            .status()
        {
            Ok(status) if status.success() => return,
            Ok(status) => {
                panic!("C compiler '{compiler}' failed building src/linux_gst_fix.c with {status}");
            }
            Err(err) if err.kind() == ErrorKind::NotFound => continue,
            Err(err) => {
                panic!("Failed to execute C compiler '{compiler}': {err}");
            }
        }
    }

    println!("cargo:warning=No Linux C compiler found to build src/linux_gst_fix.c; GStreamer videorate preload fix disabled");
    let _ = fs::write(&out_so, []);
}

fn build_builtin_wasm() {
    use std::env;
    use std::fs;
    use std::path::PathBuf;
    use std::process::Command;

    let manifest_dir = PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    let root = manifest_dir.parent().expect("workspace root");

    for (name, artifact) in [("ru", "maxplus_obf_ru.wasm"), ("words", "maxplus_obf_words.wasm")] {
        let crate_dir = root.join("src-wasm").join(name);
        let cargo_toml = crate_dir.join("Cargo.toml");
        let cargo_lock = crate_dir.join("Cargo.lock");
        let src_lib = crate_dir.join("src").join("lib.rs");
        let target_dir = crate_dir.join("target");
        println!("cargo:rerun-if-changed={}", cargo_toml.display());
        println!("cargo:rerun-if-changed={}", cargo_lock.display());
        println!("cargo:rerun-if-changed={}", src_lib.display());

        let out_wasm = root
            .join("src")
            .join("lib")
            .join("crypto")
            .join("builtin-plugins")
            .join(name)
            .join("codec.wasm");
        let built_wasm = target_dir
            .join("wasm32-unknown-unknown")
            .join("release")
            .join(artifact);

        let needs_build = match fs::metadata(&out_wasm) {
            Ok(out_m) if out_m.len() > 0 => {
                let out_mtime = out_m.modified().ok();
                [&src_lib, &cargo_toml, &cargo_lock]
                    .into_iter()
                    .any(|dep| {
                        fs::metadata(dep)
                            .and_then(|m| m.modified())
                            .ok()
                            .zip(out_mtime)
                            .map(|(s, o)| s > o)
                            .unwrap_or(false)
                    })
            }
            _ => true,
        };

        if !needs_build {
            continue;
        }

        if let Ok(list) = Command::new("rustup")
            .args(["target", "list", "--installed"])
            .output()
        {
            let stdout = String::from_utf8_lossy(&list.stdout);
            if !stdout.split_whitespace().any(|t| t == "wasm32-unknown-unknown") {
                let _ = Command::new("rustup")
                    .args(["target", "add", "wasm32-unknown-unknown"])
                    .status();
            }
        }

        let status = Command::new("cargo")
            .args([
                "rustc",
                "--manifest-path",
                &cargo_toml.to_string_lossy(),
                "--target-dir",
                &target_dir.to_string_lossy(),
                "--target",
                "wasm32-unknown-unknown",
                "--release",
                "--locked",
            ])
            .status()
            .expect("failed to invoke cargo rustc for builtin wasm plugin");
        assert!(status.success(), "builtin wasm plugin '{name}' build failed");

        if let Some(parent) = out_wasm.parent() {
            let _ = fs::create_dir_all(parent);
        }
        fs::copy(&built_wasm, &out_wasm).expect("failed to copy compiled codec.wasm");
    }
}

fn main() {
    build_linux_gst_fix();
    build_builtin_wasm();

    tauri_build::build()
}
