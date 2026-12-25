#[cfg(target_os = "android")]
mod imp {
    use rumax::{models::Response, Error as RumaxError, MaxClient, RemoteCallHook};
    use serde_json::{json, Value};
    use std::collections::HashMap;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    use std::sync::{Arc, Mutex, OnceLock};
    use std::time::Duration;
    use tauri::{AppHandle, Emitter, Manager};
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    use tokio::net::{UnixListener, UnixStream};
    use tokio::sync::{mpsc, oneshot, Mutex as TokioMutex};

    static IS_BG_PROCESS: AtomicBool = AtomicBool::new(false);
    static IPC_CLIENT_ACTIVE: AtomicBool = AtomicBool::new(false);
    static NEXT_REQ_ID: AtomicU64 = AtomicU64::new(1);
    static NEXT_CONN_ID: AtomicU64 = AtomicU64::new(1);

    static BG_EVENT_TX: OnceLock<Mutex<Option<(u64, mpsc::UnboundedSender<String>)>>> = OnceLock::new();
    static UI_APP_HANDLE: OnceLock<Mutex<Option<AppHandle>>> = OnceLock::new();
    static PROXY_CLIENT: OnceLock<MaxClient> = OnceLock::new();

    struct IpcClientState {
        writer_tx: mpsc::UnboundedSender<String>,
        pending: Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value, Value>>>>>,
    }

    static IPC_CLIENT: OnceLock<TokioMutex<Option<IpcClientState>>> = OnceLock::new();

    fn bg_event_tx_lock() -> &'static Mutex<Option<(u64, mpsc::UnboundedSender<String>)>> {
        BG_EVENT_TX.get_or_init(|| Mutex::new(None))
    }

    fn ui_app_handle_lock() -> &'static Mutex<Option<AppHandle>> {
        UI_APP_HANDLE.get_or_init(|| Mutex::new(None))
    }

    fn ipc_client_lock() -> &'static TokioMutex<Option<IpcClientState>> {
        IPC_CLIENT.get_or_init(|| TokioMutex::new(None))
    }

    pub fn mark_bg_process() {
        IS_BG_PROCESS.store(true, Ordering::SeqCst);
    }

    pub fn is_bg_process() -> bool {
        IS_BG_PROCESS.load(Ordering::SeqCst)
    }

    pub fn set_ui_app_handle(app: AppHandle) {
        if let Ok(mut g) = ui_app_handle_lock().lock() {
            *g = Some(app);
        }
    }

    pub fn is_ipc_client_active() -> bool {
        if is_bg_process() || !crate::daemon::is_background_notifications_enabled() {
            return false;
        }
        IPC_CLIENT_ACTIVE.load(Ordering::SeqCst) || crate::daemon::jni_is_pushless_build()
    }

    fn rumax_error_from_ipc_json(err_val: &Value) -> RumaxError {
        let kind = err_val.get("type").and_then(|v| v.as_str()).unwrap_or("");
        let text = err_val
            .get("text")
            .or_else(|| err_val.get("message"))
            .or_else(|| err_val.get("error"))
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .unwrap_or_else(|| err_val.to_string());

        match kind {
            "NotConnected" => RumaxError::NotConnected,
            "ConnectionFailed" => RumaxError::ConnectionFailed(text),
            "ConnectionClosed" => RumaxError::ConnectionClosed(text),
            "SendFailed" => RumaxError::SendFailed(text),
            "RequestTimeout" => RumaxError::RequestTimeout(Duration::from_secs(30)),
            "ApiResponse" => serde_json::from_str::<Value>(&text)
                .map(RumaxError::ApiResponse)
                .unwrap_or_else(|_| RumaxError::ApiResponse(err_val.clone())),
            "PasswordRequired" => serde_json::from_str::<Value>(&text)
                .map(RumaxError::PasswordRequired)
                .unwrap_or_else(|_| RumaxError::PasswordRequired(err_val.clone())),
            _ => RumaxError::Other(text),
        }
    }

    pub fn ipc_proxy_client() -> MaxClient {
        PROXY_CLIENT
            .get_or_init(|| {
                let hook: RemoteCallHook = Arc::new(|opcode, payload, cmd| {
                    Box::pin(async move {
                        let res = ipc_call(
                            "raw_call",
                            json!({ "opcode": opcode, "payload": payload, "cmd": cmd }),
                        )
                        .await
                        .map_err(|err_val| rumax_error_from_ipc_json(&err_val))?;
                        Ok(Response {
                            ver: res.get("ver").and_then(|v| v.as_u64()).unwrap_or(10) as u8,
                            cmd: res.get("cmd").and_then(|v| v.as_u64()).unwrap_or(cmd as u64) as u8,
                            seq: res.get("seq").and_then(|v| v.as_u64()).unwrap_or(0),
                            opcode: res.get("opcode").and_then(|v| v.as_u64()).unwrap_or(opcode as u64) as u16,
                            payload: res.get("payload").cloned().unwrap_or(Value::Null),
                        })
                    })
                });
                MaxClient::with_remote_call_hook(hook)
            })
            .clone()
    }

    pub fn socket_path(root: &std::path::Path) -> PathBuf {
        root.join("bg_ipc.sock")
    }

    pub fn emit_event_from_bg(event: &str, payload: &Value) {
        if !is_bg_process() {
            return;
        }
        let tx_opt = bg_event_tx_lock()
            .lock()
            .ok()
            .and_then(|g| g.as_ref().map(|(_, tx)| tx.clone()));
        if let Some(tx) = tx_opt {
            let line = json!({ "event": event, "payload": payload }).to_string();
            let _ = tx.send(line);
        }
    }

    pub async fn start_ipc_server(root: PathBuf) {
        mark_bg_process();
        let sock = socket_path(&root);
        let _ = std::fs::remove_file(&sock);

        let listener = match UnixListener::bind(&sock) {
            Ok(l) => {
                crate::notifications::android_log(
                    4,
                    "MaxPlusBG",
                    &format!("IPC server listening at {}", sock.display()),
                );
                l
            }
            Err(e) => {
                crate::notifications::android_log(6, "MaxPlusBG", &format!("IPC bind failed: {}", e));
                return;
            }
        };

        loop {
            match listener.accept().await {
                Ok((stream, _)) => {
                    let root_clone = root.clone();
                    tokio::spawn(async move {
                        handle_ui_connection(stream, root_clone).await;
                    });
                }
                Err(e) => {
                    crate::notifications::android_log(5, "MaxPlusBG", &format!("IPC accept error: {}", e));
                    tokio::time::sleep(Duration::from_millis(200)).await;
                }
            }
        }
    }

    async fn handle_ui_connection(stream: UnixStream, root: PathBuf) {
        let conn_id = NEXT_CONN_ID.fetch_add(1, Ordering::Relaxed);
        crate::notifications::android_log(4, "MaxPlusBG", "IPC UI client connected");
        let (read_half, mut write_half) = stream.into_split();
        let (tx, mut rx) = mpsc::unbounded_channel::<String>();

        if let Ok(mut g) = bg_event_tx_lock().lock() {
            *g = Some((conn_id, tx.clone()));
        }

        let writer_task = tokio::spawn(async move {
            while let Some(mut line) = rx.recv().await {
                line.push('\n');
                if write_half.write_all(line.as_bytes()).await.is_err() {
                    break;
                }
            }
        });

        let mut lines = BufReader::new(read_half).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let Ok(req) = serde_json::from_str::<Value>(trimmed) else {
                continue;
            };
            let id = req.get("id").and_then(|v| v.as_u64()).unwrap_or(0);
            let cmd = req.get("cmd").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let args = req.get("args").cloned().unwrap_or(Value::Null);
            let tx_reply = tx.clone();
            let root_req = root.clone();

            tokio::spawn(async move {
                let res = dispatch_bg_command(&root_req, &cmd, args).await;
                let msg = match res {
                    Ok(val) => json!({ "id": id, "ok": val }),
                    Err(err) => json!({ "id": id, "err": err }),
                };
                let _ = tx_reply.send(msg.to_string());
            });
        }

        crate::notifications::android_log(4, "MaxPlusBG", "IPC UI client disconnected");
        let is_current_conn = if let Ok(mut g) = bg_event_tx_lock().lock() {
            if g.as_ref().map(|(id, _)| *id) == Some(conn_id) {
                *g = None;
                true
            } else {
                false
            }
        } else {
            false
        };
        drop(tx);
        let _ = writer_task.await;

        if is_current_conn {
            crate::session::manager().set_ui_attached(false);
            crate::daemon::set_app_foreground(false);
        }
    }

    fn resolve_bg_account_key(root: &PathBuf, account: u64) -> Result<Option<[u8; 32]>, Value> {
        crate::stores::accounts::check_account_encryption_at(root, account, None)
            .map_err(|e| json!({ "error": e }))
    }

    async fn dispatch_bg_command(root: &PathBuf, cmd: &str, args: Value) -> Result<Value, Value> {
        let mgr = crate::session::manager();

        match cmd {
            "raw_call" => {
                let opcode = args.get("opcode").and_then(|v| v.as_u64()).unwrap_or(0) as u16;
                let cmd_byte = args.get("cmd").and_then(|v| v.as_u64()).unwrap_or(0) as u8;
                let payload = args.get("payload").cloned().unwrap_or(Value::Null);
                let r = mgr
                    .active_client()
                    .send_and_wait(opcode, payload, cmd_byte)
                    .await
                    .map_err(|e| e.to_json())?;
                Ok(json!({
                    "ver": r.ver,
                    "cmd": r.cmd,
                    "seq": r.seq,
                    "opcode": r.opcode,
                    "payload": r.payload,
                }))
            }
            "attach_ui_session" => {
                let account_id = args.get("accountId").and_then(|v| v.as_u64());
                mgr.cmd_attach_ui_session(root, account_id).await
            }
            "detach_ui_session" => {
                mgr.set_ui_attached(false);
                Ok(Value::Null)
            }
            "refresh_background_sessions" => {
                mgr.sync_background_accounts(root).await;
                Ok(Value::Null)
            }
            "reload_proxy_config" => {
                let account_id = args.get("accountId").and_then(|v| v.as_u64());
                let force_all = args.get("forceAll").and_then(|v| v.as_bool()).unwrap_or(false);
                mgr.reload_proxy_and_reconnect(root, account_id, force_all).await;
                Ok(Value::Null)
            }
            "register_plugin_opcode_hooks" => {
                let opcodes: Vec<u16> = serde_json::from_value(
                    args.get("opcodes").cloned().unwrap_or(json!([])),
                )
                .unwrap_or_default();
                mgr.set_hooked_opcodes(opcodes);
                Ok(Value::Null)
            }
            "resolve_opcode_hook" => {
                let hook_id = args.get("hookId").and_then(|v| v.as_u64()).unwrap_or(0);
                let action = args.get("action").and_then(|v| v.as_str()).unwrap_or("pass").to_string();
                mgr.resolve_hook(hook_id, action, args.get("payload").cloned());
                Ok(Value::Null)
            }
            "reload_background_plugins" => {
                let root = mgr
                    .resolve_root()
                    .ok_or_else(|| json!("No storage root"))?;
                let handle = tokio::runtime::Handle::current();
                tokio::task::spawn_blocking(move || crate::plugin_bg::reload_plugins(root, handle))
                    .await
                    .map_err(|e| json!(e.to_string()))?
                    .map_err(|e| json!(e))?;
                Ok(Value::Null)
            }
            "set_presence" => {
                let online = args.get("online").and_then(|v| v.as_bool()).unwrap_or(false);
                let _presence_guard = crate::daemon::presence_update_lock().lock().await;
                let client = mgr.active_client();
                client.set_presence(online).await;
                if client.is_connected().await && client.is_synced().await {
                    let _ = client.call(1, json!({ "interactive": online })).await;
                }
                Ok(Value::Null)
            }
            "set_app_foreground" => {
                let fg = args.get("inForeground").and_then(|v| v.as_bool()).unwrap_or(false);
                crate::daemon::set_app_foreground(fg);
                Ok(Value::Null)
            }
            "set_chats_for_telemetry" => {
                let chats: Vec<rumax::TelemetryChat> = serde_json::from_value(
                    args.get("chats").cloned().unwrap_or(json!([])),
                )
                .unwrap_or_default();
                mgr.active_client().set_telemetry_chats(chats).await;
                Ok(json!("Set"))
            }
            "set_chat_mute" => {
                let chat_id = args.get("chat_id").and_then(|v| v.as_i64()).unwrap_or(0);
                let dont_disturb_until = args.get("dont_disturb_until").and_then(|v| v.as_i64()).unwrap_or(0);
                mgr.cmd_set_chat_mute(root, chat_id, dont_disturb_until).await
            }
            "save_chats" => {
                let account = args.get("account").and_then(|v| v.as_u64()).unwrap_or(0);
                let chats: Vec<Value> = serde_json::from_value(
                    args.get("chats").cloned().unwrap_or(json!([])),
                )
                .map_err(|e| json!({ "error": format!("Invalid chats: {e}") }))?;
                let key = resolve_bg_account_key(root, account)?;
                let paths = crate::stores::Paths::from_root(root, account);
                tokio::task::spawn_blocking(move || crate::stores::save_chats_at(&paths, key, chats))
                    .await
                    .map_err(|e| json!({ "error": e.to_string() }))?
                    .map_err(|e| json!({ "error": e }))?;
                Ok(Value::Null)
            }
            "load_messages" => {
                let account = args.get("account").and_then(|v| v.as_u64()).unwrap_or(0);
                let chat_id = args.get("chatId").and_then(|v| v.as_i64()).unwrap_or(0);
                let time = args.get("time").and_then(|v| v.as_i64()).unwrap_or(0);
                let amount = args.get("amount").and_then(|v| v.as_u64()).unwrap_or(40) as usize;
                let key = resolve_bg_account_key(root, account)?;
                let paths = crate::stores::Paths::from_root(root, account);
                let msgs = tokio::task::spawn_blocking(move || {
                    crate::stores::messages::load_messages_at(&paths, key, chat_id, time, amount)
                })
                .await
                .map_err(|e| json!({ "error": e.to_string() }))?
                .map_err(|e| json!({ "error": e }))?;
                Ok(Value::Array(msgs))
            }
            "update_messages" => {
                let account = args.get("account").and_then(|v| v.as_u64()).unwrap_or(0);
                let chat_id = args.get("chatId").and_then(|v| v.as_i64()).unwrap_or(0);
                let messages: Vec<Value> = serde_json::from_value(
                    args.get("messages").cloned().unwrap_or(json!([])),
                )
                .map_err(|e| json!({ "error": format!("Invalid messages: {e}") }))?;
                let key = resolve_bg_account_key(root, account)?;
                let paths = crate::stores::Paths::from_root(root, account);
                tokio::task::spawn_blocking(move || {
                    crate::stores::messages::update_messages_at(&paths, key, chat_id, messages)
                })
                .await
                .map_err(|e| json!({ "error": e.to_string() }))?
                .map_err(|e| json!({ "error": e }))?;
                Ok(Value::Null)
            }
            "mark_message_deleted" => {
                let account = args.get("account").and_then(|v| v.as_u64()).unwrap_or(0);
                let chat_id = args.get("chatId").and_then(|v| v.as_i64()).unwrap_or(0);
                let message_id = args.get("messageId").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let key = resolve_bg_account_key(root, account)?;
                let paths = crate::stores::Paths::from_root(root, account);
                tokio::task::spawn_blocking(move || {
                    crate::stores::messages::mark_message_deleted_at(&paths, key, chat_id, &message_id)
                })
                .await
                .map_err(|e| json!({ "error": e.to_string() }))?
                .map_err(|e| json!({ "error": e }))?;
                Ok(Value::Null)
            }
            "remove_message_from_storage" => {
                let account = args.get("account").and_then(|v| v.as_u64()).unwrap_or(0);
                let chat_id = args.get("chatId").and_then(|v| v.as_i64()).unwrap_or(0);
                let message_id = args.get("messageId").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let key = resolve_bg_account_key(root, account)?;
                let paths = crate::stores::Paths::from_root(root, account);
                tokio::task::spawn_blocking(move || {
                    crate::stores::messages::remove_message_from_storage_at(&paths, key, chat_id, &message_id)
                })
                .await
                .map_err(|e| json!({ "error": e.to_string() }))?
                .map_err(|e| json!({ "error": e }))?;
                Ok(Value::Null)
            }
            "clear_local_messages" => {
                let account = args.get("account").and_then(|v| v.as_u64()).unwrap_or(0);
                let chat_id = args.get("chatId").and_then(|v| v.as_i64()).unwrap_or(0);
                let paths = crate::stores::Paths::from_root(root, account);
                tokio::task::spawn_blocking(move || {
                    crate::stores::messages::clear_local_messages_at(&paths, chat_id)
                })
                .await
                .map_err(|e| json!({ "error": e.to_string() }))?
                .map_err(|e| json!({ "error": e }))?;
                Ok(Value::Null)
            }
            "update_user_settings" => {
                let settings: HashMap<String, Value> = serde_json::from_value(
                    args.get("settings").cloned().unwrap_or(json!({})),
                )
                .map_err(|e| json!({ "error": format!("Invalid settings: {e}") }))?;
                let r = mgr
                    .active_client()
                    .update_user_settings(settings)
                    .await
                    .map_err(|e| e.to_json())?;
                Ok(r.payload)
            }
            "set_token" => {
                let token = args.get("token").and_then(|v| v.as_str()).unwrap_or("").to_string();
                mgr.active_client().set_token(token).await;
                Ok(json!("Set"))
            }
            "logout" => {
                let account_id = args.get("accountId").and_then(|v| v.as_u64());
                mgr.cmd_logout(account_id).await
            }
            "disconnect_account" => {
                if let Some(account_id) = args.get("accountId").and_then(|v| v.as_u64()) {
                    mgr.cmd_disconnect_account(account_id).await;
                }
                Ok(Value::Null)
            }
            "init" => {
                let identity: rumax::models::Identity = serde_json::from_value(
                    args.get("identity").cloned().unwrap_or(Value::Null),
                )
                .map_err(|e| json!({ "error": format!("Invalid identity: {e}") }))?;
                let user_id = args.get("userId").and_then(|v| v.as_u64());
                let token = args.get("token").and_then(|v| v.as_str()).map(|s| s.to_string());
                mgr.cmd_init(identity, user_id, token).await
            }
            "disconnect" => {
                mgr.cmd_disconnect().await;
                Ok(Value::Null)
            }
            "start_auth"
            | "resend_auth"
            | "check_code"
            | "check_password"
            | "register"
            | "register_full"
            | "check_call_status"
            | "auth_by_track" => mgr.cmd_auth(cmd, &args).await,
            "get_chats" => {
                let chat_ids: Vec<i64> = serde_json::from_value(
                    args.get("chatIds").cloned().unwrap_or(json!([])),
                )
                .map_err(|e| json!({ "error": format!("Invalid chatIds: {e}") }))?;
                mgr.cmd_get_chats(Some(root.as_path()), chat_ids).await
            }
            "set_contact" => {
                let account = args.get("account").and_then(|v| v.as_u64()).unwrap_or(0);
                let contact_id = args.get("contactId").and_then(|v| v.as_u64()).unwrap_or(0);
                let data = args.get("data").cloned().unwrap_or(Value::Null);
                let key = resolve_bg_account_key(root, account)?;
                let paths = crate::stores::Paths::from_root(root, account);
                tokio::task::spawn_blocking(move || {
                    crate::stores::save_contact_at(&paths, key, contact_id, &data)
                })
                .await
                .map_err(|e| json!({ "error": e.to_string() }))?
                .map_err(|e| json!({ "error": e }))?;
                Ok(Value::Null)
            }
            "__sync_crypto_key" => {
                if let (Some(account), Some(hex_key)) = (
                    args.get("account").and_then(|v| v.as_u64()),
                    args.get("key").and_then(|v| v.as_str()),
                ) {
                    let is_enc = crate::stores::accounts::load_accounts_at(root)["accounts"]
                        .as_array()
                        .and_then(|a| a.iter().find(|x| x["id"] == account))
                        .map(|x| !x["encryption"].is_null())
                        .unwrap_or(false);
                    if !is_enc {
                        return Err(json!({ "error": format!("Account {account} is not encrypted") }));
                    }
                    if let Ok(bytes) = hex::decode(hex_key) {
                        if bytes.len() == 32 {
                            let mut arr = [0u8; 32];
                            arr.copy_from_slice(&bytes);
                            crate::stores::storage::insert_crypto_key_local_only(account, arr);
                        }
                    }
                }
                Ok(Value::Null)
            }
            "__remove_crypto_key" => {
                if let Some(account) = args.get("account").and_then(|v| v.as_u64()) {
                    crate::stores::storage::remove_crypto_key_local_only(account);
                }
                Ok(Value::Null)
            }
            _ => Err(json!({ "error": format!("Unknown IPC command: {cmd}") })),
        }
    }

    fn resolve_ui_root() -> Option<PathBuf> {
        if let Ok(g) = ui_app_handle_lock().lock() {
            if let Some(ref app) = *g {
                if let Ok(dir) = app.path().app_data_dir() {
                    return Some(dir);
                }
            }
        }
        crate::session::manager().resolve_root()
    }

    async fn connect_ipc_client_locked(guard: &mut Option<IpcClientState>) -> Result<(), Value> {
        if guard.is_some() {
            return Ok(());
        }
        let root = resolve_ui_root().ok_or_else(|| json!({ "error": "App root unresolved" }))?;
        let sock = socket_path(&root);

        let mut stream_opt = None;
        let mut ensured_bg_start = false;
        let mut last_err = None;
        for delay_ms in [0u64, 30, 60, 120, 200, 300, 500, 700, 1000] {
            if delay_ms > 0 {
                tokio::time::sleep(Duration::from_millis(delay_ms)).await;
            }
            match UnixStream::connect(&sock).await {
                Ok(s) => {
                    stream_opt = Some(s);
                    break;
                }
                Err(e) => {
                    last_err = Some(e);
                }
            }
            if !ensured_bg_start
                && crate::daemon::is_background_notifications_enabled()
                && crate::daemon::jni_is_background_daemon_enabled() == Some(true)
            {
                ensured_bg_start = true;
                crate::daemon::jni_set_background_daemon_enabled(true);
            }
        }
        let Some(stream) = stream_opt else {
            crate::notifications::android_log(
                5,
                "MaxPlus",
                &format!("IPC connect failed at {}: {:?}", sock.display(), last_err),
            );
            return Err(json!({ "error": "Failed to connect to :bg IPC socket" }));
        };

        let (read_half, mut write_half) = stream.into_split();
        let (writer_tx, mut writer_rx) = mpsc::unbounded_channel::<String>();
        let pending: Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value, Value>>>>> =
            Arc::new(Mutex::new(HashMap::new()));

        tokio::spawn(async move {
            while let Some(mut line) = writer_rx.recv().await {
                line.push('\n');
                if write_half.write_all(line.as_bytes()).await.is_err() {
                    break;
                }
            }
        });

        let pending_reader = pending.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(read_half).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let Ok(msg) = serde_json::from_str::<Value>(line.trim()) else {
                    continue;
                };
                if let Some(event) = msg.get("event").and_then(|v| v.as_str()) {
                    let payload = msg.get("payload").cloned().unwrap_or(Value::Null);
                    if let Ok(g) = ui_app_handle_lock().lock() {
                        if let Some(ref app) = *g {
                            let _ = app.emit(event, payload);
                        }
                    }
                    continue;
                }
                if let Some(id) = msg.get("id").and_then(|v| v.as_u64()) {
                    let tx_opt = pending_reader
                        .lock()
                        .ok()
                        .and_then(|mut map| map.remove(&id));
                    if let Some(tx) = tx_opt {
                        if let Some(ok_val) = msg.get("ok").cloned() {
                            let _ = tx.send(Ok(ok_val));
                        } else {
                            let err_val = msg
                                .get("err")
                                .cloned()
                                .unwrap_or_else(|| json!({ "error": "IPC error" }));
                            let _ = tx.send(Err(err_val));
                        }
                    }
                }
            }
            if let Ok(mut map) = pending_reader.lock() {
                for (_, tx) in map.drain() {
                    let _ = tx.send(Err(json!({ "error": "IPC connection closed" })));
                }
            }
            IPC_CLIENT_ACTIVE.store(false, Ordering::SeqCst);
            let mut guard = ipc_client_lock().lock().await;
            *guard = None;
            drop(guard);

            if crate::daemon::is_background_notifications_enabled()
                && crate::daemon::jni_is_background_daemon_enabled() == Some(false)
            {
                if let Some(root) = resolve_ui_root() {
                    crate::daemon::save_background_notifications_setting(&root, false);
                    let mgr = crate::session::manager();
                    mgr.emit_to_ui(
                        "client-settings:changed",
                        json!({ "androidBackgroundNotifications": false }),
                    );
                    if crate::daemon::is_app_foreground() {
                        if let Ok(payload) = mgr.cmd_attach_ui_session(&root, None).await {
                            mgr.emit_to_ui("session:online", payload);
                        }
                    }
                }
            }
        });

        IPC_CLIENT_ACTIVE.store(true, Ordering::SeqCst);
        *guard = Some(IpcClientState { writer_tx, pending });
        Ok(())
    }

    pub async fn disconnect_client() {
        IPC_CLIENT_ACTIVE.store(false, Ordering::SeqCst);
        let mut guard = ipc_client_lock().lock().await;
        if let Some(state) = guard.take() {
            if let Ok(mut map) = state.pending.lock() {
                for (_, tx) in map.drain() {
                    let _ = tx.send(Err(json!({ "error": "IPC client disconnected" })));
                }
            }
        }
    }

    pub async fn ipc_call(cmd: &str, args: Value) -> Result<Value, Value> {
        for attempt in 0..2 {
            let (tx, rx) = oneshot::channel();
            let id = NEXT_REQ_ID.fetch_add(1, Ordering::Relaxed);
            {
                let mut guard = ipc_client_lock().lock().await;
                if guard.is_none() {
                    connect_ipc_client_locked(&mut guard).await?;
                }
                let state = guard.as_ref().unwrap();
                state.pending.lock().unwrap().insert(id, tx);
                let line = json!({ "id": id, "cmd": cmd, "args": args }).to_string();
                if state.writer_tx.send(line).is_err() {
                    state.pending.lock().unwrap().remove(&id);
                    *guard = None;
                    if attempt == 0 {
                        continue;
                    }
                    return Err(json!({ "error": "IPC send failed" }));
                }
            }
            match tokio::time::timeout(Duration::from_secs(45), rx).await {
                Ok(Ok(res)) => return res,
                Ok(Err(_)) if attempt == 0 => {
                    disconnect_client().await;
                    continue;
                }
                Ok(Err(_)) => return Err(json!({ "error": "IPC channel closed" })),
                Err(_) => return Err(json!({ "error": "IPC call timeout" })),
            }
        }
        Err(json!({ "error": "IPC failed" }))
    }
}

#[cfg(target_os = "android")]
pub use imp::*;

#[cfg(not(target_os = "android"))]
#[allow(dead_code)]
mod stub {
    use serde_json::Value;

    pub fn is_bg_process() -> bool {
        false
    }
    pub fn is_ipc_client_active() -> bool {
        false
    }
    pub fn emit_event_from_bg(_event: &str, _payload: &Value) {}
    pub fn set_ui_app_handle(_app: tauri::AppHandle) {}
    pub async fn disconnect_client() {}
    pub async fn ipc_call(_cmd: &str, _args: Value) -> Result<Value, Value> {
        Err(serde_json::json!({ "error": "Not Android" }))
    }
}

#[cfg(not(target_os = "android"))]
#[allow(unused_imports)]
pub use stub::*;
