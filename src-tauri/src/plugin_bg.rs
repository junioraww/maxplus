use base64::Engine;
use rquickjs::loader::{ImportAttributes, Loader, Resolver};
use rquickjs::{Context, Ctx, Function, Module, Promise, Runtime};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

const MAX_RUNTIME_MEMORY_BYTES: usize = 16 * 1024 * 1024;
const MAX_STACK_SIZE_BYTES: usize = 1024 * 1024;
const MAX_EXECUTION_MS: u64 = 20_000;
const MAX_NET_RESPONSE_BYTES: usize = 2 * 1024 * 1024;

#[derive(Clone)]
struct BgPluginSpec {
    id: String,
    entry: String,
    permissions: HashSet<String>,
    files: HashMap<String, String>,
}

struct PluginModuleLoader {
    files: Arc<HashMap<String, String>>,
}

fn normalize_module_path(base: &str, name: &str) -> String {
    let mut parts: Vec<&str> = Vec::new();
    if let Some(parent) = Path::new(base).parent() {
        for comp in parent.components() {
            if let std::path::Component::Normal(s) = comp {
                if let Some(st) = s.to_str() {
                    parts.push(st);
                }
            }
        }
    }
    for seg in name.split(['/', '\\']) {
        match seg {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            other => parts.push(other),
        }
    }
    parts.join("/")
}

impl Resolver for PluginModuleLoader {
    fn resolve<'js>(
        &mut self,
        _ctx: &Ctx<'js>,
        base: &str,
        name: &str,
        _attributes: Option<ImportAttributes<'js>>,
    ) -> rquickjs::Result<String> {
        let rel = normalize_module_path(base, name);
        let plain = name.trim_start_matches("./").to_string();
        for cand in [
            rel.clone(),
            format!("{rel}.js"),
            plain.clone(),
            format!("{plain}.js"),
        ] {
            if self.files.contains_key(&cand) {
                return Ok(cand);
            }
        }
        Err(rquickjs::Error::new_resolving(base, name))
    }
}

impl Loader for PluginModuleLoader {
    fn load<'js>(
        &mut self,
        ctx: &Ctx<'js>,
        name: &str,
        _attributes: Option<ImportAttributes<'js>>,
    ) -> rquickjs::Result<Module<'js, rquickjs::module::Declared>> {
        let code = self
            .files
            .get(name)
            .ok_or_else(|| rquickjs::Error::new_loading(name))?;
        Module::declare(ctx.clone(), name, code.as_str())
    }
}

enum BgWorkerCmd {
    Reload {
        root: PathBuf,
    },
    DispatchMessage {
        root: PathBuf,
        local_id: u64,
        self_uid: i64,
        is_active: bool,
        enc_key: Option<[u8; 32]>,
        client: rumax::MaxClient,
        chat_id: i64,
        message: Value,
    },
}

struct LoadedPlugin {
    _runtime: Runtime,
    context: Context,
}

#[derive(Clone, Default)]
struct ActiveDispatchState {
    root: Option<PathBuf>,
    local_id: u64,
    enc_key: Option<[u8; 32]>,
    client: Option<rumax::MaxClient>,
}

static BG_WORKER_TX: OnceLock<Mutex<Option<mpsc::Sender<BgWorkerCmd>>>> = OnceLock::new();
static HAS_BG_PLUGINS: AtomicBool = AtomicBool::new(false);

fn worker_tx_lock() -> &'static Mutex<Option<mpsc::Sender<BgWorkerCmd>>> {
    BG_WORKER_TX.get_or_init(|| Mutex::new(None))
}

pub fn has_enabled_background_plugins(root: &Path) -> bool {
    let has = !load_bg_plugin_specs(root).is_empty();
    HAS_BG_PLUGINS.store(has, Ordering::SeqCst);
    has
}

pub fn is_background_plugins_active() -> bool {
    HAS_BG_PLUGINS.load(Ordering::SeqCst)
}

fn load_bg_plugin_specs(root: &Path) -> Vec<BgPluginSpec> {
    let Some(meta) = crate::stores::generic::load_plugin_meta_at(root) else {
        return Vec::new();
    };
    let Some(arr) = meta.get("plugins").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|entry| {
            if !entry.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false) {
                return None;
            }
            let manifest = entry.get("manifest")?;
            let bg_entry = manifest.get("background").and_then(|v| v.as_str())?;
            let permissions: HashSet<String> = manifest
                .get("permissions")
                .and_then(|v| v.as_array())
                .map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect())
                .unwrap_or_default();
            if !permissions.contains("background") {
                return None;
            }
            let id = entry.get("id").and_then(|v| v.as_str()).map(String::from)?;
            let mut files = HashMap::new();
            if let Some(files_obj) = entry.get("files").and_then(|v| v.as_object()) {
                for (k, v) in files_obj {
                    if let Some(s) = v.as_str() {
                        files.insert(k.clone(), s.to_string());
                    }
                }
            }
            files.contains_key(bg_entry).then(|| BgPluginSpec {
                id,
                entry: bg_entry.to_string(),
                permissions,
                files,
            })
        })
        .collect()
}

fn is_url_allowed(raw_url: &str) -> bool {
    let Ok(parsed) = url::Url::parse(raw_url) else {
        return false;
    };
    if !matches!(parsed.scheme(), "http" | "https") {
        return false;
    }
    if let Some(host) = parsed.host_str() {
        let h = host.to_ascii_lowercase();
        if matches!(h.as_str(), "localhost" | "127.0.0.1" | "::1" | "0.0.0.0")
            || h.starts_with("169.254.")
        {
            return false;
        }
    }
    true
}

fn resolve_kv_scope(cmd: &str, snapshot: &ActiveDispatchState) -> Option<crate::stores::generic::PluginKvScope> {
    use crate::stores::generic::PluginKvScope;
    if cmd.starts_with("storage_") {
        Some(PluginKvScope::Global)
    } else if cmd.starts_with("account_storage_") {
        Some(PluginKvScope::Account(snapshot.local_id))
    } else if cmd == "vault_get" {
        Some(PluginKvScope::Vault(snapshot.local_id, snapshot.enc_key))
    } else {
        None
    }
}

fn required_permission(cmd: &str) -> Option<&'static str> {
    match cmd {
        "storage_get"
        | "storage_set"
        | "storage_get_all"
        | "account_storage_get"
        | "account_storage_set"
        | "account_storage_get_all" => Some("storage"),
        "vault_get" => Some("vault"),
        "net_fetch" => Some("network"),
        "send_message" | "call_opcode" => Some("api:call"),
        _ => None,
    }
}

fn dispatch_plugin_command(
    spec: &BgPluginSpec,
    state: &Arc<Mutex<ActiveDispatchState>>,
    handle: &tokio::runtime::Handle,
    cmd: &str,
    args: Value,
) -> Result<Value, String> {
    if let Some(perm) = required_permission(cmd) {
        if !spec.permissions.contains(perm) {
            return Err(format!("Permission denied: {perm}"));
        }
    }

    let snapshot = state
        .lock()
        .map_err(|_| "State lock poisoned".to_string())?
        .clone();

    if let Some(scope) = resolve_kv_scope(cmd, &snapshot) {
        let root = snapshot.root.ok_or("No storage root")?;
        let key = args.get("key").and_then(|v| v.as_str()).unwrap_or("");
        return if cmd.ends_with("_get") {
            let val = crate::stores::generic::plugin_kv_get_at(&root, scope, &spec.id, key)?;
            Ok(val.map(Value::String).unwrap_or(Value::Null))
        } else if cmd.ends_with("_set") {
            let val = args.get("value").and_then(|v| v.as_str()).map(String::from);
            crate::stores::generic::plugin_kv_set_at(&root, scope, &spec.id, key, val)?;
            Ok(Value::Null)
        } else {
            crate::stores::generic::plugin_kv_get_all_at(&root, scope, &spec.id)
        };
    }

    match cmd {
        "log" => {
            let level = args.get("level").and_then(|v| v.as_str()).unwrap_or("info");
            let msg = args.get("msg").and_then(|v| v.as_str()).unwrap_or("");
            #[cfg(target_os = "android")]
            {
                let prio = match level {
                    "error" => 6,
                    "warn" => 5,
                    _ => 4,
                };
                crate::notifications::android_log(
                    prio,
                    "MaxPlusPluginBG",
                    &format!("[{}] {}", spec.id, msg),
                );
            }
            #[cfg(not(target_os = "android"))]
            {
                eprintln!("[plugin-bg:{}][{}] {}", spec.id, level, msg);
            }
            Ok(Value::Null)
        }
        "net_fetch" => {
            let url = args.get("url").and_then(|v| v.as_str()).unwrap_or("").to_string();
            if !is_url_allowed(&url) {
                return Err("Blocked URL scheme or host".to_string());
            }
            let opts = args.get("options").cloned().unwrap_or(json!({}));
            let method = opts.get("method").and_then(|v| v.as_str()).map(String::from);
            let headers: Option<HashMap<String, String>> = opts
                .get("headers")
                .and_then(|v| serde_json::from_value(v.clone()).ok());
            let body = opts
                .get("body")
                .and_then(|v| v.as_str())
                .map(|s| s.as_bytes().to_vec());

            let resp = handle.block_on(crate::commands::proxy_http_request(url, method, headers, body))?;
            let raw = base64::engine::general_purpose::STANDARD
                .decode(&resp.body_base64)
                .unwrap_or_default();
            let capped = if raw.len() > MAX_NET_RESPONSE_BYTES {
                &raw[..MAX_NET_RESPONSE_BYTES]
            } else {
                &raw[..]
            };
            Ok(json!({
                "ok": resp.ok,
                "status": resp.status,
                "body": String::from_utf8_lossy(capped),
            }))
        }
        "send_message" => {
            let client = snapshot.client.ok_or("No active client")?;
            let chat_id = args.get("chatId").and_then(|v| v.as_i64()).ok_or("Missing chatId")?;
            let text = args.get("text").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let opts: Option<HashMap<String, Value>> = args
                .get("options")
                .and_then(|v| serde_json::from_value(v.clone()).ok());
            handle
                .block_on(client.send_message(chat_id, text, opts))
                .map(|r| r.payload)
                .map_err(|e| e.to_string())
        }
        "call_opcode" => {
            let client = snapshot.client.ok_or("No active client")?;
            let opcode = args.get("opcode").and_then(|v| v.as_u64()).ok_or("Missing opcode")? as u16;
            let payload = args.get("payload").cloned().unwrap_or(json!({}));
            handle
                .block_on(client.call(opcode, payload))
                .map(|r| r.payload)
                .map_err(|e| e.to_string())
        }
        _ => Err(format!("Unknown plugin command: {cmd}")),
    }
}

fn build_loaded_plugin(
    spec: BgPluginSpec,
    tokio_handle: tokio::runtime::Handle,
    dispatch_state: Arc<Mutex<ActiveDispatchState>>,
    deadline: Arc<Mutex<Option<Instant>>>,
) -> Result<LoadedPlugin, String> {
    let runtime = Runtime::new().map_err(|e| format!("QuickJS runtime init failed: {e}"))?;
    runtime.set_memory_limit(MAX_RUNTIME_MEMORY_BYTES);
    runtime.set_max_stack_size(MAX_STACK_SIZE_BYTES);

    let deadline_clone = deadline.clone();
    runtime.set_interrupt_handler(Some(Box::new(move || {
        deadline_clone
            .lock()
            .ok()
            .and_then(|g| *g)
            .is_some_and(|dl| Instant::now() > dl)
    })));

    let files_arc = Arc::new(spec.files.clone());
    runtime.set_loader(
        PluginModuleLoader {
            files: files_arc.clone(),
        },
        PluginModuleLoader { files: files_arc },
    );

    let context = Context::full(&runtime).map_err(|e| format!("QuickJS context init failed: {e}"))?;
    let spec_invoke = spec.clone();
    let entry_file = spec.entry.clone();

    context.with(|ctx| -> Result<(), String> {
        let invoke_fn = Function::new(ctx.clone(), move |cmd: String, args_json: String| -> String {
            let args: Value = serde_json::from_str(&args_json).unwrap_or(Value::Null);
            match dispatch_plugin_command(&spec_invoke, &dispatch_state, &tokio_handle, &cmd, args) {
                Ok(data) => json!({ "ok": true, "data": data }).to_string(),
                Err(error) => json!({ "ok": false, "error": error }).to_string(),
            }
        })
        .map_err(|e| e.to_string())?;

        ctx.globals()
            .set("__host_invoke", invoke_fn)
            .map_err(|e| e.to_string())?;

        let bootstrap = format!(
            r#"(function() {{
              const listeners = {{ message: [] }};
              function invoke(cmd, args) {{
                const res = JSON.parse(__host_invoke(cmd, JSON.stringify(args || {{}})));
                if (!res.ok) throw new Error(res.error || ('Host error: ' + cmd));
                return res.data;
              }}
              function parseJsonMaybe(raw) {{
                if (raw === null || raw === undefined) return undefined;
                try {{ return JSON.parse(raw); }} catch {{ return raw; }}
              }}
              globalThis.bg = {{
                pluginId: {pid},
                on(event, fn) {{
                  if (typeof fn === 'function' && listeners[event]) listeners[event].push(fn);
                }},
                async __dispatch(event, payloadJson) {{
                  const fns = listeners[event] || [];
                  if (!fns.length) return;
                  const data = JSON.parse(payloadJson);
                  for (const fn of fns) {{
                    try {{
                      await fn(data);
                    }} catch (err) {{
                      invoke('log', {{ level: 'error', msg: err?.stack || err?.message || String(err) }});
                    }}
                  }}
                }},
                storage: {{
                  async get(key) {{ return parseJsonMaybe(invoke('storage_get', {{ key: String(key) }})); }},
                  async set(key, val) {{ invoke('storage_set', {{ key: String(key), value: val === undefined ? null : JSON.stringify(val) }}); }},
                  async remove(key) {{ invoke('storage_set', {{ key: String(key), value: null }}); }},
                  async getAll() {{
                    const raw = invoke('storage_get_all', {{}}) || {{}};
                    const out = {{}};
                    for (const [k, v] of Object.entries(raw)) out[k] = parseJsonMaybe(v);
                    return out;
                  }}
                }},
                accountStorage: {{
                  async get(key) {{ return parseJsonMaybe(invoke('account_storage_get', {{ key: String(key) }})); }},
                  async set(key, val) {{ invoke('account_storage_set', {{ key: String(key), value: val === undefined ? null : JSON.stringify(val) }}); }},
                  async remove(key) {{ invoke('account_storage_set', {{ key: String(key), value: null }}); }},
                  async getAll() {{
                    const raw = invoke('account_storage_get_all', {{}}) || {{}};
                    const out = {{}};
                    for (const [k, v] of Object.entries(raw)) out[k] = parseJsonMaybe(v);
                    return out;
                  }}
                }},
                vault: {{
                  async get(key) {{ return parseJsonMaybe(invoke('vault_get', {{ key: String(key) }})); }}
                }},
                net: {{
                  async fetch(url, options) {{
                    const res = invoke('net_fetch', {{ url: String(url), options: options || {{}} }});
                    return {{
                      ok: Boolean(res.ok),
                      status: res.status || 0,
                      async text() {{ return res.body || ''; }},
                      async json() {{ return JSON.parse(res.body || 'null'); }}
                    }};
                  }}
                }},
                api: {{
                  async sendMessage(chatId, text, options) {{
                    return invoke('send_message', {{ chatId: Number(chatId), text: String(text || ''), options: options || {{}} }});
                  }},
                  async sendTyping(chatId) {{
                    return invoke('call_opcode', {{ opcode: 65, payload: {{ chatId: Number(chatId), type: 'TEXT' }} }});
                  }},
                  async callOpcode(opcode, payload) {{
                    return invoke('call_opcode', {{ opcode: Number(opcode), payload: payload || {{}} }});
                  }}
                }},
                log: {{
                  info: (...a) => invoke('log', {{ level: 'info', msg: a.map(String).join(' ') }}),
                  warn: (...a) => invoke('log', {{ level: 'warn', msg: a.map(String).join(' ') }}),
                  error: (...a) => invoke('log', {{ level: 'error', msg: a.map(String).join(' ') }})
                }}
              }};
            }})();"#,
            pid = serde_json::to_string(&spec.id).unwrap_or_else(|_| "\"unknown\"".to_string())
        );

        if let Ok(mut g) = deadline.lock() {
            *g = Some(Instant::now() + Duration::from_millis(MAX_EXECUTION_MS));
        }
        ctx.eval::<(), _>(bootstrap.as_str()).map_err(|e| e.to_string())?;

        let entry_code = spec
            .files
            .get(&entry_file)
            .ok_or_else(|| "Missing background entry".to_string())?;
        let module = Module::declare(ctx.clone(), entry_file.as_str(), entry_code.as_str())
            .map_err(|e| format!("Module declare error: {e}"))?;
        let (_module, promise) = module.eval().map_err(|e| format!("Module eval error: {e}"))?;
        let _ = ctx.drain_jobs();
        promise.finish::<()>().map_err(|e| format!("Module promise error: {e}"))?;

        if let Ok(mut g) = deadline.lock() {
            *g = None;
        }
        Ok(())
    })?;

    Ok(LoadedPlugin {
        _runtime: runtime,
        context,
    })
}

fn reload_loaded_plugins(
    root: &Path,
    loaded: &mut Vec<LoadedPlugin>,
    tokio_handle: &tokio::runtime::Handle,
    dispatch_state: &Arc<Mutex<ActiveDispatchState>>,
    deadline: &Arc<Mutex<Option<Instant>>>,
) {
    loaded.clear();
    let specs = load_bg_plugin_specs(root);
    HAS_BG_PLUGINS.store(!specs.is_empty(), Ordering::SeqCst);
    for spec in specs {
        if let Ok(p) = build_loaded_plugin(
            spec,
            tokio_handle.clone(),
            dispatch_state.clone(),
            deadline.clone(),
        ) {
            loaded.push(p);
        }
    }
}

fn ensure_worker_started(tokio_handle: tokio::runtime::Handle) -> mpsc::Sender<BgWorkerCmd> {
    let mut guard = worker_tx_lock().lock().unwrap_or_else(|e| e.into_inner());
    if let Some(tx) = guard.as_ref() {
        return tx.clone();
    }

    let (tx, rx) = mpsc::channel::<BgWorkerCmd>();
    *guard = Some(tx.clone());

    std::thread::Builder::new()
        .name("maxplus-plugin-bg".to_string())
        .spawn(move || {
            let mut loaded: Vec<LoadedPlugin> = Vec::new();
            let dispatch_state = Arc::new(Mutex::new(ActiveDispatchState::default()));
            let deadline = Arc::new(Mutex::new(None::<Instant>));

            while let Ok(cmd) = rx.recv() {
                match cmd {
                    BgWorkerCmd::Reload { root } => {
                        if let Ok(mut st) = dispatch_state.lock() {
                            st.root = Some(root.clone());
                        }
                        reload_loaded_plugins(&root, &mut loaded, &tokio_handle, &dispatch_state, &deadline);
                    }
                    BgWorkerCmd::DispatchMessage {
                        root,
                        local_id,
                        self_uid,
                        is_active,
                        enc_key,
                        client,
                        chat_id,
                        message,
                    } => {
                        if loaded.is_empty() {
                            reload_loaded_plugins(&root, &mut loaded, &tokio_handle, &dispatch_state, &deadline);
                        }
                        if loaded.is_empty() {
                            continue;
                        }

                        if let Ok(mut st) = dispatch_state.lock() {
                            st.root = Some(root.clone());
                            st.local_id = local_id;
                            st.enc_key = enc_key;
                            st.client = Some(client);
                        }

                        let evt_json = json!({
                            "chatId": chat_id,
                            "localId": local_id,
                            "selfUid": self_uid,
                            "isActive": is_active,
                            "message": message,
                        })
                        .to_string();

                        for plugin in &loaded {
                            if let Ok(mut g) = deadline.lock() {
                                *g = Some(Instant::now() + Duration::from_millis(MAX_EXECUTION_MS));
                            }
                            let _ = plugin.context.with(|ctx| -> Result<(), String> {
                                let bg_val: rquickjs::Object = ctx
                                    .globals()
                                    .get("bg")
                                    .map_err(|e| e.to_string())?;
                                let dispatch_fn: Function = bg_val
                                    .get("__dispatch")
                                    .map_err(|e| e.to_string())?;
                                let promise: Promise = dispatch_fn
                                    .call(("message", evt_json.as_str()))
                                    .map_err(|e| e.to_string())?;
                                let _ = ctx.drain_jobs();
                                promise.finish::<()>().map_err(|e| e.to_string())
                            });
                            if let Ok(mut g) = deadline.lock() {
                                *g = None;
                            }
                        }
                    }
                }
            }
        })
        .ok();

    tx
}

fn send_worker_cmd(cmd: BgWorkerCmd) {
    if let Ok(handle) = tokio::runtime::Handle::try_current() {
        let _ = ensure_worker_started(handle).send(cmd);
    }
}

pub fn reload_plugins(root: PathBuf) {
    if !has_enabled_background_plugins(&root)
        && worker_tx_lock().lock().ok().and_then(|g| g.clone()).is_none()
    {
        return;
    }
    send_worker_cmd(BgWorkerCmd::Reload { root });
}

pub fn dispatch_incoming_message(
    root: PathBuf,
    local_id: u64,
    self_uid: i64,
    is_active: bool,
    enc_key: Option<[u8; 32]>,
    client: rumax::MaxClient,
    chat_id: i64,
    message: Value,
) {
    if !has_enabled_background_plugins(&root) {
        return;
    }
    send_worker_cmd(BgWorkerCmd::DispatchMessage {
        root,
        local_id,
        self_uid,
        is_active,
        enc_key,
        client,
        chat_id,
        message,
    });
}
