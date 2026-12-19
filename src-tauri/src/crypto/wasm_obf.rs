use base64::{engine::general_purpose::STANDARD, Engine as _};
use rand::RngCore;
use std::collections::HashMap;
use std::path::Path;
use std::sync::{LazyLock, Mutex};
use wasmi::{Caller, Config, Engine, Linker, Module, Store};

const BUILTIN_RU_WASM: &[u8] =
    include_bytes!("../../../src/lib/crypto/builtin-plugins/ru/codec.wasm");
const BUILTIN_WORDS_WASM: &[u8] =
    include_bytes!("../../../src/lib/crypto/builtin-plugins/words/codec.wasm");

const DEFAULT_FUEL_BUDGET: u64 = 10_000_000;

struct WasmObfInstance {
    id: String,
    detect_priority: i32,
    store: Store<()>,
    instance: wasmi::Instance,
    dict_loaded_sha: Option<String>,
    dict_file_sig: Option<(u64, std::time::SystemTime)>,
}

impl WasmObfInstance {
    fn from_bytes(id: String, detect_priority: i32, wasm_bytes: &[u8]) -> Result<Self, String> {
        let mut config = Config::default();
        config.consume_fuel(true);
        let engine = Engine::new(&config);
        let module = Module::new(&engine, wasm_bytes).map_err(|e| format!("wasm module: {e}"))?;
        let mut store = Store::new(&engine, ());
        store
            .set_fuel(DEFAULT_FUEL_BUDGET)
            .map_err(|e| format!("set_fuel: {e}"))?;

        let mut linker = <Linker<()>>::new(&engine);
        linker
            .func_wrap(
                "env",
                "random_bytes",
                |mut caller: Caller<'_, ()>, ptr: i32, len: i32| {
                    if ptr < 0 || len <= 0 {
                        return;
                    }
                    let Some(wasmi::Extern::Memory(mem)) = caller.get_export("memory") else {
                        return;
                    };
                    let data = mem.data_mut(&mut caller);
                    let start = ptr as usize;
                    let end = start.saturating_add(len as usize);
                    if end <= data.len() {
                        rand::thread_rng().fill_bytes(&mut data[start..end]);
                    }
                },
            )
            .map_err(|e| format!("linker wrap: {e}"))?;

        let instance = linker
            .instantiate(&mut store, &module)
            .map_err(|e| format!("instantiate: {e}"))?
            .start(&mut store)
            .map_err(|e| format!("start: {e}"))?;

        Ok(Self {
            id,
            detect_priority,
            store,
            instance,
            dict_loaded_sha: None,
            dict_file_sig: None,
        })
    }

    fn reset_fuel(&mut self, budget: u64) -> Result<(), String> {
        self.store
            .set_fuel(budget)
            .map_err(|e| format!("set_fuel: {e}"))
    }

    fn write_bytes(&mut self, bytes: &[u8]) -> Result<(i32, i32), String> {
        let alloc = self
            .instance
            .get_typed_func::<i32, i32>(&self.store, "alloc")
            .map_err(|e| format!("missing alloc: {e}"))?;
        let ptr = alloc
            .call(&mut self.store, bytes.len() as i32)
            .map_err(|e| format!("alloc call: {e}"))?;
        let mem = self
            .instance
            .get_memory(&self.store, "memory")
            .ok_or("missing memory")?;
        let data = mem.data_mut(&mut self.store);
        let start = ptr as usize;
        let end = start.saturating_add(bytes.len());
        if end > data.len() {
            return Err("wasm memory out of bounds".into());
        }
        data[start..end].copy_from_slice(bytes);
        Ok((ptr, bytes.len() as i32))
    }

    fn free_bytes(&mut self, ptr: i32, len: i32) {
        if let Ok(dealloc) = self
            .instance
            .get_typed_func::<(i32, i32), ()>(&self.store, "dealloc")
        {
            let _ = dealloc.call(&mut self.store, (ptr, len));
        }
    }

    fn read_packed_result(&mut self, packed: i64) -> Result<Vec<u8>, String> {
        if packed == 0 {
            return Err("wasm returned null".into());
        }
        let u = packed as u64;
        let out_ptr = (u >> 32) as i32;
        let out_len = (u & 0xFFFF_FFFF) as i32;
        if out_ptr < 0 || out_len <= 0 {
            return Err("invalid wasm result".into());
        }
        let mem = self
            .instance
            .get_memory(&self.store, "memory")
            .ok_or("missing memory")?;
        let data = mem.data(&self.store);
        let start = out_ptr as usize;
        let end = start.saturating_add(out_len as usize);
        if end > data.len() {
            return Err("wasm output out of bounds".into());
        }
        let out = data[start..end].to_vec();
        self.free_bytes(out_ptr, out_len);
        Ok(out)
    }

    fn ensure_dict(&mut self, root: &Path) -> bool {
        let dict_path = root.join("data").join("dictionary");
        let Ok(meta) = std::fs::metadata(&dict_path) else {
            self.dict_file_sig = None;
            return false;
        };
        let file_sig = meta.modified().ok().map(|m| (meta.len(), m));
        if file_sig.is_some() && self.dict_file_sig == file_sig && self.dict_loaded_sha.is_some() {
            return true;
        }
        let Some(store_val) = crate::stores::Storage::new(None).load(&dict_path) else {
            return false;
        };
        let Some(data_val) = store_val.get("data").filter(|v| v.is_object()) else {
            return false;
        };
        let sha = data_val
            .get("model_sha256")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        if self.dict_loaded_sha.as_deref() == Some(sha.as_str()) && !sha.is_empty() {
            self.dict_file_sig = file_sig;
            return true;
        }
        if let Some(bin_b64) = data_val.get("bin_b64").and_then(|v| v.as_str()) {
            if let (Ok(bin_bytes), Ok(init_bin_fn)) = (
                STANDARD.decode(bin_b64),
                self.instance
                    .get_typed_func::<(i32, i32), i32>(&self.store, "init_dict_bin"),
            ) {
                if self.reset_fuel(100_000_000).is_err() {
                    return false;
                }
                let Ok((ptr, len)) = self.write_bytes(&bin_bytes) else {
                    return false;
                };
                let ok = init_bin_fn.call(&mut self.store, (ptr, len)).unwrap_or(0) == 1;
                self.free_bytes(ptr, len);
                if ok {
                    self.dict_loaded_sha = Some(sha);
                    self.dict_file_sig = file_sig;
                    return true;
                }
            }
        }

        let Ok(init_fn) = self
            .instance
            .get_typed_func::<(i32, i32), i32>(&self.store, "init_dict")
        else {
            return true;
        };
        let Ok(json_bytes) = serde_json::to_vec(data_val) else {
            return false;
        };
        if self.reset_fuel(100_000_000).is_err() {
            return false;
        }
        let Ok((ptr, len)) = self.write_bytes(&json_bytes) else {
            return false;
        };
        let ok = init_fn.call(&mut self.store, (ptr, len)).unwrap_or(0) == 1;
        self.free_bytes(ptr, len);
        if ok {
            self.dict_loaded_sha = Some(sha);
            self.dict_file_sig = file_sig;
        }
        ok
    }

    fn detect(&mut self, text: &str) -> bool {
        let Ok(detect_fn) = self
            .instance
            .get_typed_func::<(i32, i32), i32>(&self.store, "detect")
        else {
            return false;
        };
        if self.reset_fuel(DEFAULT_FUEL_BUDGET).is_err() {
            return false;
        }
        let Ok((ptr, len)) = self.write_bytes(text.as_bytes()) else {
            return false;
        };
        let matched = detect_fn.call(&mut self.store, (ptr, len)).unwrap_or(0) == 1;
        self.free_bytes(ptr, len);
        matched
    }

    fn deobfuscate(&mut self, text: &str) -> Result<Vec<u8>, String> {
        let deobf_fn = self
            .instance
            .get_typed_func::<(i32, i32), i64>(&self.store, "deobfuscate")
            .map_err(|e| format!("missing deobfuscate: {e}"))?;
        self.reset_fuel(DEFAULT_FUEL_BUDGET)?;
        let (ptr, len) = self.write_bytes(text.as_bytes())?;
        let res = deobf_fn.call(&mut self.store, (ptr, len));
        self.free_bytes(ptr, len);
        let packed = res.map_err(|e| format!("deobfuscate trap: {e}"))?;
        self.read_packed_result(packed)
    }

    #[cfg(test)]
    fn obfuscate(&mut self, bytes: &[u8]) -> Result<String, String> {
        let obf_fn = self
            .instance
            .get_typed_func::<(i32, i32), i64>(&self.store, "obfuscate")
            .map_err(|e| format!("missing obfuscate: {e}"))?;
        self.reset_fuel(DEFAULT_FUEL_BUDGET)?;
        let (ptr, len) = self.write_bytes(bytes)?;
        let res = obf_fn.call(&mut self.store, (ptr, len));
        self.free_bytes(ptr, len);
        let packed = res.map_err(|e| format!("obfuscate trap: {e}"))?;
        let out = self.read_packed_result(packed)?;
        String::from_utf8(out).map_err(|e| format!("utf8: {e}"))
    }
}

struct WasmObfCache {
    builtins_loaded: bool,
    instances: Vec<WasmObfInstance>,
    plugin_hashes: HashMap<String, String>,
    meta_loaded: bool,
    meta_stamp: Option<(Option<std::time::SystemTime>, u64)>,
}

static WASM_OBF_CACHE: LazyLock<Mutex<WasmObfCache>> = LazyLock::new(|| {
    Mutex::new(WasmObfCache {
        builtins_loaded: false,
        instances: Vec::new(),
        plugin_hashes: HashMap::new(),
        meta_loaded: false,
        meta_stamp: None,
    })
});

fn parse_semver_tuple(v: &str) -> Option<(u64, u64, u64)> {
    let base = v.split(['-', '+']).next()?.trim();
    let mut parts = base.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    let patch = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    Some((major, minor, patch))
}

fn satisfies_app_version(manifest: &serde_json::Value) -> bool {
    let Some(cur) = parse_semver_tuple(env!("CARGO_PKG_VERSION")) else {
        return true;
    };
    if let Some(min_v) = manifest.get("minAppVersion").and_then(|v| v.as_str()).and_then(parse_semver_tuple) {
        if cur < min_v {
            return false;
        }
    }
    if let Some(max_v) = manifest.get("maxAppVersion").and_then(|v| v.as_str()).and_then(parse_semver_tuple) {
        if cur > max_v {
            return false;
        }
    }
    true
}

fn ensure_instances(cache: &mut WasmObfCache, root: &Path) {
    let mut changed = false;
    if !cache.builtins_loaded {
        if let Ok(ru) = WasmObfInstance::from_bytes("ru".to_string(), 10, BUILTIN_RU_WASM) {
            cache.instances.push(ru);
        }
        if let Ok(words) = WasmObfInstance::from_bytes("words".to_string(), 90, BUILTIN_WORDS_WASM) {
            cache.instances.push(words);
        }
        cache.builtins_loaded = true;
        changed = true;
    }

    let meta_path = root.join("data").join("common").join("plugin_meta");
    let current_stamp = std::fs::metadata(&meta_path)
        .ok()
        .map(|m| (m.modified().ok(), m.len()));
    if cache.meta_loaded && cache.meta_stamp == current_stamp {
        if changed {
            cache.instances.sort_by_key(|i| i.detect_priority);
        }
        return;
    }
    cache.meta_loaded = true;
    cache.meta_stamp = current_stamp;

    let mut active_plugin_ids = std::collections::HashSet::new();
    if let Some(meta) = crate::stores::generic::load_plugin_meta_at(root) {
        if let Some(arr) = meta.get("plugins").and_then(|v| v.as_array()) {
            for entry in arr {
                if !entry.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false) {
                    continue;
                }
                let Some(plugin_id) = entry.get("id").and_then(|v| v.as_str()) else {
                    continue;
                };
                let Some(manifest) = entry.get("manifest") else {
                    continue;
                };
                let has_crypto_perm = manifest
                    .get("permissions")
                    .and_then(|v| v.as_array())
                    .map(|perms| perms.iter().any(|p| p.as_str() == Some("crypto")))
                    .unwrap_or(false);
                if !has_crypto_perm || !satisfies_app_version(manifest) {
                    continue;
                }
                let Some(cw) = manifest.get("cryptoWasm") else {
                    continue;
                };
                let Some(wasm_path) = cw.get("wasm").and_then(|v| v.as_str()) else {
                    continue;
                };
                let local_id = cw.get("id").and_then(|v| v.as_str()).unwrap_or("wasm");
                let full_id = format!("{plugin_id}:{local_id}");
                let detect_priority = cw
                    .get("detectPriority")
                    .and_then(|v| v.as_i64())
                    .unwrap_or(50) as i32;
                let hash = entry
                    .get("sourceHash")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                if cache.plugin_hashes.get(&full_id).map(|s| s.as_str()) == Some(hash.as_str())
                    && cache.instances.iter().any(|i| i.id == full_id)
                {
                    active_plugin_ids.insert(full_id);
                    continue;
                }
                cache.instances.retain(|i| i.id != full_id);
                cache.plugin_hashes.remove(&full_id);
                let Some(files) = entry.get("files").and_then(|v| v.as_object()) else {
                    continue;
                };
                let clean_path = wasm_path.trim_start_matches("./");
                let Some(data_uri) = files
                    .get(wasm_path)
                    .or_else(|| files.get(clean_path))
                    .and_then(|v| v.as_str())
                else {
                    continue;
                };
                let Some(b64) = data_uri.strip_prefix("data:application/wasm;base64,") else {
                    continue;
                };
                let Ok(wasm_bytes) = STANDARD.decode(b64) else {
                    continue;
                };
                if let Ok(inst) =
                    WasmObfInstance::from_bytes(full_id.clone(), detect_priority, &wasm_bytes)
                {
                    cache.instances.push(inst);
                    cache.plugin_hashes.insert(full_id.clone(), hash);
                    active_plugin_ids.insert(full_id);
                }
            }
        }
    }

    cache
        .instances
        .retain(|i| i.id == "ru" || i.id == "words" || active_plugin_ids.contains(&i.id));
    cache
        .plugin_hashes
        .retain(|id, _| active_plugin_ids.contains(id));
    cache.instances.sort_by_key(|i| i.detect_priority);
}

pub fn decode_first(root: &Path, raw_text: &str) -> Option<(Option<String>, Vec<u8>)> {
    if let Ok(mut cache) = WASM_OBF_CACHE.lock() {
        ensure_instances(&mut cache, root);
        for inst in &mut cache.instances {
            if inst.id == "words" {
                if !raw_text.contains(' ') || !inst.ensure_dict(root) {
                    continue;
                }
            }
            if inst.detect(raw_text) {
                if let Ok(bytes) = inst.deobfuscate(raw_text) {
                    if !bytes.is_empty()
                        && ((bytes[0] >> 6) & 0x03) == crate::crypto::protocol::PROTOCOL_VERSION
                    {
                        return Some((Some(inst.id.clone()), bytes));
                    }
                }
            }
        }
    }

    if let Ok(b) = STANDARD.decode(raw_text) {
        if !b.is_empty() && ((b[0] >> 6) & 0x03) == crate::crypto::protocol::PROTOCOL_VERSION {
            return Some((None, b));
        }
    }

    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_wasmi_builtin_ru_wasm_roundtrip() {
        let mut inst =
            WasmObfInstance::from_bytes("ru".into(), 10, BUILTIN_RU_WASM).expect("load ru wasm");
        let payload = b"hello-from-wasmi-foss-daemon-test";
        let obf = inst.obfuscate(payload).expect("obfuscate");
        assert!(inst.detect(&obf));
        let dec = inst.deobfuscate(&obf).expect("deobfuscate");
        assert_eq!(dec, payload);
    }

    #[test]
    fn test_wasmi_builtin_words_wasm_roundtrip() {
        let mut inst = WasmObfInstance::from_bytes("words".into(), 90, BUILTIN_WORDS_WASM)
            .expect("load words wasm");
        let corpus = "один два три четыре пять шесть семь восемь девять десять \
                      один три пять семь девять два четыре шесть восемь десять \
                      привет мир как дела сегодня завтра вчера хорошо отлично \
                      привет друг это тестовый корпус слов для марковской цепи";
        let build_fn = inst
            .instance
            .get_typed_func::<(i32, i32), i64>(&inst.store, "build_model_json")
            .expect("build_model_json");
        inst.reset_fuel(100_000_000).unwrap();
        let (ptr, len) = inst.write_bytes(corpus.as_bytes()).unwrap();
        let packed = build_fn.call(&mut inst.store, (ptr, len)).unwrap();
        inst.free_bytes(ptr, len);
        let model_json = inst.read_packed_result(packed).unwrap();
        assert!(!model_json.is_empty());

        let payload = b"words-wasmi-test";
        let obf = inst.obfuscate(payload).expect("obfuscate");
        assert!(inst.detect(&obf));
        let dec = inst.deobfuscate(&obf).expect("deobfuscate");
        assert_eq!(dec, payload);
    }
}
