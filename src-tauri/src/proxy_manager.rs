use crate::state::AppState;
use crate::stores::{
    accounts::check_account_encryption,
    generic::{
        load_account_settings_root, load_global_settings_root, update_account_settings_root,
        update_global_settings_root,
    },
    Storage,
};
use crate::vpn_bypass;
use rumax::{ProxyConfig, ProxyProtocol};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::RwLock;
use std::time::Instant;
use tauri::{AppHandle, Manager, State};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AccountProxyMode {
    #[default]
    Inherit,
    Direct,
    Custom,
}

fn default_true() -> bool {
    true
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct AppNetworkSettings {
    #[serde(flatten)]
    pub proxy: ProxyConfig,
    #[serde(default)]
    pub vpn_bypass_enabled: bool,
    #[serde(default = "default_true")]
    pub proxy_webapps: bool,
    #[serde(default = "default_true")]
    pub proxy_calls: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct AccountProxySettings {
    #[serde(default)]
    pub mode: AccountProxyMode,
    #[serde(flatten)]
    pub proxy: ProxyConfig,
}

pub fn default_bypass_hosts() -> Vec<String> {
    vec![
        "maxplus.dev".to_string(),
        "*.maxplus.dev".to_string(),
        "localhost".to_string(),
        "127.0.0.1".to_string(),
    ]
}

pub fn ensure_essential_bypass(hosts: &mut Vec<String>) {
    if hosts.is_empty() {
        *hosts = default_bypass_hosts();
        return;
    }
    if !hosts.iter().any(|h| h.eq_ignore_ascii_case("localhost")) {
        hosts.push("localhost".to_string());
    }
    if !hosts.iter().any(|h| h.eq_ignore_ascii_case("127.0.0.1")) {
        hosts.push("127.0.0.1".to_string());
    }
}

impl Default for AppNetworkSettings {
    fn default() -> Self {
        let mut proxy = ProxyConfig::default();
        proxy.bypass_hosts = default_bypass_hosts();
        Self {
            proxy,
            vpn_bypass_enabled: false,
            proxy_webapps: true,
            proxy_calls: true,
        }
    }
}

impl Default for AccountProxySettings {
    fn default() -> Self {
        let mut proxy = ProxyConfig::default();
        proxy.bypass_hosts = default_bypass_hosts();
        Self {
            mode: AccountProxyMode::Inherit,
            proxy,
        }
    }
}

#[derive(Serialize)]
pub struct ProxySummary {
    pub active: bool,
    pub protocol: ProxyProtocol,
    pub host: String,
    pub port: u16,
    pub bypass_hosts: Vec<String>,
}

impl ProxySummary {
    fn from_config(cfg: &ProxyConfig) -> Self {
        Self {
            active: cfg.is_enabled(),
            protocol: cfg.protocol,
            host: cfg.host.clone(),
            port: cfg.port,
            bypass_hosts: cfg.bypass_hosts.clone(),
        }
    }
}

#[derive(Serialize)]
pub struct ProxyConfigResponse {
    pub scope: String,
    pub account_id: Option<u64>,
    pub mode: AccountProxyMode,
    #[serde(flatten)]
    pub proxy: ProxyConfig,
    pub vpn_bypass_enabled: bool,
    pub proxy_webapps: bool,
    pub proxy_calls: bool,
    pub global_proxy: ProxySummary,
    pub effective: ProxySummary,
}

#[derive(Debug, Deserialize)]
pub struct ProxyUpdatePayload {
    #[serde(default)]
    pub scope: Option<String>,
    #[serde(default)]
    pub account_id: Option<u64>,
    #[serde(default)]
    pub mode: Option<AccountProxyMode>,
    #[serde(flatten)]
    pub proxy: ProxyConfig,
    #[serde(default)]
    pub vpn_bypass_enabled: Option<bool>,
    #[serde(default)]
    pub proxy_webapps: Option<bool>,
    #[serde(default)]
    pub proxy_calls: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct ProxyTestPayload {
    #[serde(default)]
    pub mode: Option<AccountProxyMode>,
    #[serde(flatten)]
    pub proxy: ProxyConfig,
}

#[derive(Serialize)]
pub struct ProxyTestResult {
    pub success: bool,
    pub latency_ms: Option<u64>,
    pub error: Option<String>,
}

#[derive(Serialize)]
pub struct VpnStatusResult {
    pub is_vpn: bool,
    pub server_detected: bool,
    pub local_detected: bool,
    pub vpn_bypass_supported: bool,
    pub vpn_bypass_active: bool,
}

static CURRENT_SETTINGS: RwLock<Option<AppNetworkSettings>> = RwLock::new(None);
static ACTIVE_HTTP_PROXY: RwLock<(u64, Option<ProxyConfig>)> = RwLock::new((1, None));
static ACTIVE_HTTP_USER_AGENT: RwLock<Option<String>> = RwLock::new(None);
static CACHED_ASYNC_HTTP_CLIENT: RwLock<(u64, Option<reqwest::Client>)> = RwLock::new((0, None));
static PROXY_WEBAPPS_ENABLED: AtomicBool = AtomicBool::new(true);
static PROXY_CALLS_ENABLED: AtomicBool = AtomicBool::new(true);

pub fn is_webapp_proxy_enabled() -> bool {
    PROXY_WEBAPPS_ENABLED.load(Ordering::SeqCst)
}

pub fn is_calls_proxy_enabled() -> bool {
    PROXY_CALLS_ENABLED.load(Ordering::SeqCst)
}

pub fn active_account_id_at(root: &Path) -> Option<u64> {
    Storage::new(None)
        .load(root.join("accounts"))
        .and_then(|s| s.get("current").and_then(|v| v.as_u64()))
        .filter(|&id| id > 0)
}

pub fn load_global_network_settings_at(root: &Path) -> AppNetworkSettings {
    let global = load_global_settings_root(root);
    if let Some(proxy_val) = global.get("proxy") {
        let mut proxy = serde_json::from_value::<ProxyConfig>(proxy_val.clone()).unwrap_or_default();
        ensure_essential_bypass(&mut proxy.bypass_hosts);
        let vpn_bypass_enabled = global
            .get("vpn_bypass_enabled")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let proxy_webapps = global
            .get("proxy_webapps")
            .and_then(|v| v.as_bool())
            .unwrap_or(true);
        let proxy_calls = global
            .get("proxy_calls")
            .and_then(|v| v.as_bool())
            .unwrap_or(true);
        return AppNetworkSettings {
            proxy,
            vpn_bypass_enabled,
            proxy_webapps,
            proxy_calls,
        };
    }

    let legacy_path = root.join("data").join("common").join("proxy_settings");
    if let Some(val) = Storage::new(None).load(&legacy_path) {
        if let Ok(mut settings) = serde_json::from_value::<AppNetworkSettings>(val) {
            ensure_essential_bypass(&mut settings.proxy.bypass_hosts);
            return settings;
        }
    }

    AppNetworkSettings::default()
}

pub fn save_global_network_settings_at(
    root: &Path,
    settings: &AppNetworkSettings,
) -> Result<(), String> {
    let proxy_val = serde_json::to_value(&settings.proxy).map_err(|e| e.to_string())?;
    let vpn_enabled = settings.vpn_bypass_enabled;
    let proxy_webapps = settings.proxy_webapps;
    let proxy_calls = settings.proxy_calls;
    update_global_settings_root(root, |obj| {
        obj.insert("proxy".to_string(), proxy_val);
        obj.insert("vpn_bypass_enabled".to_string(), serde_json::json!(vpn_enabled));
        obj.insert("proxy_webapps".to_string(), serde_json::json!(proxy_webapps));
        obj.insert("proxy_calls".to_string(), serde_json::json!(proxy_calls));
    })
}

pub fn load_account_proxy_settings_at(root: &Path, local_id: u64) -> AccountProxySettings {
    if local_id == 0 {
        return AccountProxySettings::default();
    }
    let acc_root = load_account_settings_root(root, local_id);
    if let Some(proxy_val) = acc_root.get("proxy") {
        if let Ok(mut parsed) = serde_json::from_value::<AccountProxySettings>(proxy_val.clone()) {
            ensure_essential_bypass(&mut parsed.proxy.bypass_hosts);
            return parsed;
        }
    }
    AccountProxySettings::default()
}

pub fn save_account_proxy_settings_at(
    root: &Path,
    local_id: u64,
    key: Option<[u8; 32]>,
    settings: &AccountProxySettings,
) -> Result<(), String> {
    let proxy_val = serde_json::to_value(settings).map_err(|e| e.to_string())?;
    update_account_settings_root(root, local_id, key, |obj| {
        obj.insert("proxy".to_string(), proxy_val);
    })
}

/// Returns the per-client proxy override to install on `rumax::MaxClient::set_proxy`:
/// - `Inherit` -> `None` (client inherits global `rumax::get_global_proxy_config()`)
/// - `Direct` -> `Some(Direct)` (explicitly bypasses global proxy)
/// - `Custom` -> `Some(custom_proxy)` (or `Some(Direct)` if custom host/port is empty)
pub fn resolve_account_client_proxy_at(root: &Path, local_id: u64) -> Option<ProxyConfig> {
    let acc = load_account_proxy_settings_at(root, local_id);
    match acc.mode {
        AccountProxyMode::Inherit => None,
        AccountProxyMode::Direct => Some(ProxyConfig::default()),
        AccountProxyMode::Custom => {
            if acc.proxy.is_enabled() {
                Some(acc.proxy)
            } else {
                Some(ProxyConfig::default())
            }
        }
    }
}

/// Resolves the concrete `ProxyConfig` (if enabled) for standalone HTTP clients.
pub fn resolve_effective_proxy_at(root: &Path, account_id: Option<u64>) -> Option<ProxyConfig> {
    let global = load_global_network_settings_at(root);
    if let Some(lid) = account_id.filter(|&id| id > 0) {
        let acc = load_account_proxy_settings_at(root, lid);
        return match acc.mode {
            AccountProxyMode::Inherit => global.proxy.is_enabled().then_some(global.proxy),
            AccountProxyMode::Direct => None,
            AccountProxyMode::Custom => acc.proxy.is_enabled().then_some(acc.proxy),
        };
    }
    global.proxy.is_enabled().then_some(global.proxy)
}

pub fn refresh_active_http_proxy_at(root: &Path, account_override: Option<u64>) {
    let active_id = account_override.or_else(|| active_account_id_at(root));
    let effective = resolve_effective_proxy_at(root, active_id);
    {
        let mut lock = ACTIVE_HTTP_PROXY.write().unwrap_or_else(|e| e.into_inner());
        let next_ver = lock.0.wrapping_add(1).max(1);
        *lock = (next_ver, effective);
    }
    if let Ok(mut client_lock) = CACHED_ASYNC_HTTP_CLIENT.write() {
        *client_lock = (0, None);
    }
}

pub fn refresh_active_http_proxy_for_app(app: &AppHandle, account_override: Option<u64>) {
    if let Ok(dir) = app.path().app_data_dir() {
        refresh_active_http_proxy_at(&dir, account_override);
    }
}

pub fn active_http_proxy_state() -> (u64, Option<ProxyConfig>) {
    ACTIVE_HTTP_PROXY
        .read()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
}

pub fn active_calls_proxy_state() -> (u64, Option<ProxyConfig>) {
    let (ver, cfg) = active_http_proxy_state();
    if is_calls_proxy_enabled() {
        (ver, cfg)
    } else {
        (ver, None)
    }
}

pub fn set_active_http_user_agent(ua: Option<String>) {
    let normalized = ua.filter(|s| !s.trim().is_empty());
    let changed = {
        let mut lock = ACTIVE_HTTP_USER_AGENT
            .write()
            .unwrap_or_else(|e| e.into_inner());
        if *lock != normalized {
            *lock = normalized;
            true
        } else {
            false
        }
    };
    if changed {
        if let Ok(mut cache) = CACHED_ASYNC_HTTP_CLIENT.write() {
            *cache = (0, None);
        }
    }
}

pub fn active_http_user_agent() -> String {
    ACTIVE_HTTP_USER_AGENT
        .read()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
        .unwrap_or_else(|| rumax::constants::Constants::MOBILE_HTTP_USER_AGENT.to_string())
}

pub fn build_async_http_client_with_ua(proxy_cfg: Option<&ProxyConfig>, ua: &str) -> reqwest::Client {
    let builder = rumax::http_client_builder_for(proxy_cfg).user_agent(ua);
    rumax::build_safe_http_client(builder)
}

pub fn build_async_http_client(proxy_cfg: Option<&ProxyConfig>) -> reqwest::Client {
    build_async_http_client_with_ua(proxy_cfg, &active_http_user_agent())
}

pub fn active_http_client() -> reqwest::Client {
    let (ver, effective) = active_http_proxy_state();
    let built_ua = active_http_user_agent();
    if let Ok(lock) = CACHED_ASYNC_HTTP_CLIENT.read() {
        if lock.0 == ver {
            if let Some(ref client) = lock.1 {
                return client.clone();
            }
        }
    }
    let built = build_async_http_client_with_ua(effective.as_ref(), &built_ua);
    if let Ok(mut lock) = CACHED_ASYNC_HTTP_CLIENT.write() {
        let same_ver = ACTIVE_HTTP_PROXY.read().map(|g| g.0).unwrap_or(ver) == ver;
        let same_ua = active_http_user_agent() == built_ua;
        if same_ver && same_ua {
            *lock = (ver, Some(built.clone()));
        }
    }
    built
}

pub fn http_client_for_account_at(root: Option<&Path>, account_id: Option<u64>) -> reqwest::Client {
    if let (Some(r), Some(lid)) = (root, account_id.filter(|&id| id > 0)) {
        if active_account_id_at(r) == Some(lid) {
            return active_http_client();
        }
        let effective = resolve_effective_proxy_at(r, Some(lid));
        return build_async_http_client(effective.as_ref());
    }
    active_http_client()
}

pub fn apply_blocking_proxy(
    builder: reqwest::blocking::ClientBuilder,
    proxy_cfg: Option<&ProxyConfig>,
) -> reqwest::blocking::ClientBuilder {
    let Some(cfg) = proxy_cfg else {
        return builder.no_proxy();
    };
    if cfg.protocol == ProxyProtocol::Direct || cfg.bypasses_all() {
        return builder.no_proxy();
    }
    if let Some(url_str) = cfg.to_connection_uri() {
        if let Ok(mut proxy) = reqwest::Proxy::all(&url_str) {
            if let Some(np) = cfg.no_proxy() {
                proxy = proxy.no_proxy(Some(np));
            }
            return builder.proxy(proxy);
        }
    }
    // Fail closed if proxy config is malformed so traffic does not leak directly.
    if let Ok(mut blackhole) = reqwest::Proxy::all("http://127.0.0.1:0") {
        if let Some(np) = cfg.no_proxy() {
            blackhole = blackhole.no_proxy(Some(np));
        }
        return builder.proxy(blackhole);
    }
    builder.no_proxy()
}

pub fn build_blocking_client_fail_closed(
    builder: reqwest::blocking::ClientBuilder,
    proxy_cfg: Option<&ProxyConfig>,
) -> reqwest::blocking::Client {
    match apply_blocking_proxy(builder, proxy_cfg).build() {
        Ok(client) => client,
        Err(err) => {
            let needs_proxy = proxy_cfg
                .is_some_and(|cfg| cfg.protocol != ProxyProtocol::Direct && !cfg.bypasses_all());
            if needs_proxy {
                eprintln!(
                    "[proxy] Failed to build blocking HTTP client ({}); failing closed to blackhole proxy",
                    err
                );
                let mut blackhole = reqwest::Proxy::all("http://127.0.0.1:0")
                    .expect("static blackhole URL is always valid");
                if let Some(np) = proxy_cfg.and_then(|cfg| cfg.no_proxy()) {
                    blackhole = blackhole.no_proxy(Some(np));
                }
                reqwest::blocking::Client::builder()
                    .proxy(blackhole)
                    .build()
                    .expect("blackhole blocking HTTP client must build")
            } else {
                reqwest::blocking::Client::new()
            }
        }
    }
}

pub fn build_blocking_http_client(
    proxy_cfg: Option<&ProxyConfig>,
    mut builder: reqwest::blocking::ClientBuilder,
) -> reqwest::blocking::Client {
    rumax::ensure_tls_provider();
    if let Ok(cert) = reqwest::Certificate::from_pem(rumax::MINTSIFRY_ROOT_CA) {
        builder = builder.add_root_certificate(cert);
    }
    build_blocking_client_fail_closed(builder, proxy_cfg)
}

pub struct BlockingHttpCache {
    inner: std::sync::Mutex<(u64, std::sync::Arc<reqwest::blocking::Client>)>,
    build: fn(Option<&ProxyConfig>) -> reqwest::blocking::Client,
}

impl BlockingHttpCache {
    pub fn new(build: fn(Option<&ProxyConfig>) -> reqwest::blocking::Client) -> Self {
        let (ver, proxy_cfg) = active_http_proxy_state();
        let client = std::sync::Arc::new(build(proxy_cfg.as_ref()));
        Self {
            inner: std::sync::Mutex::new((ver, client)),
            build,
        }
    }

    pub fn client(&self) -> std::sync::Arc<reqwest::blocking::Client> {
        let (cur_ver, cur_proxy) = active_http_proxy_state();
        let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if guard.0 == cur_ver {
            return std::sync::Arc::clone(&guard.1);
        }
        drop(guard);
        let fresh = std::sync::Arc::new((self.build)(cur_proxy.as_ref()));
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if guard.0 != cur_ver {
            *guard = (cur_ver, std::sync::Arc::clone(&fresh));
        }
        std::sync::Arc::clone(&guard.1)
    }
}

pub fn apply_network_settings(settings: &AppNetworkSettings) {
    PROXY_WEBAPPS_ENABLED.store(settings.proxy_webapps, Ordering::SeqCst);
    PROXY_CALLS_ENABLED.store(settings.proxy_calls, Ordering::SeqCst);
    if settings.proxy.is_enabled() {
        rumax::set_global_proxy_config(Some(settings.proxy.clone()));
    } else {
        rumax::set_global_proxy_config(None);
    }
    rumax::reset_shared_http_client();

    if settings.vpn_bypass_enabled {
        let _ = vpn_bypass::apply_physical_network_route();
    } else {
        let _ = vpn_bypass::reset_physical_network_route();
    }
}

pub fn load_initial_settings_at(app_dir: &Path) {
    let settings = load_global_network_settings_at(app_dir);
    apply_network_settings(&settings);
    if let Ok(mut lock) = CURRENT_SETTINGS.write() {
        *lock = Some(settings);
    }
    refresh_active_http_proxy_at(app_dir, None);
}

pub fn load_initial_settings(app: &AppHandle) {
    if let Ok(dir) = app.path().app_data_dir() {
        load_initial_settings_at(&dir);
    }
}

async fn notify_proxy_reconnect(root: &Path, account_id: Option<u64>, force_all: bool) {
    #[cfg(target_os = "android")]
    if crate::bg_ipc::is_ipc_client_active() {
        let _ = crate::bg_ipc::ipc_call(
            "reload_proxy_config",
            serde_json::json!({
                "accountId": account_id,
                "forceAll": force_all,
            }),
        )
        .await;
        return;
    }

    crate::session::manager()
        .reload_proxy_and_reconnect(&root.to_path_buf(), account_id, force_all)
        .await;
}

#[tauri::command]
pub async fn fetch_proxy_config(
    app: AppHandle,
    scope: Option<String>,
    account_id: Option<u64>,
) -> Result<ProxyConfigResponse, String> {
    let root = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let global = load_global_network_settings_at(&root);
    if let Ok(mut lock) = CURRENT_SETTINGS.write() {
        *lock = Some(global.clone());
    }

    let current_acc = active_account_id_at(&root);
    let target_acc = account_id.filter(|&id| id > 0).or(current_acc);
    let requested_global = scope.as_deref() == Some("global") || target_acc.is_none();

    let global_summary = ProxySummary::from_config(&global.proxy);

    if requested_global {
        let mode = if global.proxy.is_enabled() {
            AccountProxyMode::Custom
        } else {
            AccountProxyMode::Direct
        };
        return Ok(ProxyConfigResponse {
            scope: "global".to_string(),
            account_id: target_acc,
            mode,
            proxy: global.proxy.clone(),
            vpn_bypass_enabled: global.vpn_bypass_enabled,
            proxy_webapps: global.proxy_webapps,
            proxy_calls: global.proxy_calls,
            effective: ProxySummary::from_config(&global.proxy),
            global_proxy: global_summary,
        });
    }

    let lid = target_acc.unwrap();
    let acc_settings = load_account_proxy_settings_at(&root, lid);
    let effective_cfg = resolve_effective_proxy_at(&root, Some(lid)).unwrap_or_default();

    Ok(ProxyConfigResponse {
        scope: "account".to_string(),
        account_id: Some(lid),
        mode: acc_settings.mode,
        proxy: acc_settings.proxy,
        vpn_bypass_enabled: global.vpn_bypass_enabled,
        proxy_webapps: global.proxy_webapps,
        proxy_calls: global.proxy_calls,
        global_proxy: global_summary,
        effective: ProxySummary::from_config(&effective_cfg),
    })
}

#[tauri::command]
pub async fn update_proxy_config(
    app: AppHandle,
    _state: State<'_, AppState>,
    settings: ProxyUpdatePayload,
) -> Result<(), String> {
    let root = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let mut proxy = settings.proxy.clone();
    ensure_essential_bypass(&mut proxy.bypass_hosts);

    let current_acc = active_account_id_at(&root);
    let target_acc = settings.account_id.filter(|&id| id > 0).or(current_acc);
    let is_global_scope = settings.scope.as_deref() == Some("global") || target_acc.is_none();

    let mut global = load_global_network_settings_at(&root);
    let prev_vpn = global.vpn_bypass_enabled;
    let vpn_changed = settings
        .vpn_bypass_enabled
        .map(|v| v != prev_vpn)
        .unwrap_or(false);
    let webapps_changed = settings
        .proxy_webapps
        .map(|v| v != global.proxy_webapps)
        .unwrap_or(false);
    let calls_changed = settings
        .proxy_calls
        .map(|v| v != global.proxy_calls)
        .unwrap_or(false);
    let global_flags_changed = vpn_changed || webapps_changed || calls_changed;

    if let Some(vpn) = settings.vpn_bypass_enabled {
        global.vpn_bypass_enabled = vpn;
    }
    if let Some(pw) = settings.proxy_webapps {
        global.proxy_webapps = pw;
    }
    if let Some(pc) = settings.proxy_calls {
        global.proxy_calls = pc;
    }

    if is_global_scope {
        global.proxy = match settings.mode {
            Some(AccountProxyMode::Direct) => {
                let mut p = proxy;
                p.protocol = ProxyProtocol::Direct;
                p
            }
            _ => proxy,
        };
        let root_save = root.clone();
        let global_save = global.clone();
        tokio::task::spawn_blocking(move || save_global_network_settings_at(&root_save, &global_save))
            .await
            .map_err(|e| e.to_string())??;

        apply_network_settings(&global);
        if let Ok(mut lock) = CURRENT_SETTINGS.write() {
            *lock = Some(global);
        }
        refresh_active_http_proxy_at(&root, None);
        notify_proxy_reconnect(&root, None, vpn_changed).await;
        return Ok(());
    }

    let lid = target_acc.unwrap();
    let key = check_account_encryption(&app, lid)?;
    let mode = settings.mode.unwrap_or_else(|| {
        if proxy.protocol == ProxyProtocol::Direct {
            AccountProxyMode::Direct
        } else {
            AccountProxyMode::Custom
        }
    });
    if mode == AccountProxyMode::Direct {
        proxy.protocol = ProxyProtocol::Direct;
    }

    let acc_settings = AccountProxySettings { mode, proxy };
    let root_save = root.clone();
    tokio::task::spawn_blocking(move || save_account_proxy_settings_at(&root_save, lid, key, &acc_settings))
        .await
        .map_err(|e| e.to_string())??;

    if global_flags_changed {
        let root_global = root.clone();
        let global_save = global.clone();
        tokio::task::spawn_blocking(move || save_global_network_settings_at(&root_global, &global_save))
            .await
            .map_err(|e| e.to_string())??;
        apply_network_settings(&global);
        if let Ok(mut lock) = CURRENT_SETTINGS.write() {
            *lock = Some(global);
        }
    }

    refresh_active_http_proxy_at(&root, None);
    notify_proxy_reconnect(&root, if vpn_changed { None } else { Some(lid) }, vpn_changed).await;
    Ok(())
}

#[tauri::command]
pub async fn ping_proxy_endpoint(
    app: AppHandle,
    settings: ProxyTestPayload,
) -> Result<ProxyTestResult, String> {
    let effective = match settings.mode {
        Some(AccountProxyMode::Inherit) => {
            let root = app.path().app_data_dir().map_err(|e| e.to_string())?;
            load_global_network_settings_at(&root).proxy
        }
        Some(AccountProxyMode::Direct) => ProxyConfig::default(),
        _ => settings.proxy,
    };

    if !effective.is_enabled() {
        return Ok(ProxyTestResult {
            success: false,
            latency_ms: None,
            error: Some("Proxy is not configured".into()),
        });
    }

    let start = Instant::now();
    match rumax::transport::proxy::open_proxied_stream(Some(&effective), "max.ru", 443).await {
        Ok(_) => Ok(ProxyTestResult {
            success: true,
            latency_ms: Some(start.elapsed().as_millis() as u64),
            error: None,
        }),
        Err(e) => Ok(ProxyTestResult {
            success: false,
            latency_ms: None,
            error: Some(e.to_string()),
        }),
    }
}

#[tauri::command]
pub async fn query_vpn_condition(state: State<'_, AppState>) -> Result<VpnStatusResult, String> {
    let server_detected = state.client().is_vpn().await;
    let local_detected = vpn_bypass::is_vpn_detected();
    let vpn_bypass_supported = cfg!(target_os = "android");

    let vpn_bypass_active = CURRENT_SETTINGS
        .read()
        .ok()
        .and_then(|lock| lock.as_ref().map(|s| s.vpn_bypass_enabled))
        .unwrap_or(false);

    Ok(VpnStatusResult {
        is_vpn: server_detected || local_detected,
        server_detected,
        local_detected,
        vpn_bypass_supported,
        vpn_bypass_active,
    })
}

#[tauri::command]
pub async fn switch_vpn_bypass(app: AppHandle, enabled: bool) -> Result<bool, String> {
    let success = if enabled {
        vpn_bypass::apply_physical_network_route()
    } else {
        vpn_bypass::reset_physical_network_route()
    };

    let root = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let mut current = load_global_network_settings_at(&root);
    current.vpn_bypass_enabled = enabled;

    let root_save = root.clone();
    let current_save = current.clone();
    tokio::task::spawn_blocking(move || save_global_network_settings_at(&root_save, &current_save))
        .await
        .map_err(|e| e.to_string())??;

    if let Ok(mut lock) = CURRENT_SETTINGS.write() {
        *lock = Some(current);
    }
    refresh_active_http_proxy_at(&root, None);
    notify_proxy_reconnect(&root, None, true).await;

    Ok(success)
}
