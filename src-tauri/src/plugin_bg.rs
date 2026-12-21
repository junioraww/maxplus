use rquickjs::loader::{ImportAttributes, Loader, Resolver};
use rquickjs::{Context, Ctx, Function, Module, Promise, Runtime};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::{mpsc, Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

const MAX_RUNTIME_MEMORY_BYTES: usize = 16 * 1024 * 1024;
const MAX_STACK_SIZE_BYTES: usize = 1024 * 1024;
const MAX_EXECUTION_MS: u64 = 20_000;
const MAX_NET_RESPONSE_BYTES: usize = 2 * 1024 * 1024;
const MAX_PENDING_BG_MESSAGES: usize = 64;
const RELOAD_CONFIRM_TIMEOUT: Duration = Duration::from_millis(MAX_EXECUTION_MS * 2 + 2_000);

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

struct BgDispatchMsg {
    root: PathBuf,
    local_id: u64,
    self_uid: i64,
    is_active: bool,
    enc_key: Option<[u8; 32]>,
    client: rumax::MaxClient,
    chat_id: i64,
    message: Value,
}

#[derive(Default)]
struct BgWorkerQueue {
    pending_reload: Option<(PathBuf, Vec<mpsc::Sender<Result<(), String>>>)>,
    messages: VecDeque<BgDispatchMsg>,
}

type SharedWorkerQueue = Arc<(Mutex<BgWorkerQueue>, Condvar)>;

struct LoadedPlugin {
    spec: BgPluginSpec,
    runtime: Runtime,
    context: Context,
}

#[derive(Clone, Default)]
struct ActiveDispatchState {
    root: Option<PathBuf>,
    local_id: u64,
    enc_key: Option<[u8; 32]>,
    client: Option<rumax::MaxClient>,
}

static BG_WORKER_QUEUE: OnceLock<Mutex<Option<SharedWorkerQueue>>> = OnceLock::new();
static HAS_BG_PLUGINS: AtomicU8 = AtomicU8::new(0); // 0=unknown, 1=false, 2=true

fn worker_queue_lock() -> &'static Mutex<Option<SharedWorkerQueue>> {
    BG_WORKER_QUEUE.get_or_init(|| Mutex::new(None))
}

#[derive(Clone, Eq, PartialEq)]
enum PreId {
    Num(u64),
    Str(String),
}

impl Ord for PreId {
    fn cmp(&self, other: &Self) -> std::cmp::Ordering {
        match (self, other) {
            (PreId::Num(a), PreId::Num(b)) => a.cmp(b),
            (PreId::Num(_), PreId::Str(_)) => std::cmp::Ordering::Less,
            (PreId::Str(_), PreId::Num(_)) => std::cmp::Ordering::Greater,
            (PreId::Str(a), PreId::Str(b)) => a.cmp(b),
        }
    }
}

impl PartialOrd for PreId {
    fn partial_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(other))
    }
}

#[derive(Clone, Eq, PartialEq)]
struct Semver {
    core: [u64; 3],
    pre: Vec<PreId>,
}

impl Ord for Semver {
    fn cmp(&self, other: &Self) -> std::cmp::Ordering {
        match self.core.cmp(&other.core) {
            std::cmp::Ordering::Equal => {}
            ord => return ord,
        }
        match (self.pre.is_empty(), other.pre.is_empty()) {
            (true, true) => std::cmp::Ordering::Equal,
            (false, true) => std::cmp::Ordering::Less,
            (true, false) => std::cmp::Ordering::Greater,
            (false, false) => self.pre.cmp(&other.pre),
        }
    }
}

impl PartialOrd for Semver {
    fn partial_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(other))
    }
}

fn parse_semver(raw: &str) -> Option<Semver> {
    let trimmed = raw.trim();
    let no_v = trimmed.strip_prefix('v').or_else(|| trimmed.strip_prefix('V')).unwrap_or(trimmed);
    let no_build = no_v.split('+').next()?.trim();
    let (core_str, pre_str) = match no_build.split_once('-') {
        Some((c, p)) => (c, Some(p)),
        None => (no_build, None),
    };
    let mut parts = core_str.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    let patch = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    let pre = match pre_str {
        Some(p) if !p.is_empty() => p
            .split('.')
            .map(|seg| {
                if !seg.is_empty() && seg.bytes().all(|b| b.is_ascii_digit()) {
                    if let Ok(n) = seg.parse::<u64>() {
                        return PreId::Num(n);
                    }
                }
                PreId::Str(seg.to_ascii_lowercase())
            })
            .collect(),
        _ => Vec::new(),
    };
    Some(Semver {
        core: [major, minor, patch],
        pre,
    })
}

pub(crate) fn satisfies_app_version(app_ver: &str, min_ver: Option<&str>, max_ver: Option<&str>) -> bool {
    let Some(cur) = parse_semver(app_ver) else {
        return true;
    };
    if let Some(min_s) = min_ver {
        if let Some(min_v) = parse_semver(min_s) {
            if cur < min_v {
                return false;
            }
        }
    }
    if let Some(max_s) = max_ver {
        if let Some(max_v) = parse_semver(max_s) {
            if cur > max_v {
                return false;
            }
        }
    }
    true
}

fn refresh_has_bg_plugins(root: &Path) -> bool {
    let has = !load_bg_plugin_specs(root).is_empty();
    HAS_BG_PLUGINS.store(if has { 2 } else { 1 }, Ordering::SeqCst);
    has
}

pub fn has_enabled_background_plugins(root: &Path) -> bool {
    match HAS_BG_PLUGINS.load(Ordering::SeqCst) {
        1 => false,
        2 => true,
        _ => {
            let has = !load_bg_plugin_specs(root).is_empty();
            let val = if has { 2 } else { 1 };
            match HAS_BG_PLUGINS.compare_exchange(0, val, Ordering::SeqCst, Ordering::SeqCst) {
                Ok(_) => has,
                Err(existing) => existing == 2,
            }
        }
    }
}

pub fn is_background_plugins_active() -> bool {
    HAS_BG_PLUGINS.load(Ordering::SeqCst) == 2
}

fn load_bg_plugin_specs(root: &Path) -> Vec<BgPluginSpec> {
    let Some(meta) = crate::stores::generic::load_plugin_meta_at(root) else {
        return Vec::new();
    };
    let Some(arr) = meta.get("plugins").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let app_ver = env!("CARGO_PKG_VERSION");
    arr.iter()
        .filter_map(|entry| {
            if !entry.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false) {
                return None;
            }
            let manifest = entry.get("manifest")?;
            let min_v = manifest.get("minAppVersion").and_then(|v| v.as_str());
            let max_v = manifest.get("maxAppVersion").and_then(|v| v.as_str());
            if !satisfies_app_version(app_ver, min_v, max_v) {
                return None;
            }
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

fn resolve_kv_scope(
    cmd: &str,
    snapshot: &ActiveDispatchState,
) -> Result<Option<crate::stores::generic::PluginKvScope>, String> {
    use crate::stores::generic::PluginKvScope;
    if cmd.starts_with("storage_") {
        Ok(Some(PluginKvScope::Global))
    } else if cmd.starts_with("account_storage_") {
        if snapshot.local_id == 0 {
            return Err("No active account dispatch context".to_string());
        }
        Ok(Some(PluginKvScope::Account(snapshot.local_id)))
    } else if cmd == "vault_get" {
        if snapshot.local_id == 0 {
            return Err("No active account dispatch context".to_string());
        }
        let root = snapshot.root.as_deref().ok_or("No storage root")?;
        let key = crate::stores::accounts::check_account_encryption_at(
            root,
            snapshot.local_id,
            snapshot.enc_key,
        )?;
        Ok(Some(PluginKvScope::Vault(snapshot.local_id, key)))
    } else {
        Ok(None)
    }
}

fn remaining_budget(deadline: &Arc<Mutex<Option<Instant>>>) -> Result<Duration, String> {
    let dl_opt = deadline
        .lock()
        .map_err(|_| "Deadline lock poisoned".to_string())?
        .as_ref()
        .copied();
    let Some(dl) = dl_opt else {
        return Ok(Duration::from_millis(MAX_EXECUTION_MS));
    };
    let now = Instant::now();
    if now >= dl {
        return Err("Plugin execution deadline exceeded".to_string());
    }
    Ok(dl.saturating_duration_since(now))
}

async fn net_fetch_limited(
    url: String,
    method: Option<String>,
    headers: Option<HashMap<String, String>>,
    body: Option<Vec<u8>>,
) -> Result<Value, String> {
    let client = crate::proxy_manager::active_http_client();
    let method_str = method.unwrap_or_else(|| "GET".to_string()).to_uppercase();
    let req_method = match method_str.as_str() {
        "GET" => reqwest::Method::GET,
        "POST" => reqwest::Method::POST,
        "PUT" => reqwest::Method::PUT,
        "DELETE" => reqwest::Method::DELETE,
        "PATCH" => reqwest::Method::PATCH,
        "HEAD" => reqwest::Method::HEAD,
        _ => reqwest::Method::GET,
    };
    let mut req = client.request(req_method, &url);
    if let Some(hdrs) = headers {
        for (k, v) in hdrs {
            if let (Ok(name), Ok(val)) = (
                reqwest::header::HeaderName::from_bytes(k.as_bytes()),
                reqwest::header::HeaderValue::from_str(&v)
                    .or_else(|_| reqwest::header::HeaderValue::from_bytes(v.as_bytes())),
            ) {
                req = req.header(name, val);
            }
        }
    }
    if let Some(b) = body {
        req = req.body(b);
    }

    let mut res = req.send().await.map_err(|e| e.to_string())?;
    if let Some(len) = res.content_length() {
        if len > MAX_NET_RESPONSE_BYTES as u64 {
            return Err("Response exceeds 2 MiB limit".to_string());
        }
    }
    let status = res.status().as_u16();
    let ok = res.status().is_success();
    let mut buf = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|e| e.to_string())? {
        if buf.len().saturating_add(chunk.len()) > MAX_NET_RESPONSE_BYTES {
            return Err("Response exceeds 2 MiB limit".to_string());
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(json!({
        "ok": ok,
        "status": status,
        "body": String::from_utf8_lossy(&buf),
    }))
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
    deadline: &Arc<Mutex<Option<Instant>>>,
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

    if let Some(scope) = resolve_kv_scope(cmd, &snapshot)? {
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

            let budget = remaining_budget(deadline)?;
            handle
                .block_on(async move {
                    tokio::time::timeout(
                        budget,
                        net_fetch_limited(url, method, headers, body),
                    )
                    .await
                })
                .map_err(|_| "Bridge net_fetch timed out".to_string())?
        }
        "send_message" => {
            let client = snapshot.client.ok_or("No active client")?;
            let chat_id = args.get("chatId").and_then(|v| v.as_i64()).ok_or("Missing chatId")?;
            let text = args.get("text").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let opts: Option<HashMap<String, Value>> = args
                .get("options")
                .and_then(|v| serde_json::from_value(v.clone()).ok());
            let budget = remaining_budget(deadline)?;
            handle
                .block_on(async move {
                    tokio::time::timeout(
                        budget,
                        client.send_message(chat_id, text, opts),
                    )
                    .await
                })
                .map_err(|_| "Bridge send_message timed out (request may have been accepted)".to_string())?
                .map(|r| r.payload)
                .map_err(|e| e.to_string())
        }
        "call_opcode" => {
            let client = snapshot.client.ok_or("No active client")?;
            let opcode = args.get("opcode").and_then(|v| v.as_u64()).ok_or("Missing opcode")? as u16;
            let payload = args.get("payload").cloned().unwrap_or(json!({}));
            let budget = remaining_budget(deadline)?;
            handle
                .block_on(async move {
                    tokio::time::timeout(
                        budget,
                        client.call(opcode, payload),
                    )
                    .await
                })
                .map_err(|_| "Bridge call_opcode timed out".to_string())?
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
        let deadline_invoke = deadline.clone();
        let invoke_fn = Function::new(ctx.clone(), move |cmd: String, args_json: String| -> String {
            let args: Value = serde_json::from_str(&args_json).unwrap_or(Value::Null);
            match dispatch_plugin_command(&spec_invoke, &dispatch_state, &deadline_invoke, &tokio_handle, &cmd, args) {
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
        spec,
        runtime,
        context,
    })
}

fn reload_loaded_plugins(
    root: &Path,
    loaded: &mut Vec<LoadedPlugin>,
    tokio_handle: &tokio::runtime::Handle,
    dispatch_state: &Arc<Mutex<ActiveDispatchState>>,
    deadline: &Arc<Mutex<Option<Instant>>>,
) -> Result<(), String> {
    loaded.clear();
    let specs = load_bg_plugin_specs(root);
    HAS_BG_PLUGINS.store(if specs.is_empty() { 1 } else { 2 }, Ordering::SeqCst);
    let mut errors = Vec::new();
    for spec in specs {
        let plugin_id = spec.id.clone();
        match build_loaded_plugin(
            spec,
            tokio_handle.clone(),
            dispatch_state.clone(),
            deadline.clone(),
        ) {
            Ok(p) => loaded.push(p),
            Err(err) => errors.push(format!("{plugin_id}: {err}")),
        }
    }
    if errors.is_empty() {
        Ok(())
    } else {
        Err(format!("Failed to load background plugin(s): {}", errors.join("; ")))
    }
}

fn ensure_worker_started(tokio_handle: tokio::runtime::Handle) -> SharedWorkerQueue {
    let mut guard = worker_queue_lock().lock().unwrap_or_else(|e| e.into_inner());
    if let Some(q) = guard.as_ref() {
        return q.clone();
    }

    let queue: SharedWorkerQueue = Arc::new((Mutex::new(BgWorkerQueue::default()), Condvar::new()));
    *guard = Some(queue.clone());
    let worker_queue = queue.clone();

    std::thread::Builder::new()
        .name("maxplus-plugin-bg".to_string())
        .spawn(move || {
            let mut loaded: Vec<LoadedPlugin> = Vec::new();
            let dispatch_state = Arc::new(Mutex::new(ActiveDispatchState::default()));
            let deadline = Arc::new(Mutex::new(None::<Instant>));

            loop {
                enum NextWork {
                    Reload(PathBuf, Vec<mpsc::Sender<Result<(), String>>>),
                    Dispatch(BgDispatchMsg),
                }

                let work = {
                    let (lock, cv) = &*worker_queue;
                    let mut q = lock.lock().unwrap_or_else(|e| e.into_inner());
                    loop {
                        if let Some((root, acks)) = q.pending_reload.take() {
                            break NextWork::Reload(root, acks);
                        }
                        if let Some(msg) = q.messages.pop_front() {
                            break NextWork::Dispatch(msg);
                        }
                        q = cv.wait(q).unwrap_or_else(|e| e.into_inner());
                    }
                };

                match work {
                    NextWork::Reload(root, acks) => {
                        if let Ok(mut st) = dispatch_state.lock() {
                            *st = ActiveDispatchState {
                                root: Some(root.clone()),
                                local_id: 0,
                                enc_key: None,
                                client: None,
                            };
                        }
                        let reload_res = reload_loaded_plugins(&root, &mut loaded, &tokio_handle, &dispatch_state, &deadline);
                        for tx in acks {
                            let _ = tx.send(reload_res.clone());
                        }
                    }
                    NextWork::Dispatch(msg) => {
                        if loaded.is_empty() {
                            if let Ok(mut st) = dispatch_state.lock() {
                                *st = ActiveDispatchState {
                                    root: Some(msg.root.clone()),
                                    local_id: 0,
                                    enc_key: None,
                                    client: None,
                                };
                            }
                            let _ = reload_loaded_plugins(
                                &msg.root,
                                &mut loaded,
                                &tokio_handle,
                                &dispatch_state,
                                &deadline,
                            );
                        }
                        if loaded.is_empty() {
                            continue;
                        }

                        let evt_json = json!({
                            "chatId": msg.chat_id,
                            "localId": msg.local_id,
                            "selfUid": msg.self_uid,
                            "isActive": msg.is_active,
                            "message": msg.message,
                        })
                        .to_string();

                        for plugin in &mut loaded {
                            if let Ok(mut st) = dispatch_state.lock() {
                                st.root = Some(msg.root.clone());
                                st.local_id = msg.local_id;
                                st.enc_key = msg.enc_key;
                                st.client = Some(msg.client.clone());
                            }
                            if let Ok(mut g) = deadline.lock() {
                                *g = Some(Instant::now() + Duration::from_millis(MAX_EXECUTION_MS));
                            }
                            let dispatch_res = plugin.context.with(|ctx| -> Result<(), String> {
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
                            if let Ok(mut st) = dispatch_state.lock() {
                                st.local_id = 0;
                                st.enc_key = None;
                                st.client = None;
                            }
                            if dispatch_res.is_err() || plugin.runtime.is_job_pending() {
                                if let Ok(rebuilt) = build_loaded_plugin(
                                    plugin.spec.clone(),
                                    tokio_handle.clone(),
                                    dispatch_state.clone(),
                                    deadline.clone(),
                                ) {
                                    *plugin = rebuilt;
                                }
                            }
                        }
                        if let Ok(mut st) = dispatch_state.lock() {
                            *st = ActiveDispatchState::default();
                        }
                    }
                }
            }
        })
        .ok();

    queue
}

pub fn reload_plugins(root: PathBuf, handle: tokio::runtime::Handle) -> Result<(), String> {
    let has_plugins = refresh_has_bg_plugins(&root);
    let has_worker = worker_queue_lock().lock().ok().and_then(|g| g.clone()).is_some();
    if !has_plugins && !has_worker {
        return Ok(());
    }
    let queue = ensure_worker_started(handle);
    let (ack_tx, ack_rx) = mpsc::channel::<Result<(), String>>();
    {
        let (lock, cv) = &*queue;
        let mut q = lock.lock().map_err(|_| "Background plugin queue poisoned".to_string())?;
        let acks = match q.pending_reload.take() {
            Some((_, mut prev_acks)) => {
                prev_acks.push(ack_tx);
                prev_acks
            }
            None => vec![ack_tx],
        };
        q.pending_reload = Some((root, acks));
        cv.notify_one();
    }
    ack_rx
        .recv_timeout(RELOAD_CONFIRM_TIMEOUT)
        .map_err(|e| format!("Timed out waiting for background plugin reload: {e}"))?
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
    let Ok(handle) = tokio::runtime::Handle::try_current() else {
        return;
    };
    let queue = ensure_worker_started(handle);
    let (lock, cv) = &*queue;
    if let Ok(mut q) = lock.lock() {
        if q.messages.len() >= MAX_PENDING_BG_MESSAGES {
            q.messages.pop_front();
        }
        q.messages.push_back(BgDispatchMsg {
            root,
            local_id,
            self_uid,
            is_active,
            enc_key,
            client,
            chat_id,
            message,
        });
        cv.notify_one();
    };
}
