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

fn main() {
    build_linux_gst_fix();

    tauri_build::build()
}
