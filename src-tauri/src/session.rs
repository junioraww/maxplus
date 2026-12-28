use crate::stores::{
    enrich_chats_with_configs, extract_ddu_from_value, get_contacts_at, get_crypto_key,
    has_message_at, load_chat_configs_at, load_chats_at, load_sync_state_at,
    load_user_settings_at, mark_message_deleted_at, resolve_account_creds_at, resolve_app_root,
    save_chats_at, save_contact_at, save_sync_state_at, save_user_settings_at,
    update_chat_info_at, update_messages_at, upsert_chat_configs_at, Paths, Storage,
};
#[cfg(not(target_os = "android"))]
use crate::stores::resolve_chat_muted;
use rumax::{Error, MaxClient, SyncState};
use serde_json::{json, Map, Value};
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex, OnceLock, RwLock,
    },
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::{oneshot, Mutex as TokioMutex, Notify, RwLock as TokioRwLock};

#[derive(Clone, Debug)]
pub struct HookResolution {
    pub action: String,
    pub payload: Option<Value>,
}

#[derive(Default)]
struct SessionRuntime {
    server_user_id: Option<u64>,
    presence_map: Map<String, Value>,
    folders: Value,
    server_config: Value,
    last_sync_snapshot: Option<Value>,
    chat_marker: i64,
    server_time_delta: i64,
    reconnected_while_ui_detached: bool,
    token_invalid: bool,
}

impl SessionRuntime {
    fn new() -> Self {
        Self {
            folders: Value::Array(Vec::new()),
            server_config: json!({}),
            ..Default::default()
        }
    }
}

pub struct SessionManager {
    clients: RwLock<HashMap<u64, MaxClient>>,
    pre_auth_client: RwLock<Option<MaxClient>>,
    runtimes: TokioRwLock<HashMap<u64, SessionRuntime>>,
    active_local_id: TokioRwLock<Option<u64>>,
    account_locks: Mutex<HashMap<u64, Arc<TokioMutex<()>>>>,
    reconnect_loops: Mutex<HashSet<u64>>,
    suppress_auto_reconnect: AtomicBool,
    ui_attached: AtomicBool,
    app_handle: RwLock<Option<AppHandle>>,
    app_dir_override: RwLock<Option<String>>,
    hooked_opcodes: RwLock<HashSet<u16>>,
    next_hook_id: AtomicU64,
    pending_hooks: Mutex<HashMap<u64, oneshot::Sender<HookResolution>>>,
    reconnect_notify: Notify,
}

static SESSION_MANAGER: OnceLock<SessionManager> = OnceLock::new();

impl SessionManager {
    fn new_instance() -> Self {
        Self {
            clients: RwLock::new(HashMap::new()),
            pre_auth_client: RwLock::new(None),
            runtimes: TokioRwLock::new(HashMap::new()),
            active_local_id: TokioRwLock::new(None),
            account_locks: Mutex::new(HashMap::new()),
            reconnect_loops: Mutex::new(HashSet::new()),
            suppress_auto_reconnect: AtomicBool::new(false),
            ui_attached: AtomicBool::new(false),
            app_handle: RwLock::new(None),
            app_dir_override: RwLock::new(None),
            hooked_opcodes: RwLock::new(HashSet::new()),
            next_hook_id: AtomicU64::new(1),
            pending_hooks: Mutex::new(HashMap::new()),
            reconnect_notify: Notify::new(),
        }
    }
}

pub fn manager() -> &'static SessionManager {
    SESSION_MANAGER.get_or_init(SessionManager::new_instance)
}

fn as_i64(v: Option<&Value>) -> Option<i64> {
    v.and_then(|x| x.as_i64().or_else(|| x.as_str().and_then(|s| s.parse::<i64>().ok())))
}

fn as_u64(v: Option<&Value>) -> Option<u64> {
    v.and_then(|x| x.as_u64().or_else(|| x.as_str().and_then(|s| s.parse::<u64>().ok())))
}

fn id_str(v: Option<&Value>) -> Option<String> {
    v.and_then(|x| {
        x.as_str()
            .map(str::to_string)
            .or_else(|| x.as_i64().map(|n| n.to_string()))
            .or_else(|| x.as_u64().map(|n| n.to_string()))
    })
}

fn is_fatal_token_error(err: &Error) -> bool {
    let Error::ApiResponse(payload) = err else {
        return false;
    };
    let code = payload.get("error").and_then(|v| v.as_str()).unwrap_or("");
    code.contains("login.token")
        || code.contains("FAIL_LOGIN_TOKEN")
        || code.contains("login.blocked")
        || code.contains("auth.failed")
}

pub fn is_notify_when_inactive_at(root: &Path, local_id: u64) -> bool {
    let paths = Paths::from_root(root, local_id);
    let key = get_crypto_key(local_id);
    Storage::new(key)
        .load(paths.root.join("meta"))
        .and_then(|m| m.get("notify_when_inactive").and_then(|v| v.as_bool()))
        .unwrap_or(true)
}

#[cfg(not(target_os = "android"))]
fn is_chat_muted_at(paths: &Paths, key: Option<[u8; 32]>, chat_id: i64) -> bool {
    let info = Storage::new(key).load(paths.info(chat_id));
    let configs = load_chat_configs_at(paths, key);
    let cfg = configs.get(&chat_id.to_string());
    resolve_chat_muted(info.as_ref(), cfg, chrono::Utc::now().timestamp_millis())
}

fn merge_chat_config(chats: Vec<Value>, config: Option<&Value>) -> Vec<Value> {
    let Some(config_chats) = config.and_then(|c| c.get("chats")).and_then(|v| v.as_object()) else {
        return chats;
    };
    chats
        .into_iter()
        .map(|mut chat| {
            if let Some(chat_cfg) = id_str(chat.get("id")).and_then(|id| config_chats.get(&id)) {
                let ddu = extract_ddu_from_value(chat_cfg)
                    .or_else(|| extract_ddu_from_value(&chat));
                if let (Some(ddu_val), Some(obj)) = (ddu, chat.as_object_mut()) {
                    obj.insert("dontDisturbUntil".to_string(), ddu_val);
                }
            }
            chat
        })
        .collect()
}

fn update_sync_config_hash_at(paths: &Paths, key: Option<[u8; 32]>, hash: &Value) {
    if hash.is_null() {
        return;
    }
    let mut state: SyncState = load_sync_state_at(paths, key).unwrap_or_default();
    state.config_hash = Some(hash.clone());
    let _ = save_sync_state_at(paths, key, &state);
}

fn apply_config_chats_at(
    paths: &Paths,
    key: Option<[u8; 32]>,
    cfg: &Value,
    skip_ids: Option<&HashSet<String>>,
) {
    let Some(chats_cfg) = cfg.get("chats").and_then(|v| v.as_object()) else {
        return;
    };
    let _ = upsert_chat_configs_at(paths, key, chats_cfg, false);
    let affected: Vec<Value> = load_chats_at(paths, key)
        .into_iter()
        .filter(|c| {
            id_str(c.get("id"))
                .map(|id| {
                    chats_cfg.contains_key(&id)
                        && !skip_ids.map_or(false, |skip| skip.contains(&id))
                })
                .unwrap_or(false)
        })
        .collect();
    if !affected.is_empty() {
        let updated = merge_chat_config(affected, Some(cfg));
        let _ = save_chats_at(paths, key, updated);
    }
}

fn spawn_bg<F>(fut: F)
where
    F: std::future::Future<Output = ()> + Send + 'static,
{
    if let Ok(handle) = tokio::runtime::Handle::try_current() {
        handle.spawn(fut);
    } else {
        tauri::async_runtime::spawn(fut);
    }
}

impl SessionManager {
    pub fn set_app_handle(&self, app: AppHandle) {
        if let Ok(dir) = app.path().app_data_dir() {
            if let Ok(mut dir_guard) = self.app_dir_override.write() {
                if dir_guard.is_none() {
                    *dir_guard = Some(dir.to_string_lossy().to_string());
                }
            }
        }
        if let Ok(mut guard) = self.app_handle.write() {
            *guard = Some(app);
        }
    }

    pub fn set_app_dir(&self, app_dir: String) {
        if let Ok(mut guard) = self.app_dir_override.write() {
            *guard = Some(app_dir);
        }
    }

    pub fn set_ui_attached(&self, attached: bool) {
        self.ui_attached.store(attached, Ordering::SeqCst);
    }

    pub fn is_ui_attached(&self) -> bool {
        self.ui_attached.load(Ordering::SeqCst)
    }

    pub fn set_hooked_opcodes(&self, opcodes: Vec<u16>) {
        if let Ok(mut guard) = self.hooked_opcodes.write() {
            *guard = opcodes.into_iter().collect();
        }
    }

    pub fn resolve_hook(&self, hook_id: u64, action: String, payload: Option<Value>) {
        let sender = self
            .pending_hooks
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&hook_id);
        if let Some(tx) = sender {
            let _ = tx.send(HookResolution { action, payload });
        }
    }

    pub fn notify_reconnect(&self) {
        self.reconnect_notify.notify_one();
    }

    pub fn emit_to_ui(&self, event: &str, payload: Value) {
        if !self.is_ui_attached() {
            return;
        }
        #[cfg(target_os = "android")]
        if crate::bg_ipc::is_bg_process() {
            crate::bg_ipc::emit_event_from_bg(event, &payload);
            return;
        }
        if let Some(app) = self.app_handle.read().ok().and_then(|g| g.clone()) {
            let _ = app.emit(event, payload);
        }
    }

    pub async fn clear_token_invalid(&self) {
        if let Some(lid) = *self.active_local_id.read().await {
            if let Some(rt) = self.runtimes.write().await.get_mut(&lid) {
                rt.token_invalid = false;
            }
        }
    }

    pub async fn clear_token_invalid_for(&self, local_id: u64) {
        if let Some(rt) = self.runtimes.write().await.get_mut(&local_id) {
            rt.token_invalid = false;
        }
    }

    pub async fn set_suppress_reconnect(&self, suppress: bool) {
        self.suppress_auto_reconnect.store(suppress, Ordering::SeqCst);
    }

    pub async fn is_suppress_reconnect(&self) -> bool {
        self.suppress_auto_reconnect.load(Ordering::SeqCst)
    }

    pub async fn is_token_invalid(&self) -> bool {
        let Some(lid) = *self.active_local_id.read().await else {
            return false;
        };
        self.runtimes
            .read()
            .await
            .get(&lid)
            .map(|rt| rt.token_invalid)
            .unwrap_or(false)
    }

    pub fn client_for(&self, local_id: u64) -> Option<MaxClient> {
        self.clients
            .read()
            .ok()
            .and_then(|map| map.get(&local_id).cloned())
    }

    pub fn all_clients(&self) -> Vec<(u64, MaxClient)> {
        self.clients
            .read()
            .ok()
            .map(|map| map.iter().map(|(&id, c)| (id, c.clone())).collect())
            .unwrap_or_default()
    }

    pub async fn active_local_id_value(&self) -> Option<u64> {
        *self.active_local_id.read().await
    }

    pub async fn disconnect_all_clients(&self) {
        let clients: Vec<(u64, MaxClient)> = {
            let mut map = self.clients.write().unwrap_or_else(|e| e.into_inner());
            map.drain().collect()
        };
        for (_, client) in clients {
            client.disconnect().await;
        }
    }

    pub fn active_client_and_local_id(&self) -> (MaxClient, Option<u64>) {
        if let Ok(lid_guard) = self.active_local_id.try_read() {
            if let Some(lid) = *lid_guard {
                if let Some(c) = self.client_for(lid) {
                    return (c, Some(lid));
                }
                return (self.pre_auth_client_or_new(), Some(lid));
            }
        }
        (self.pre_auth_client_or_new(), None)
    }

    pub fn active_client(&self) -> MaxClient {
        self.active_client_and_local_id().0
    }

    pub fn auth_client(&self) -> MaxClient {
        self.pre_auth_client_or_new()
    }

    fn pre_auth_client_or_new(&self) -> MaxClient {
        if let Ok(guard) = self.pre_auth_client.read() {
            if let Some(ref c) = *guard {
                return c.clone();
            }
        }
        let mut guard = self.pre_auth_client.write().unwrap_or_else(|e| e.into_inner());
        if let Some(ref c) = *guard {
            return c.clone();
        }
        let c = MaxClient::new();
        *guard = Some(c.clone());
        let mut rx = c.subscribe();
        spawn_bg(async move {
            let mgr = manager();
            loop {
                match rx.recv().await {
                    Ok(val) => {
                        if mgr.active_local_id.read().await.is_none() {
                            mgr.emit_to_ui("max", val);
                        }
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                }
            }
        });
        c
    }

    pub async fn reload_proxy_and_reconnect(
        &self,
        root: &PathBuf,
        target_account_id: Option<u64>,
        force_all: bool,
    ) {
        crate::proxy_manager::load_initial_settings_at(root);

        if target_account_id.is_none() || force_all {
            if let Some(pre) = self.pre_auth_client.read().ok().and_then(|g| g.clone()) {
                pre.set_proxy(None).await;
                if pre.is_connected().await && !pre.is_synced().await {
                    pre.disconnect().await;
                }
            }
        }

        let affected_ids: Vec<u64> = self
            .all_clients()
            .into_iter()
            .filter_map(|(lid, _)| {
                if force_all {
                    Some(lid)
                } else if let Some(target) = target_account_id {
                    (lid == target).then_some(lid)
                } else {
                    let acc_proxy = crate::proxy_manager::load_account_proxy_settings_at(root, lid);
                    (acc_proxy.mode == crate::proxy_manager::AccountProxyMode::Inherit)
                        .then_some(lid)
                }
            })
            .collect();

        for lid in &affected_ids {
            let lock = self.account_lock(*lid);
            let _guard = lock.lock().await;
            if let Some(client) = self.client_for(*lid) {
                let proxy_override =
                    crate::proxy_manager::resolve_account_client_proxy_at(root, *lid);
                client.set_proxy(proxy_override).await;
                if client.is_connected().await {
                    client.disconnect().await;
                }
            }
        }

        let active_id = *self.active_local_id.read().await;
        if let Some(aid) = active_id {
            if affected_ids.contains(&aid) {
                let interactive = crate::daemon::is_app_foreground();
                if let Ok((reused, snapshot)) =
                    self.ensure_session_for_account(root, Some(aid), interactive).await
                {
                    if interactive {
                        self.emit_to_ui(
                            "session:online",
                            json!({ "reused": reused, "snapshot": snapshot }),
                        );
                    }
                }
            }
        }

        let bg_root = root.clone();
        spawn_bg(async move {
            manager().probe_and_repair_all(&bg_root).await;
        });
        crate::daemon::trigger_daemon_reconnect();
    }

    fn account_lock(&self, local_id: u64) -> Arc<TokioMutex<()>> {
        let mut map = self.account_locks.lock().unwrap_or_else(|e| e.into_inner());
        map.entry(local_id)
            .or_insert_with(|| Arc::new(TokioMutex::new(())))
            .clone()
    }

    fn spawn_client_event_loop(&self, local_id: u64, client: MaxClient) {
        let mut rx = client.subscribe();
        spawn_bg(async move {
            let mgr = manager();
            loop {
                match rx.recv().await {
                    Ok(val) => {
                        let still_registered = mgr
                            .clients
                            .read()
                            .ok()
                            .map(|m| m.contains_key(&local_id))
                            .unwrap_or(false);
                        if !still_registered {
                            break;
                        }
                        mgr.handle_client_event(local_id, &client, val).await;
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                }
            }
        });
    }

    async fn get_or_create_client(&self, local_id: u64, token: &str) -> MaxClient {
        if let Some(existing) = self.client_for(local_id) {
            return existing;
        }

        let promoted = {
            let pre_opt = self.pre_auth_client.read().ok().and_then(|g| g.clone());
            if let Some(pre) = pre_opt {
                if pre.is_connected().await
                    && !pre.is_synced().await
                    && pre.get_token().await.as_deref() == Some(token)
                {
                    let mut guard = self.pre_auth_client.write().unwrap_or_else(|e| e.into_inner());
                    guard.take()
                } else {
                    None
                }
            } else {
                None
            }
        };

        let client = promoted.unwrap_or_else(MaxClient::new);
        let inserted = {
            let mut map = self.clients.write().unwrap_or_else(|e| e.into_inner());
            if let Some(c) = map.get(&local_id) {
                return c.clone();
            }
            map.insert(local_id, client.clone());
            client.clone()
        };
        self.spawn_client_event_loop(local_id, inserted.clone());
        inserted
    }

    pub async fn reset_session_state(&self) {
        let lid = *self.active_local_id.write().await;
        if let Some(id) = lid {
            self.disconnect_account(id).await;
        }
        let pre_opt = self.pre_auth_client.write().unwrap_or_else(|e| e.into_inner()).take();
        if let Some(pre) = pre_opt {
            pre.disconnect().await;
        }
    }

    pub async fn disconnect_account(&self, local_id: u64) {
        {
            let mut active = self.active_local_id.write().await;
            if *active == Some(local_id) {
                *active = None;
            }
        }
        let client = self
            .clients
            .write()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&local_id);
        self.runtimes.write().await.remove(&local_id);
        if let Some(c) = client {
            c.disconnect().await;
        }
    }

    pub fn resolve_root(&self) -> Option<PathBuf> {
        if let Some(dir) = self
            .app_handle
            .read()
            .ok()
            .and_then(|g| g.as_ref().and_then(|app| app.path().app_data_dir().ok()))
        {
            return Some(dir);
        }
        self.app_dir_override
            .read()
            .ok()
            .and_then(|g| g.as_ref().map(|d| resolve_app_root(d)))
    }

    async fn run_incoming_hook(&self, opcode: u16, payload: Value) -> Option<Value> {
        if !self.is_ui_attached() {
            return Some(payload);
        }
        #[cfg(target_os = "android")]
        if !crate::daemon::is_app_foreground() {
            return Some(payload);
        }
        let is_hooked = self
            .hooked_opcodes
            .read()
            .map(|set| set.contains(&opcode))
            .unwrap_or(false);
        if !is_hooked {
            return Some(payload);
        }
        let hook_id = self.next_hook_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        self.pending_hooks
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(hook_id, tx);
        let hook_payload = json!({ "hookId": hook_id, "opcode": opcode, "payload": payload });
        #[cfg(target_os = "android")]
        let emitted = if crate::bg_ipc::is_bg_process() {
            crate::bg_ipc::emit_event_from_bg("max:opcode-hook", &hook_payload);
            true
        } else {
            self.app_handle
                .read()
                .ok()
                .and_then(|g| g.clone())
                .is_some_and(|app| app.emit("max:opcode-hook", hook_payload).is_ok())
        };
        #[cfg(not(target_os = "android"))]
        let emitted = self
            .app_handle
            .read()
            .ok()
            .and_then(|g| g.clone())
            .is_some_and(|app| app.emit("max:opcode-hook", hook_payload).is_ok());

        if !emitted {
            self.pending_hooks
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&hook_id);
            return Some(payload);
        }
        match tokio::time::timeout(Duration::from_millis(600), rx).await {
            Ok(Ok(res)) if res.action == "drop" => None,
            Ok(Ok(res)) => Some(res.payload.unwrap_or(payload)),
            _ => {
                self.pending_hooks
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .remove(&hook_id);
                Some(payload)
            }
        }
    }

    async fn handle_client_event(&self, local_id: u64, client: &MaxClient, mut val: Value) {
        let is_active = *self.active_local_id.read().await == Some(local_id);
        let msg_type = val.get("type").and_then(|v| v.as_str()).unwrap_or("");

        if msg_type == "rx" {
            let opcode = val.pointer("/response/opcode").and_then(|v| v.as_u64()).unwrap_or(0) as u16;
            let payload = val.pointer("/response/payload").cloned().unwrap_or(Value::Null);
            let filtered_payload = if is_active {
                let Some(p) = self.run_incoming_hook(opcode, payload).await else {
                    return;
                };
                p
            } else {
                payload
            };
            if let Some(resp_obj) = val.get_mut("response").and_then(|v| v.as_object_mut()) {
                resp_obj.insert("payload".to_string(), filtered_payload.clone());
            }

            let server_uid = {
                self.runtimes
                    .read()
                    .await
                    .get(&local_id)
                    .and_then(|rt| rt.server_user_id)
            };
            let root_opt = self.resolve_root();
            let should_notify = if let Some(ref root) = root_opt {
                self.apply_incoming_push(root, local_id, server_uid, opcode, &filtered_payload, client)
                    .await
            } else {
                opcode == 137
            };

            let allow_bg_notify = is_active
                || root_opt
                    .as_ref()
                    .map(|r| is_notify_when_inactive_at(r, local_id))
                    .unwrap_or(true);

            #[cfg(target_os = "android")]
            if opcode == 128 || opcode == 137 {
                crate::notifications::android_log(
                    4,
                    "MaxPlusBG",
                    &format!(
                        "rx opcode={} local_id={} is_active={} fg={} should_notify={} allow_bg={}",
                        opcode,
                        local_id,
                        is_active,
                        crate::daemon::is_app_foreground(),
                        should_notify,
                        allow_bg_notify
                    ),
                );
            }

            if opcode == 128 {
                let in_bg =
                    !is_active || !self.is_ui_attached() || !crate::daemon::is_app_foreground();

                if in_bg {
                    if let (Some(ref root), Some(msg)) = (&root_opt, filtered_payload.get("message")) {
                        let chat_id = as_i64(filtered_payload.get("chatId")).unwrap_or(0);
                        let sender_id = as_i64(msg.get("sender"))
                            .or_else(|| as_i64(msg.get("from")))
                            .unwrap_or(0);
                        let self_uid = server_uid.unwrap_or(0) as i64;
                        let status = msg.get("status").and_then(|v| v.as_str()).unwrap_or("");
                        let is_change = matches!(status, "EDITED" | "REMOVED")
                            || msg.get("edited").and_then(|v| v.as_bool()) == Some(true);
                        if chat_id != 0
                            && self_uid != 0
                            && sender_id != 0
                            && sender_id != self_uid
                            && !is_change
                        {
                            crate::plugin_bg::dispatch_incoming_message(
                                root.clone(),
                                local_id,
                                self_uid,
                                is_active,
                                get_crypto_key(local_id),
                                client.clone(),
                                chat_id,
                                msg.clone(),
                            );
                        }
                    }
                }
            }

            #[cfg(target_os = "android")]
            if should_notify && allow_bg_notify && (!crate::daemon::is_app_foreground() || !is_active) {
                let dir_opt = self
                    .app_dir_override
                    .read()
                    .ok()
                    .and_then(|g| g.clone())
                    .or_else(|| root_opt.as_ref().map(|p| p.to_string_lossy().to_string()));
                if let Some(dir) = dir_opt {
                    crate::daemon::handle_daemon_packet(&val, local_id as i64, &dir, client, is_active).await;
                }
            }

            #[cfg(not(target_os = "android"))]
            if should_notify && !is_active && allow_bg_notify && (opcode == 128 || opcode == 137) && self.is_ui_attached() {
                if let (Some(ref root), Some(app)) = (
                    &root_opt,
                    self.app_handle.read().ok().and_then(|g| g.clone()),
                ) {
                    let key = get_crypto_key(local_id);
                    let is_encrypted = crate::stores::is_account_encrypted_disk(
                        &root.to_string_lossy(),
                        local_id,
                    );
                    let can_persist = !is_encrypted || key.is_some();
                    let paths = Paths::from_root(root, local_id);
                    let chat_id = as_i64(filtered_payload.get("chatId")).unwrap_or(0);
                    let sender = if opcode == 137 {
                        as_u64(filtered_payload.get("callerId"))
                    } else {
                        as_u64(filtered_payload.pointer("/message/sender"))
                    };
                    let sender_id = sender.unwrap_or(0);
                    let is_self = sender.is_some() && sender == server_uid;
                    if !is_self && (opcode == 137 || !is_chat_muted_at(&paths, key, chat_id)) {
                        let client = client.clone();
                        let root = root.clone();
                        let filtered_payload = filtered_payload.clone();
                        tokio::spawn(async move {
                            let fallback_user_name = if opcode == 137 {
                                filtered_payload.get("userName").and_then(|v| v.as_str())
                            } else {
                                None
                            };
                            let meta = crate::notifications::resolve_push_notification_meta(
                                &root,
                                local_id,
                                key,
                                can_persist,
                                chat_id,
                                sender_id,
                                fallback_user_name,
                                &client,
                                false,
                            )
                            .await;
                            let is_actually_group =
                                meta.is_group && meta.chat_title != meta.sender_name;
                            let preview_text = if opcode == 137 {
                                "Входящий вызов".to_string()
                            } else if let Some(msg) = filtered_payload.get("message") {
                                crate::daemon::format_message_preview(msg, &meta.sender_name)
                            } else {
                                "Новое сообщение".to_string()
                            };

                            let _ = app.emit(
                                "session:background-notify",
                                json!({
                                    "accountId": local_id,
                                    "opcode": opcode,
                                    "chatId": chat_id,
                                    "senderId": sender_id,
                                    "title": meta.chat_title,
                                    "senderName": meta.sender_name,
                                    "previewText": preview_text,
                                    "avatarPath": meta.avatar_path,
                                    "avatarUrl": meta.avatar_url,
                                    "isEncrypted": is_encrypted,
                                    "isGroup": is_actually_group,
                                    "payload": filtered_payload,
                                }),
                            );
                        });
                    }
                }
            }

            if is_active {
                self.emit_to_ui("max", val);
            } else {
                self.emit_to_ui(
                    "session:trace",
                    json!({ "accountId": local_id, "event": val }),
                );
            }
            return;
        }

        if msg_type == "log" && val.get("response").and_then(|v| v.as_str()) == Some("closed") {
            let token_invalid = self
                .runtimes
                .read()
                .await
                .get(&local_id)
                .map(|rt| rt.token_invalid)
                .unwrap_or(false);
            let bg_wanted = self
                .resolve_root()
                .map(|r| is_notify_when_inactive_at(&r, local_id))
                .unwrap_or(false);
            #[cfg(target_os = "android")]
            let bg_allowed = crate::daemon::is_app_foreground()
                || crate::daemon::is_background_notifications_enabled();
            #[cfg(not(target_os = "android"))]
            let bg_allowed = true;

            let should_reconnect = !token_invalid
                && !self.is_suppress_reconnect().await
                && bg_allowed
                && (is_active || bg_wanted);

            if should_reconnect {
                self.reconnect_notify.notify_one();
                #[cfg(target_os = "android")]
                let daemon_active = crate::daemon::is_daemon_running();
                #[cfg(not(target_os = "android"))]
                let daemon_active = false;
                if !daemon_active {
                    self.spawn_reconnect_loop(local_id, is_active);
                }
            }
        }

        if is_active {
            self.emit_to_ui("max", val);
        }
    }

    fn spawn_reconnect_loop(&self, local_id: u64, interactive: bool) {
        {
            let mut set = self.reconnect_loops.lock().unwrap_or_else(|e| e.into_inner());
            if !set.insert(local_id) {
                return;
            }
        }
        spawn_bg(async move {
            let mgr = manager();
            let mut delay_ms = 1000u64;
            loop {
                tokio::time::sleep(Duration::from_millis(delay_ms)).await;
                let is_active = *mgr.active_local_id.read().await == Some(local_id);
                let token_invalid = mgr
                    .runtimes
                    .read()
                    .await
                    .get(&local_id)
                    .map(|rt| rt.token_invalid)
                    .unwrap_or(false);
                #[cfg(target_os = "android")]
                let bg_disallowed = !crate::daemon::is_app_foreground()
                    && !crate::daemon::is_background_notifications_enabled();
                #[cfg(not(target_os = "android"))]
                let bg_disallowed = false;

                let stop = token_invalid
                    || mgr.is_suppress_reconnect().await
                    || bg_disallowed
                    || (is_active && !mgr.is_ui_attached());
                if stop {
                    break;
                }
                let Some(root) = mgr.resolve_root() else {
                    break;
                };
                match mgr
                    .ensure_session_for_account(&root, Some(local_id), is_active && interactive)
                    .await
                {
                    Ok((reused, snapshot)) => {
                        if is_active {
                            mgr.emit_to_ui(
                                "session:online",
                                json!({ "reused": reused, "snapshot": snapshot }),
                            );
                        }
                        break;
                    }
                    Err(_) => {
                        let invalid = mgr
                            .runtimes
                            .read()
                            .await
                            .get(&local_id)
                            .map(|rt| rt.token_invalid)
                            .unwrap_or(false);
                        if invalid {
                            if is_active {
                                mgr.emit_to_ui("session:expired", json!({}));
                            }
                            break;
                        }
                        delay_ms = (delay_ms.saturating_mul(2)).min(15000);
                    }
                }
            }
            mgr.reconnect_loops
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&local_id);
        });
    }

    async fn apply_incoming_push(
        &self,
        root: &PathBuf,
        local_id: u64,
        server_user_id: Option<u64>,
        opcode: u16,
        payload: &Value,
        client: &MaxClient,
    ) -> bool {
        let key = get_crypto_key(local_id);
        let paths = Paths::from_root(root, local_id);

        match opcode {
            128 => {
                let (Some(chat_id), Some(msg)) =
                    (as_i64(payload.get("chatId")), payload.get("message").cloned())
                else {
                    return false;
                };
                let status = msg.get("status").and_then(|v| v.as_str()).unwrap_or("");
                if status == "REMOVED" {
                    if let Some(mid) = id_str(msg.get("id")) {
                        let _ = mark_message_deleted_at(&paths, key, chat_id, &mid);
                    }
                    return true;
                }
                let is_edited = status == "EDITED" || msg.get("edited").is_some();
                let is_comment_push = payload.get("postId").is_some()
                    || msg.get("postId").is_some()
                    || msg.pointer("/link/postId").is_some();
                let already_cached = msg
                    .get("id")
                    .map(|mid| has_message_at(&paths, key, chat_id, mid, as_i64(msg.get("time"))))
                    .unwrap_or(false);
                let _ = crate::stores::messages::update_messages_immediate_at(&paths, key, chat_id, vec![msg.clone()]);
                let info_path = paths.info(chat_id);
                if !is_edited && !is_comment_push && !info_path.exists() {
                    if let Ok(resp) = client.get_chats(vec![chat_id]).await {
                        if let Some(c) = resp
                            .payload
                            .get("chats")
                            .and_then(|v| v.as_array())
                            .and_then(|arr| arr.first())
                            .cloned()
                        {
                            let _ = save_chats_at(&paths, key, vec![c]);
                        }
                    }
                    if !info_path.exists() {
                        let _ = save_chats_at(
                            &paths,
                            key,
                            vec![json!({ "id": chat_id, "type": "DIALOG" })],
                        );
                    }
                }
                update_chat_info_at(&paths, key, chat_id, |obj| {
                    let msg_id = id_str(msg.get("id"));
                    let last_id = id_str(obj.get("lastMessage").and_then(|m| m.get("id")));
                    let already_has_msg = msg_id.is_some() && msg_id == last_id;
                    if !is_edited || already_has_msg {
                        obj.insert("lastMessage".to_string(), msg.clone());
                    }
                    if !is_edited && !already_has_msg && !already_cached {
                        let msg_time = as_i64(msg.get("time")).unwrap_or(0);
                        if msg_time >= as_i64(obj.get("lastEventTime")).unwrap_or(0) {
                            obj.insert("lastEventTime".to_string(), json!(msg_time));
                        }
                        let sender = as_u64(msg.get("sender"));
                        if sender.is_some() && sender != server_user_id {
                            let unread = obj.get("newMessages").and_then(|v| v.as_i64()).unwrap_or(0);
                            obj.insert("newMessages".to_string(), json!(unread + 1));
                        }
                    }
                });
                let is_self = as_u64(msg.get("sender")).is_some_and(|s| Some(s) == server_user_id);
                return !is_self && !is_edited && !is_comment_push && !already_cached;
            }
            130 => {
                if let (Some(chat_id), Some(uid), Some(mark)) = (
                    as_i64(payload.get("chatId")),
                    id_str(payload.get("userId")),
                    as_i64(payload.get("mark")),
                ) {
                    update_chat_info_at(&paths, key, chat_id, |obj| {
                        if let Some(parts) = obj.get_mut("participants").and_then(|p| p.as_object_mut()) {
                            parts.insert(uid.clone(), json!(mark));
                        }
                        if server_user_id.map(|s| s.to_string()) != Some(uid)
                            && mark > as_i64(obj.get("otherReadTime")).unwrap_or(0)
                        {
                            obj.insert("otherReadTime".to_string(), json!(mark));
                        }
                    });
                }
            }
            131 => {
                if let Some(contact) = payload.get("contact") {
                    if let Some(cid) = as_u64(contact.get("id")) {
                        let _ = save_contact_at(&paths, key, cid, contact);
                        if Some(cid) == server_user_id {
                            let _ = Storage::new(key).save(paths.self_contact(), contact);
                        }
                    }
                }
            }
            132 => {
                if let Some(presence) = payload.get("presence").and_then(|v| v.as_object()) {
                    let mut runtimes = self.runtimes.write().await;
                    let rt = runtimes.entry(local_id).or_insert_with(SessionRuntime::new);
                    for (k, v) in presence {
                        rt.presence_map.insert(k.clone(), v.clone());
                    }
                }
            }
            134 => {
                let cfg_opt = payload
                    .get("config")
                    .or_else(|| payload.get("chats").map(|_| payload));
                if let Some(cfg) = cfg_opt {
                    if let Some(user_cfg) = cfg.get("user") {
                        let _ = save_user_settings_at(&paths, key, user_cfg);
                    }
                    if let Some(hash_val) = cfg.get("hash").or_else(|| payload.get("hash")) {
                        update_sync_config_hash_at(&paths, key, hash_val);
                    }
                    apply_config_chats_at(&paths, key, cfg, None);
                }
            }
            135 => {
                if let Some(chat) = payload.get("chat").cloned() {
                    let _ = save_chats_at(&paths, key, vec![chat]);
                }
            }
            140 | 142 => {
                if let (Some(chat_id), Some(ids)) = (
                    as_i64(payload.get("chatId")),
                    payload.get("messageIds").and_then(|v| v.as_array()),
                ) {
                    for id_val in ids {
                        if let Some(mid) = id_str(Some(id_val)) {
                            let _ = mark_message_deleted_at(&paths, key, chat_id, &mid);
                        }
                    }
                }
            }
            155 | 156 => {
                if let Some(chat_id) = as_i64(payload.get("chatId")) {
                    let r_info = payload.get("reactionInfo").unwrap_or(payload);
                    let total = payload
                        .get("totalCount")
                        .or_else(|| r_info.get("totalCount"))
                        .and_then(|v| v.as_i64())
                        .unwrap_or(0);
                    let counters = payload
                        .get("counters")
                        .or_else(|| r_info.get("counters"))
                        .and_then(|v| v.as_array());
                    let your_reaction = payload
                        .get("yourReaction")
                        .or_else(|| r_info.get("yourReaction"));
                    let is_self =
                        opcode == 156 || (your_reaction.map(|v| !v.is_null()).unwrap_or(false) && total > 0);
                    update_chat_info_at(&paths, key, chat_id, |obj| {
                        if is_self || total == 0 {
                            obj.insert("hasReaction".to_string(), json!(false));
                            obj.insert("unreadReactions".to_string(), json!(0));
                            obj.insert("lastReaction".to_string(), Value::Null);
                        } else {
                            let emoji = counters
                                .and_then(|c| c.first())
                                .and_then(|r| r.get("reaction"))
                                .and_then(|r| r.as_str().or_else(|| r.get("id").and_then(|id| id.as_str())))
                                .unwrap_or("❤️");
                            obj.insert("hasReaction".to_string(), json!(true));
                            obj.insert("unreadReactions".to_string(), json!(1));
                            obj.insert("lastReaction".to_string(), json!(emoji));
                        }
                    });
                }
            }
            159 => {
                if let Some(contact) = payload.pointer("/profile/contact").or_else(|| payload.get("contact")) {
                    let _ = Storage::new(key).save(paths.self_contact(), contact);
                    if let Some(cid) = as_u64(contact.get("id")) {
                        let _ = save_contact_at(&paths, key, cid, contact);
                    }
                }
            }
            216 => {
                if let Some(preview) = payload.get("storiesPreview").cloned() {
                    if let (Some(owner_id), Some(total_count)) = (
                        preview.pointer("/owner/ownerId").and_then(|v| v.as_i64()),
                        preview.get("totalCount").and_then(|v| v.as_i64()),
                    ) {
                        let owner_type = preview.pointer("/owner/type").and_then(|v| v.as_i64()).unwrap_or(0);
                        let store_path = paths.root.join("stories_cache");
                        let _stories_guard = crate::stores::generic::STORIES_CACHE_LOCK
                            .lock()
                            .unwrap_or_else(|e| e.into_inner());
                        let account_exists = paths.root.exists()
                            && self
                                .app_handle
                                .read()
                                .ok()
                                .and_then(|g| g.clone())
                                .is_none_or(|app| {
                                    crate::stores::load_accounts(&app)
                                        .get("accounts")
                                        .and_then(|a| a.as_array())
                                        .is_some_and(|arr| {
                                            arr.iter().any(|x| {
                                                x.get("id").and_then(|v| v.as_u64())
                                                    == Some(local_id)
                                            })
                                        })
                                });
                        if account_exists {
                            let storage = Storage::new(key);
                            let mut cache: Value = storage.load(&store_path).unwrap_or_else(|| json!({}));
                            let mut previews = cache
                                .get("previews")
                                .and_then(|v| v.as_array())
                                .cloned()
                                .unwrap_or_default();
                            previews.retain(|p| {
                                !(p.pointer("/owner/ownerId").and_then(|v| v.as_i64()) == Some(owner_id)
                                    && p.pointer("/owner/type").and_then(|v| v.as_i64()).unwrap_or(0) == owner_type)
                            });
                            if total_count > 0 {
                                previews.push(preview);
                            }
                            if let Some(obj) = cache.as_object_mut() {
                                obj.insert("previews".to_string(), Value::Array(previews));
                            }
                            let _ = storage.save(&store_path, &cache);
                        }
                    }
                }
            }
            277 => {
                if let Some(f) = payload.get("folders").or_else(|| payload.pointer("/folderSync/folders")).cloned() {
                    let _ = Storage::new(key).save(paths.folders(), &f);
                    let mut runtimes = self.runtimes.write().await;
                    let rt = runtimes.entry(local_id).or_insert_with(SessionRuntime::new);
                    rt.folders = f;
                }
            }
            _ => {}
        }
        matches!(opcode, 137 | 142)
    }

    async fn sync_and_persist(
        &self,
        root: &PathBuf,
        local_id: u64,
        meta: &Value,
        client: &MaxClient,
        interactive: bool,
    ) -> Result<Value, Error> {
        let key = get_crypto_key(local_id);
        let paths = Paths::from_root(root, local_id);

        let initial_sync_state: SyncState = load_sync_state_at(&paths, key).unwrap_or_default();
        let prev_chat_marks: HashMap<i64, (i64, Option<String>)> = load_chats_at(&paths, key)
            .into_iter()
            .filter_map(|c| {
                let cid = as_i64(c.get("id"))?;
                let evt = as_i64(c.get("lastEventTime")).unwrap_or(0);
                let lid = id_str(c.get("lastMessage").and_then(|m| m.get("id")));
                Some((cid, (evt, lid)))
            })
            .collect();

        let sync_t0 = chrono::Utc::now().timestamp_millis();
        let (sync_resp, sync2_opt, mut new_sync_state) =
            client.sync(Some(initial_sync_state)).await?;
        let sync_t1 = chrono::Utc::now().timestamp_millis();
        let sync_local_mid = sync_t0 + (sync_t1 - sync_t0) / 2;

        let mut merged = sync_resp.payload;
        if let Some(sync2) = sync2_opt {
            if let (Value::Object(ref mut m1), Value::Object(m2)) = (&mut merged, sync2.payload) {
                for (k, v) in m2 {
                    if k == "config" {
                        if let (Some(Value::Object(ref mut c1)), Value::Object(c2)) =
                            (m1.get_mut("config"), &v)
                        {
                            for (ck, cv) in c2 {
                                c1.insert(ck.clone(), cv.clone());
                            }
                            continue;
                        }
                    }
                    m1.insert(k, v);
                }
            }
        }

        let user_id = merged
            .pointer("/profile/contact/id")
            .and_then(|v| v.as_u64())
            .ok_or_else(|| Error::Other("User ID not found in sync response".to_string()))?;

        client.set_user_id(user_id).await;
        let telemetry_mode = meta.get("telemetry").and_then(|v| v.as_str()).unwrap_or_else(|| {
            if meta.get("sendTelemetry").and_then(|v| v.as_bool()) == Some(false) {
                "disabled"
            } else {
                "fake"
            }
        });
        client.set_telemetry_mode(telemetry_mode.to_string()).await;
        let presence_val = if interactive {
            meta.get("presence").and_then(|v| v.as_bool()).unwrap_or(true)
        } else {
            false
        };
        client.set_presence(presence_val).await;
        client.spawn_telemetry_task().await;

        let storage = Storage::new(key);
        if let Some(profile_contact) = merged.pointer("/profile/contact").cloned() {
            let mut full_contact = profile_contact;
            if let Some(opts) = merged.pointer("/profile/profileOptions").cloned() {
                if let Some(obj) = full_contact.as_object_mut() {
                    obj.entry("profileOptions".to_string()).or_insert(opts);
                }
            }
            let _ = storage.save(paths.self_contact(), &full_contact);
            let _ = save_contact_at(&paths, key, user_id, &full_contact);
        }

        let cfg_val = merged.get("config").cloned();
        let mut synced_ids: HashSet<String> = HashSet::new();
        let mut max_chat_event_time: i64 = 0;
        let mut chats_to_warm: Vec<i64> = Vec::new();
        let mut record_chat_batch = |batch: &[Value]| {
            for c in batch {
                if let Some(id) = id_str(c.get("id")) {
                    synced_ids.insert(id);
                }
                if let Some(cid) = as_i64(c.get("id")) {
                    let evt = as_i64(c.get("lastEventTime")).unwrap_or(0);
                    if evt > max_chat_event_time {
                        max_chat_event_time = evt;
                    }
                    let last_id = id_str(c.get("lastMessage").and_then(|m| m.get("id")));
                    let changed = match prev_chat_marks.get(&cid) {
                        Some((prev_evt, prev_lid)) => evt > *prev_evt || (last_id.is_some() && last_id != *prev_lid),
                        None => last_id.is_some(),
                    };
                    if changed && !chats_to_warm.contains(&cid) {
                        chats_to_warm.push(cid);
                    }
                }
            }
        };

        if let Some(chats_arr) = merged.get("chats").and_then(|v| v.as_array()) {
            record_chat_batch(chats_arr);
            let _ = save_chats_at(&paths, key, merge_chat_config(chats_arr.clone(), cfg_val.as_ref()));
        }

        let mut chat_marker = merged.get("chatMarker").and_then(|v| v.as_i64()).unwrap_or(0);
        if chat_marker > 0 {
            for _page in 0..50 {
                let Ok(page_resp) = client.get_chats_list(chat_marker, 50).await else {
                    break;
                };
                if let Some(page_chats) = page_resp.payload.get("chats").and_then(|v| v.as_array()) {
                    if !page_chats.is_empty() {
                        record_chat_batch(page_chats);
                        let _ = save_chats_at(&paths, key, merge_chat_config(page_chats.clone(), cfg_val.as_ref()));
                    }
                }
                let next_marker = page_resp.payload.get("marker").and_then(|v| v.as_i64()).unwrap_or(0);
                if next_marker <= 0 || next_marker == chat_marker {
                    chat_marker = 0;
                    break;
                }
                chat_marker = next_marker;
            }
        }
        if chat_marker == 0 {
            if max_chat_event_time > new_sync_state.chats_sync {
                new_sync_state.chats_sync = max_chat_event_time;
            } else if let Some(t) = merged.get("time").and_then(|v| v.as_i64()) {
                if t > new_sync_state.chats_sync {
                    new_sync_state.chats_sync = t;
                }
            } else if new_sync_state.chats_sync == 0 {
                new_sync_state.chats_sync = 1;
            }
        }

        let mut warmed_by_login: HashSet<i64> = HashSet::new();
        if let Some(msgs_obj) = merged.get("messages").and_then(|v| v.as_object()) {
            for (cid_str, val) in msgs_obj {
                if let (Ok(cid), Some(arr)) = (cid_str.parse::<i64>(), val.as_array()) {
                    if !arr.is_empty() {
                        let _ = update_messages_at(&paths, key, cid, arr.clone());
                        warmed_by_login.insert(cid);
                    }
                }
            }
        }
        if let Some(ref cfg) = cfg_val {
            apply_config_chats_at(&paths, key, cfg, Some(&synced_ids));
        }
        if let Some(contacts_arr) = merged.get("contacts").and_then(|v| v.as_array()) {
            for c in contacts_arr {
                if let Some(cid) = as_u64(c.get("id")) {
                    let _ = save_contact_at(&paths, key, cid, c);
                }
            }
        }
        if let Some(ref cfg) = cfg_val {
            if let Some(user_cfg) = cfg.get("user") {
                let _ = save_user_settings_at(&paths, key, user_cfg);
            }
            if let Some(folders_val) = cfg.get("chatFolders").cloned() {
                let _ = storage.save(paths.folders(), &folders_val);
            }
            if let Some(server_cfg) = cfg.get("server").cloned() {
                let _ = storage.save(paths.server_config(), &server_cfg);
            }
        }

        let _ = save_sync_state_at(&paths, key, &new_sync_state);

        let server_time_delta = merged
            .get("time")
            .and_then(|v| v.as_i64())
            .map(|st| st - sync_local_mid)
            .unwrap_or(0);
        let ui_attached = self.is_ui_attached();

        let mut runtimes = self.runtimes.write().await;
        let rt = runtimes.entry(local_id).or_insert_with(SessionRuntime::new);
        rt.server_user_id = Some(user_id);
        rt.token_invalid = false;
        rt.chat_marker = chat_marker;
        rt.server_time_delta = server_time_delta;
        if !ui_attached {
            rt.reconnected_while_ui_detached = true;
        }
        if let Some(presence) = merged.get("presence").and_then(|v| v.as_object()) {
            for (k, v) in presence {
                rt.presence_map.insert(k.clone(), v.clone());
            }
        }
        if let Some(folders_val) = cfg_val.as_ref().and_then(|c| c.get("chatFolders")).cloned() {
            rt.folders = folders_val;
        }
        if let Some(server_cfg) = cfg_val.as_ref().and_then(|c| c.get("server")).cloned() {
            rt.server_config = server_cfg;
        }
        rt.last_sync_snapshot = Some(merged.clone());
        drop(runtimes);

        let warm_targets: Vec<i64> = chats_to_warm
            .into_iter()
            .filter(|cid| !warmed_by_login.contains(cid))
            .take(10)
            .collect();
        if !warm_targets.is_empty() {
            let warm_client = client.clone();
            let warm_paths = paths.clone();
            spawn_bg(async move {
                let from_ts = (chrono::Utc::now().timestamp_millis() + server_time_delta).max(1) as u64;
                for cid in warm_targets {
                    if !warm_client.is_connected().await {
                        break;
                    }
                    let mut opts = rumax::models::FetchHistoryOptions::new();
                    opts.from_time = Some(from_ts);
                    opts.backward = 40;
                    opts.forward = 0;
                    opts.get_chat = false;
                    opts.get_messages = true;
                    opts.interactive = presence_val;
                    if let Ok(resp) = warm_client.fetch_history(cid, Some(opts)).await {
                        if let Some(msgs) = resp.payload.get("messages").and_then(|v| v.as_array()) {
                            if !msgs.is_empty() {
                                let _ = update_messages_at(&warm_paths, key, cid, msgs.clone());
                            }
                        }
                    }
                }
            });
        }

        Ok(merged)
    }

    pub async fn ensure_session_for_account(
        &self,
        root: &PathBuf,
        target_account_id: Option<u64>,
        interactive: bool,
    ) -> Result<(bool, Value), Value> {
        let (local_id, server_uid, token, identity, meta) =
            resolve_account_creds_at(root, target_account_id).map_err(|e| json!({ "error": e }))?;

        let lock = self.account_lock(local_id);
        let _guard = lock.lock().await;

        if interactive {
            let prev = {
                let mut active = self.active_local_id.write().await;
                let prev = *active;
                *active = Some(local_id);
                prev
            };
            if let Some(prev_id) = prev {
                if prev_id != local_id {
                    if let Some(prev_client) = self.client_for(prev_id) {
                        prev_client.set_presence(false).await;
                        spawn_bg(async move {
                            let _ = prev_client
                                .call(1, json!({ "interactive": false }))
                                .await;
                        });
                    }
                }
            }
        } else {
            let mut active = self.active_local_id.write().await;
            if active.is_none() {
                *active = Some(local_id);
            }
        }

        let client = self.get_or_create_client(local_id, &token).await;

        if client.is_connected().await && client.is_synced().await {
            if interactive {
                let p = meta.get("presence").and_then(|v| v.as_bool()).unwrap_or(true);
                client.set_presence(p).await;
            } else {
                client.set_presence(false).await;
            }
            if client.probe_liveness().await {
                return Ok((true, self.build_ui_snapshot(root, local_id).await));
            }
        }

        let needs_connect = !client.is_connected().await;
        if let Some(uid) = server_uid {
            client.set_user_id(uid).await;
        }
        client.set_token(token).await;
        let effective_presence = if interactive {
            meta.get("presence").and_then(|v| v.as_bool()).unwrap_or(true)
        } else {
            false
        };
        client.set_presence(effective_presence).await;

        if needs_connect {
            let client_proxy =
                crate::proxy_manager::resolve_account_client_proxy_at(root, local_id);
            client.set_proxy(client_proxy).await;
            if crate::proxy_manager::load_global_network_settings_at(root).vpn_bypass_enabled {
                let _ = crate::vpn_bypass::apply_physical_network_route();
            }
            #[cfg(target_os = "android")]
            crate::notifications::android_log(
                4,
                "MaxPlusBG",
                &format!("calling client.connect for local_id={}", local_id),
            );
            client.connect(identity, true).await.map_err(|e| e.to_json())?;
            #[cfg(target_os = "android")]
            crate::notifications::android_log(
                4,
                "MaxPlusBG",
                &format!("client.connect ok for local_id={}", local_id),
            );
        }

        match self.sync_and_persist(root, local_id, &meta, &client, interactive).await {
            Ok(_) => Ok((false, self.build_ui_snapshot(root, local_id).await)),
            Err(e) => {
                if is_fatal_token_error(&e) {
                    let mut runtimes = self.runtimes.write().await;
                    let rt = runtimes.entry(local_id).or_insert_with(SessionRuntime::new);
                    rt.token_invalid = true;
                }
                client.disconnect().await;
                Err(e.to_json())
            }
        }
    }

    pub async fn sync_background_accounts(&self, root: &PathBuf) {
        if self.is_suppress_reconnect().await {
            return;
        }
        let accounts_path = root.join("accounts");
        let Some(store) = Storage::new(None).load(&accounts_path) else {
            return;
        };
        let Some(accounts) = store.get("accounts").and_then(|a| a.as_array()) else {
            return;
        };
        let active_id = *self.active_local_id.read().await;
        for acc in accounts {
            let Some(lid) = acc.get("id").and_then(|v| v.as_u64()) else {
                continue;
            };
            if Some(lid) == active_id {
                continue;
            }
            if is_notify_when_inactive_at(root, lid) {
                let already_ok = match self.client_for(lid) {
                    Some(c) => c.is_connected().await && c.is_synced().await,
                    None => false,
                };
                if !already_ok {
                    let delay_ms = {
                        use rand::Rng;
                        rand::thread_rng().gen_range(1000u64..=3000u64)
                    };
                    tokio::time::sleep(Duration::from_millis(delay_ms)).await;
                    if self.is_suppress_reconnect().await {
                        return;
                    }
                    let _ = self.ensure_session_for_account(root, Some(lid), false).await;
                }
            } else if self.client_for(lid).is_some() {
                self.disconnect_account(lid).await;
            }
        }
    }

    pub async fn probe_and_repair_all(&self, root: &PathBuf) {
        if self.is_suppress_reconnect().await {
            return;
        }
        let active_id = *self.active_local_id.read().await;
        for (lid, client) in self.all_clients() {
            let is_active = Some(lid) == active_id;
            if !is_active && !is_notify_when_inactive_at(root, lid) {
                self.disconnect_account(lid).await;
                continue;
            }
            if !client.is_connected().await || !client.is_synced().await || !client.probe_liveness().await {
                let interactive = is_active && crate::daemon::is_app_foreground();
                let _ = self.ensure_session_for_account(root, Some(lid), interactive).await;
            }
        }
        self.sync_background_accounts(root).await;
    }

    pub async fn wait_for_reconnect_signal(&self) {
        self.reconnect_notify.notified().await;
    }

    pub async fn cmd_attach_ui_session(
        &self,
        root: &PathBuf,
        account_id: Option<u64>,
    ) -> Result<Value, Value> {
        self.set_ui_attached(true);
        self.set_suppress_reconnect(false).await;
        self.clear_token_invalid().await;
        crate::proxy_manager::refresh_active_http_proxy_at(root, account_id);

        let (reused, snapshot) = self
            .ensure_session_for_account(root, account_id, true)
            .await?;

        let effective_ua = self.active_client().get_effective_http_user_agent().await;
        crate::proxy_manager::set_active_http_user_agent(Some(effective_ua));

        let bg_root = root.clone();
        spawn_bg(async move {
            manager().sync_background_accounts(&bg_root).await;
        });

        Ok(json!({
            "reused": reused,
            "snapshot": snapshot,
        }))
    }

    pub async fn cmd_init(
        &self,
        identity: rumax::models::Identity,
        user_id: Option<u64>,
        token: Option<String>,
    ) -> Result<Value, Value> {
        self.set_ui_attached(true);
        self.set_suppress_reconnect(false).await;
        let _session_guard = crate::state::shared_session_lock().lock().await;
        let is_pre_auth = user_id.is_none() && token.is_none();
        let client = if is_pre_auth {
            self.pre_auth_client_or_new()
        } else {
            self.active_client()
        };

        if !is_pre_auth
            && user_id.is_some()
            && token.is_some()
            && client.get_user_id().await == user_id
            && client.get_token().await == token
            && client.probe_liveness().await
        {
            return Ok(json!({
                "reused": true,
                "alreadySynced": client.is_synced().await,
            }));
        }

        client.disconnect().await;
        if is_pre_auth {
            client.clear_auth_state().await;
            client.set_proxy(None).await;
        } else {
            if let Some(uid) = user_id {
                client.set_user_id(uid).await;
            }
            if let Some(t) = token {
                client.set_token(t).await;
            }
        }
        if let Some(root) = self.resolve_root() {
            if !is_pre_auth {
                if let Some(lid) = self.active_local_id_value().await {
                    let p = crate::proxy_manager::resolve_account_client_proxy_at(&root, lid);
                    client.set_proxy(p).await;
                } else {
                    client.set_proxy(None).await;
                }
            }
            if crate::proxy_manager::load_global_network_settings_at(&root).vpn_bypass_enabled {
                let _ = crate::vpn_bypass::apply_physical_network_route();
            }
        }
        let r = client.connect(identity, true).await.map_err(|e| e.to_json())?;
        Ok(r.payload)
    }

    pub async fn cmd_auth(&self, cmd: &str, args: &Value) -> Result<Value, Value> {
        let client = self.auth_client();
        let req_str = |key: &str| -> Result<String, Value> {
            args.get(key)
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .ok_or_else(|| Error::Other(format!("Missing '{key}' for {cmd}")).to_json())
        };
        let resp = match cmd {
            "start_auth" => client.start_auth(req_str("phone")?).await,
            "resend_auth" => client.resend_auth(req_str("phone")?).await,
            "check_code" => client.check_code(req_str("code")?).await,
            "check_password" => {
                client
                    .check_password(req_str("password")?, req_str("track_id")?)
                    .await
            }
            "register" => {
                let first_name = req_str("first_name")?;
                let last_name = args
                    .get("last_name")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string());
                client.submit_register(first_name, last_name).await
            }
            "register_full" => {
                let first_name = req_str("first_name")?;
                let last_name = args
                    .get("last_name")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string());
                let photo_id = args.get("photo_id").and_then(|v| v.as_i64());
                let avatar_type = args
                    .get("avatar_type")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string());
                client
                    .submit_register_with_avatar(first_name, last_name, photo_id, avatar_type)
                    .await
            }
            "check_call_status" => client.check_call_status(req_str("track_id")?).await,
            "auth_by_track" => client.auth_by_track(req_str("track_id")?).await,
            _ => return Err(Error::Other(format!("Unknown auth command: {cmd}")).to_json()),
        };
        resp.map(|r| r.payload).map_err(|e| e.to_json())
    }

    pub async fn cmd_get_chats(
        &self,
        root: Option<&Path>,
        chat_ids: Vec<i64>,
    ) -> Result<Value, Value> {
        let (client, captured_local_id) = self.active_client_and_local_id();
        let r = client.get_chats(chat_ids).await.map_err(|e| e.to_json())?;
        let mut payload = r.payload;
        if let Some(root_path) = root.map(Path::to_path_buf).or_else(|| self.resolve_root()) {
            if let Some(chats) = payload.get("chats").and_then(|v| v.as_array()).cloned() {
                let enriched = self
                    .enrich_chats_for_account(&root_path, captured_local_id, chats)
                    .await;
                if let Some(obj) = payload.as_object_mut() {
                    obj.insert("chats".to_string(), Value::Array(enriched));
                }
            }
        }
        Ok(payload)
    }

    async fn ephemeral_server_logout(
        &self,
        root: &Path,
        local_id: u64,
        push_token: Option<&str>,
    ) -> Result<Value, String> {
        let (resolved_lid, server_uid, token, identity, _meta) =
            resolve_account_creds_at(root, Some(local_id))?;

        let client = MaxClient::new();
        if let Some(uid) = server_uid {
            client.set_user_id(uid).await;
        }
        client.set_token(token).await;
        client.set_presence(false).await;
        let proxy = crate::proxy_manager::resolve_account_client_proxy_at(root, resolved_lid);
        client.set_proxy(proxy).await;
        if crate::proxy_manager::load_global_network_settings_at(root).vpn_bypass_enabled {
            let _ = crate::vpn_bypass::apply_physical_network_route();
        }

        let res = tokio::time::timeout(Duration::from_secs(12), async {
            client
                .connect(identity, true)
                .await
                .map_err(|e| e.to_string())?;
            client
                .login_for_logout()
                .await
                .map_err(|e| e.to_string())?;
            let resp = client
                .logout_with_push_token(push_token)
                .await
                .map_err(|e| e.to_string())?;
            Ok::<Value, String>(resp.payload)
        })
        .await;

        client.disconnect().await;

        match res {
            Ok(inner) => inner,
            Err(_) => Err("Logout request timed out".to_string()),
        }
    }

    pub async fn cmd_logout(&self, account_id: Option<u64>) -> Result<Value, Value> {
        let root = self.resolve_root();
        let target_local_id = match account_id.filter(|&id| id != 0) {
            Some(aid) => {
                if self.client_for(aid).is_some() {
                    Some(aid)
                } else if let Some(ref r) = root {
                    match resolve_account_creds_at(r, Some(aid)) {
                        Ok((lid, ..)) => Some(lid),
                        Err(msg) if msg.contains("encrypted and locked") => {
                            return Err(json!({
                                "error": "account.locked",
                                "message": msg,
                            }));
                        }
                        Err(_) => Some(aid),
                    }
                } else {
                    Some(aid)
                }
            }
            None => {
                let active = *self.active_local_id.read().await;
                active.or_else(|| {
                    root.as_ref().and_then(|r| {
                        resolve_account_creds_at(r, None)
                            .ok()
                            .map(|(lid, ..)| lid)
                    })
                })
            }
        };

        let active_id = *self.active_local_id.read().await;
        let targets_active = target_local_id.is_none() || target_local_id == active_id;

        let _session_guard = if targets_active {
            Some(crate::state::shared_session_lock().lock().await)
        } else {
            None
        };
        let account_lock = target_local_id.map(|lid| self.account_lock(lid));
        let _account_guard = match account_lock {
            Some(ref lock) => Some(lock.lock().await),
            None => None,
        };

        let push_token = crate::notifications::get_push_token();
        let existing_client = match target_local_id {
            Some(lid) => self.client_for(lid),
            None => Some(self.active_client()),
        };

        let mut server_payload: Option<Value> = None;
        let mut server_err: Option<String> = None;

        if let Some(ref client) = existing_client {
            if client.is_connected().await && client.is_synced().await {
                match client.logout_with_push_token(push_token.as_deref()).await {
                    Ok(resp) => server_payload = Some(resp.payload),
                    Err(e) => {
                        server_err = Some(e.to_string());
                    }
                }
            }
        }

        if server_payload.is_none() && server_err.is_none() {
            if let (Some(ref r), Some(lid)) = (&root, target_local_id) {
                match self
                    .ephemeral_server_logout(r, lid, push_token.as_deref())
                    .await
                {
                    Ok(payload) => server_payload = Some(payload),
                    Err(e) => server_err = Some(e),
                }
            }
        }

        if let Some(ref err) = server_err {
            eprintln!(
                "[Session] server logout failed (continuing local cleanup) for {:?}: {}",
                target_local_id, err
            );
            #[cfg(target_os = "android")]
            crate::notifications::android_log(
                5,
                "MaxPlusBG",
                &format!(
                    "server logout failed (continuing local cleanup) for {:?}: {}",
                    target_local_id, err
                ),
            );
        }

        if let Some(lid) = target_local_id {
            self.disconnect_account(lid).await;
            if targets_active {
                let pre_opt = self
                    .pre_auth_client
                    .write()
                    .unwrap_or_else(|e| e.into_inner())
                    .take();
                if let Some(pre) = pre_opt {
                    pre.disconnect().await;
                }
            }
        } else {
            self.reset_session_state().await;
        }

        if let Some(payload) = server_payload {
            Ok(payload)
        } else {
            Ok(json!({
                "ok": true,
                "serverLogout": false,
                "reason": server_err,
            }))
        }
    }

    pub async fn cmd_disconnect_account(&self, account_id: u64) {
        let local_id = if self.client_for(account_id).is_some() {
            account_id
        } else if let Some(root) = self.resolve_root() {
            resolve_account_creds_at(&root, Some(account_id))
                .map(|(lid, ..)| lid)
                .unwrap_or(account_id)
        } else {
            account_id
        };
        let lock = self.account_lock(local_id);
        let _guard = lock.lock().await;
        self.disconnect_account(local_id).await;
    }

    pub async fn cmd_disconnect(&self) {
        let _session_guard = crate::state::shared_session_lock().lock().await;
        self.set_suppress_reconnect(true).await;
        self.reset_session_state().await;
    }

    pub async fn cmd_set_chat_mute(
        &self,
        root: &Path,
        chat_id: i64,
        dont_disturb_until: i64,
    ) -> Result<Value, Value> {
        let local_id = (*self.active_local_id.read().await)
            .or_else(|| {
                resolve_account_creds_at(root, None)
                    .ok()
                    .map(|(lid, _, _, _, _)| lid)
            })
            .ok_or_else(|| json!({ "error": "No active account" }))?;
        let key = get_crypto_key(local_id);
        let paths = Paths::from_root(root, local_id);

        let existing_configs = load_chat_configs_at(&paths, key);
        let existing_entry = existing_configs.get(&chat_id.to_string());
        let fav_index = existing_entry
            .and_then(|v| v.get("favIndex"))
            .and_then(|v| v.as_i64());
        let sound = existing_entry
            .and_then(|v| v.get("sound"))
            .and_then(|v| v.as_bool())
            .unwrap_or(true);
        let vibr = existing_entry
            .and_then(|v| v.get("vibr"))
            .and_then(|v| v.as_bool())
            .unwrap_or(true);
        let led = existing_entry
            .and_then(|v| v.get("led"))
            .and_then(|v| v.as_bool())
            .unwrap_or(true);

        let client = self.client_for(local_id).unwrap_or_else(|| self.active_client());
        let resp = client
            .update_chat_config(chat_id, dont_disturb_until, fav_index, sound, vibr, led)
            .await
            .map_err(|e| e.to_json())?;

        let mut cfg_entry = Map::new();
        cfg_entry.insert("dontDisturbUntil".to_string(), json!(dont_disturb_until));
        if let Some(fav) = fav_index {
            cfg_entry.insert("favIndex".to_string(), json!(fav));
        }
        cfg_entry.insert("sound".to_string(), json!(sound));
        cfg_entry.insert("vibr".to_string(), json!(vibr));
        cfg_entry.insert("led".to_string(), json!(led));

        let mut cfg_map = Map::new();
        cfg_map.insert(chat_id.to_string(), Value::Object(cfg_entry));
        let _ = upsert_chat_configs_at(&paths, key, &cfg_map, false);

        if paths.info(chat_id).exists() {
            update_chat_info_at(&paths, key, chat_id, |obj| {
                obj.insert("dontDisturbUntil".to_string(), json!(dont_disturb_until));
            });
        } else {
            let _ = save_chats_at(
                &paths,
                key,
                vec![json!({ "id": chat_id, "dontDisturbUntil": dont_disturb_until })],
            );
        }

        if let Some(hash_val) = resp
            .payload
            .get("hash")
            .or_else(|| resp.payload.pointer("/config/hash"))
        {
            update_sync_config_hash_at(&paths, key, hash_val);
        }

        Ok(resp.payload)
    }

    pub async fn enrich_chats_for_account(
        &self,
        root: &Path,
        account_id: Option<u64>,
        chats: Vec<Value>,
    ) -> Vec<Value> {
        let local_id = match account_id {
            Some(lid) => Some(lid),
            None => (*self.active_local_id.read().await).or_else(|| {
                resolve_account_creds_at(root, None)
                    .ok()
                    .map(|(lid, _, _, _, _)| lid)
            }),
        };
        let Some(local_id) = local_id else {
            return chats;
        };
        let key = get_crypto_key(local_id);
        let paths = Paths::from_root(root, local_id);
        enrich_chats_with_configs(&paths, key, chats)
    }

    pub async fn enrich_chats_for_active(&self, root: &Path, chats: Vec<Value>) -> Vec<Value> {
        self.enrich_chats_for_account(root, None, chats).await
    }

    pub async fn take_reconnected_while_detached(&self, local_id: u64) -> bool {
        let mut runtimes = self.runtimes.write().await;
        if let Some(rt) = runtimes.get_mut(&local_id) {
            let was = rt.reconnected_while_ui_detached;
            rt.reconnected_while_ui_detached = false;
            return was;
        }
        false
    }

    pub async fn build_ui_snapshot(&self, root: &PathBuf, local_id: u64) -> Value {
        let key = get_crypto_key(local_id);
        let paths = Paths::from_root(root, local_id);
        let storage = Storage::new(key);

        let runtimes = self.runtimes.read().await;
        let rt = runtimes.get(&local_id);
        let last_sync = rt.and_then(|r| r.last_sync_snapshot.as_ref());
        let folders = rt
            .map(|r| r.folders.clone())
            .filter(|f| f.as_array().map(|a| !a.is_empty()).unwrap_or(false))
            .unwrap_or_else(|| storage.load(paths.folders()).unwrap_or_else(|| Value::Array(Vec::new())));
        let server_config = rt
            .map(|r| r.server_config.clone())
            .filter(|s| s.as_object().map(|o| !o.is_empty()).unwrap_or(false))
            .unwrap_or_else(|| storage.load(paths.server_config()).unwrap_or_else(|| json!({})));
        let profile = last_sync
            .and_then(|s| s.get("profile").cloned())
            .or_else(|| storage.load(paths.self_contact()).map(|c| json!({ "contact": c })));

        let server_time_delta = rt.map(|r| r.server_time_delta).unwrap_or(0);
        let estimated_server_time = chrono::Utc::now().timestamp_millis() + server_time_delta;

        json!({
            "localAccountId": local_id,
            "serverUserId": rt.and_then(|r| r.server_user_id),
            "profile": profile,
            "chats": load_chats_at(&paths, key),
            "chatMarker": rt.map(|r| r.chat_marker).unwrap_or(0),
            "contacts": get_contacts_at(&paths, key),
            "folders": folders,
            "serverConfig": server_config,
            "userSettings": load_user_settings_at(&paths, key),
            "presence": rt.map(|r| Value::Object(r.presence_map.clone())).unwrap_or_else(|| json!({})),
            "serverTimeDelta": server_time_delta,
            "time": estimated_server_time,
            "videoChatHistory": last_sync.and_then(|s| s.get("videoChatHistory").cloned()),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn apply_config_chats_updates_cached_chats_even_when_login_chats_is_empty() {
        let base = std::env::temp_dir().join(format!("maxplus_session_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let paths = Paths::from_root(&base, 1);

        save_chats_at(
            &paths,
            None,
            vec![json!({ "id": -2001i64, "type": "CHANNEL", "title": "Tech", "dontDisturbUntil": 0 })],
        )
        .expect("save initial chat");

        let cfg = json!({
            "hash": "hash-v2",
            "chats": {
                "-2001": { "dontDisturbUntil": -1, "sound": true, "vibr": true, "led": true },
                "-2002": { "dontDisturbUntil": -1 }
            }
        });
        apply_config_chats_at(&paths, None, &cfg, None);
        update_sync_config_hash_at(&paths, None, &cfg["hash"]);

        let chats = load_chats_at(&paths, None);
        assert_eq!(chats.len(), 1);
        assert_eq!(chats[0]["dontDisturbUntil"], -1);

        let configs = load_chat_configs_at(&paths, None);
        assert_eq!(configs["-2002"]["dontDisturbUntil"], -1);

        let state: SyncState = load_sync_state_at(&paths, None).expect("sync state");
        assert_eq!(state.config_hash, Some(json!("hash-v2")));

        let _ = std::fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn cmd_logout_for_inactive_account_preserves_active_account() {
        let mgr = SessionManager::new_instance();
        let active_client = MaxClient::new();
        let inactive_client = MaxClient::new();
        {
            let mut map = mgr.clients.write().unwrap();
            map.insert(101, active_client);
            map.insert(202, inactive_client);
        }
        *mgr.active_local_id.write().await = Some(101);

        let res = mgr.cmd_logout(Some(202)).await.unwrap();
        assert_eq!(res["ok"], true);
        assert!(mgr.client_for(101).is_some());
        assert!(mgr.client_for(202).is_none());
        assert_eq!(*mgr.active_local_id.read().await, Some(101));
    }

    #[tokio::test]
    async fn cmd_logout_returns_account_locked_for_locked_encrypted_account() {
        let base = std::env::temp_dir().join(format!("maxplus_logout_locked_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).unwrap();
        Storage::new(None)
            .save(
                base.join("accounts"),
                &json!({
                    "accounts": [
                        { "id": 303, "encryption": { "type": "pin-1" }, "key": null }
                    ],
                    "current": 303
                }),
            )
            .unwrap();

        let mgr = SessionManager::new_instance();
        mgr.set_app_dir(base.to_string_lossy().to_string());

        let err = mgr.cmd_logout(Some(303)).await.unwrap_err();
        assert_eq!(err["error"], "account.locked");

        let _ = std::fs::remove_dir_all(&base);
    }
}
