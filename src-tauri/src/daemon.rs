#[cfg(target_os = "android")]
use jni::{
    jni_sig, jni_str,
    objects::{JObject, JString},
    sys::jboolean,
    Env, EnvUnowned,
};
use serde_json::Value;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tokio::sync::Notify;

static DAEMON_RUNNING: AtomicBool = AtomicBool::new(false);
static APP_IN_FOREGROUND: AtomicBool = AtomicBool::new(false);
static BACKGROUND_NOTIFICATIONS_ENABLED: AtomicBool = AtomicBool::new(true);
static DAEMON_RECONNECT_NOTIFY: OnceLock<Arc<Notify>> = OnceLock::new();
static BG_RUNTIME: OnceLock<tokio::runtime::Runtime> = OnceLock::new();

fn get_bg_runtime() -> Option<&'static tokio::runtime::Runtime> {
    if let Some(rt) = BG_RUNTIME.get() {
        return Some(rt);
    }
    if let Ok(rt) = tokio::runtime::Builder::new_multi_thread().enable_all().build() {
        let _ = BG_RUNTIME.set(rt);
        return BG_RUNTIME.get();
    }
    None
}

fn spawn_bg_or_tauri<F>(fut: F)
where
    F: std::future::Future<Output = ()> + Send + 'static,
{
    if let Some(rt) = BG_RUNTIME.get() {
        rt.spawn(fut);
    } else if let Ok(handle) = tokio::runtime::Handle::try_current() {
        handle.spawn(fut);
    } else {
        tauri::async_runtime::spawn(fut);
    }
}

fn get_reconnect_notify() -> &'static Arc<Notify> {
    DAEMON_RECONNECT_NOTIFY.get_or_init(|| Arc::new(Notify::new()))
}

pub fn is_app_foreground() -> bool {
    APP_IN_FOREGROUND.load(Ordering::SeqCst)
}

pub fn is_daemon_running() -> bool {
    DAEMON_RUNNING.load(Ordering::SeqCst)
}

pub fn is_background_notifications_enabled() -> bool {
    #[cfg(target_os = "android")]
    {
        if !jni_is_pushless_build() {
            return false;
        }
    }
    BACKGROUND_NOTIFICATIONS_ENABLED.load(Ordering::SeqCst)
}

pub fn load_background_notifications_setting(root: &std::path::Path) -> bool {
    let from_global = crate::stores::generic::load_global_settings_root(root)
        .get("androidBackgroundNotifications")
        .and_then(|b| b.as_bool());
    let enabled = from_global
        .or_else(|| {
            let legacy_path = root.join("data").join("common").join("client_settings");
            crate::stores::Storage::new(None)
                .load(&legacy_path)
                .and_then(|v| v.get("androidBackgroundNotifications").and_then(|b| b.as_bool()))
        })
        .unwrap_or(true);
    BACKGROUND_NOTIFICATIONS_ENABLED.store(enabled, Ordering::SeqCst);
    enabled
}

pub fn save_background_notifications_setting(root: &std::path::Path, enabled: bool) {
    BACKGROUND_NOTIFICATIONS_ENABLED.store(enabled, Ordering::SeqCst);
    let _ = crate::stores::generic::update_global_settings_root(root, |obj| {
        obj.insert(
            "androidBackgroundNotifications".to_string(),
            serde_json::json!(enabled),
        );
    });
}

#[cfg(target_os = "android")]
pub fn jni_is_pushless_build() -> bool {
    static IS_PUSHLESS: OnceLock<bool> = OnceLock::new();
    if let Some(&cached) = IS_PUSHLESS.get() {
        return cached;
    }
    let Some(vm) = crate::notifications::GLOBAL_JVM.get() else {
        return false;
    };
    let val = vm
        .attach_current_thread(|env| -> Result<bool, jni::errors::Error> {
            let res = if let Some(global_cls) = crate::notifications::GLOBAL_MAIN_ACTIVITY_CLASS.get() {
                env.call_static_method(
                    global_cls,
                    jni_str!("isStandaloneBuild"),
                    jni_sig!("()Z"),
                    &[],
                )?
                .z()?
            } else {
                let main_class = env.find_class(jni_str!("me/junioraww/max/MainActivity"))?;
                env.call_static_method(
                    main_class,
                    jni_str!("isStandaloneBuild"),
                    jni_sig!("()Z"),
                    &[],
                )?
                .z()?
            };
            Ok(res)
        })
        .unwrap_or(false);
    let _ = IS_PUSHLESS.set(val);
    val
}

#[cfg(target_os = "android")]
pub fn jni_is_background_daemon_enabled() -> Option<bool> {
    let vm = crate::notifications::GLOBAL_JVM.get()?;
    vm.attach_current_thread(|env| -> Result<bool, jni::errors::Error> {
        let res = if let Some(global_cls) = crate::notifications::GLOBAL_MAIN_ACTIVITY_CLASS.get() {
            env.call_static_method(
                global_cls,
                jni_str!("isBackgroundDaemonEnabled"),
                jni_sig!("()Z"),
                &[],
            )?
            .z()?
        } else {
            let main_class = env.find_class(jni_str!("me/junioraww/max/MainActivity"))?;
            env.call_static_method(
                main_class,
                jni_str!("isBackgroundDaemonEnabled"),
                jni_sig!("()Z"),
                &[],
            )?
            .z()?
        };
        Ok(res)
    })
    .ok()
}

#[cfg(target_os = "android")]
pub(crate) fn jni_set_background_daemon_enabled(enabled: bool) {
    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        if let Some(vm) = crate::notifications::GLOBAL_JVM.get() {
            let _ = vm.attach_current_thread(|env| -> Result<(), jni::errors::Error> {
                if let Some(global_cls) = crate::notifications::GLOBAL_MAIN_ACTIVITY_CLASS.get() {
                    let _ = env.call_static_method(
                        global_cls,
                        jni_str!("setBackgroundDaemonEnabled"),
                        jni_sig!("(Z)V"),
                        &[jni::objects::JValue::Bool(enabled)],
                    );
                } else {
                    let main_class = env.find_class(jni_str!("me/junioraww/max/MainActivity"))?;
                    let _ = env.call_static_method(
                        main_class,
                        jni_str!("setBackgroundDaemonEnabled"),
                        jni_sig!("(Z)V"),
                        &[jni::objects::JValue::Bool(enabled)],
                    );
                }
                Ok(())
            });
        }
    }));
}

pub fn init_background_notifications_state(app: &tauri::AppHandle) {
    use tauri::Manager;
    let Ok(root) = app.path().app_data_dir() else {
        return;
    };
    let stored = load_background_notifications_setting(&root);
    #[cfg(target_os = "android")]
    {
        if let Some(native_enabled) = jni_is_background_daemon_enabled() {
            if native_enabled != stored {
                save_background_notifications_setting(&root, native_enabled);
            } else {
                BACKGROUND_NOTIFICATIONS_ENABLED.store(native_enabled, Ordering::SeqCst);
            }
        }
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = stored;
        BACKGROUND_NOTIFICATIONS_ENABLED.store(true, Ordering::SeqCst);
    }
}

#[tauri::command]
pub async fn get_background_notifications_enabled(app: tauri::AppHandle) -> Result<bool, String> {
    use tauri::Manager;
    let root = app.path().app_data_dir().map_err(|e| e.to_string())?;
    #[cfg(target_os = "android")]
    {
        if let Some(native_enabled) = jni_is_background_daemon_enabled() {
            let stored = load_background_notifications_setting(&root);
            if native_enabled != stored {
                save_background_notifications_setting(&root, native_enabled);
            } else {
                BACKGROUND_NOTIFICATIONS_ENABLED.store(native_enabled, Ordering::SeqCst);
            }
            return Ok(native_enabled);
        }
    }
    Ok(load_background_notifications_setting(&root))
}

#[tauri::command]
pub async fn set_background_notifications_enabled(
    app: tauri::AppHandle,
    enabled: bool,
) -> Result<(), String> {
    use tauri::Manager;
    let root = app.path().app_data_dir().map_err(|e| e.to_string())?;
    save_background_notifications_setting(&root, enabled);

    #[cfg(target_os = "android")]
    {
        if !enabled {
            crate::bg_ipc::disconnect_client().await;
            jni_set_background_daemon_enabled(false);
            stop_daemon();
            let mgr = crate::session::manager();
            if is_app_foreground() {
                if let Ok(payload) = mgr.cmd_attach_ui_session(&root, None).await {
                    mgr.emit_to_ui("session:online", payload);
                }
            } else {
                mgr.disconnect_all_clients().await;
            }
        } else {
            crate::session::manager().disconnect_all_clients().await;
            jni_set_background_daemon_enabled(true);
            if is_app_foreground() {
                if let Ok(res) = crate::bg_ipc::ipc_call("attach_ui_session", serde_json::json!({})).await {
                    let _ = crate::bg_ipc::ipc_call("set_app_foreground", serde_json::json!({ "inForeground": true })).await;
                    crate::session::manager().emit_to_ui("session:online", res);
                }
            }
        }
    }

    Ok(())
}

static PRESENCE_UPDATE_LOCK: std::sync::LazyLock<tokio::sync::Mutex<()>> =
    std::sync::LazyLock::new(|| tokio::sync::Mutex::new(()));

pub fn presence_update_lock() -> &'static tokio::sync::Mutex<()> {
    &PRESENCE_UPDATE_LOCK
}

pub fn set_app_foreground(in_foreground: bool) {
    let prev = APP_IN_FOREGROUND.swap(in_foreground, Ordering::SeqCst);
    if prev == in_foreground {
        return;
    }

    #[cfg(target_os = "android")]
    if crate::bg_ipc::is_ipc_client_active() {
        tauri::async_runtime::spawn(async move {
            let _ = crate::bg_ipc::ipc_call(
                "set_app_foreground",
                serde_json::json!({ "inForeground": in_foreground }),
            )
            .await;
        });
        return;
    }

    let spawn_update = || {
        let mgr = crate::session::manager();
        let (client, lid_opt) = mgr.active_client_and_local_id();
        let root_opt = mgr.resolve_root();
        async move {
            let _presence_guard = presence_update_lock().lock().await;
            let effective_presence = if in_foreground {
                if let (Some(lid), Some(root)) = (lid_opt, root_opt) {
                    crate::stores::accounts::resolve_account_creds_at(&root, Some(lid))
                        .ok()
                        .and_then(|(_, _, _, _, m)| m.get("presence").and_then(|v| v.as_bool()))
                        .unwrap_or(true)
                } else {
                    true
                }
            } else {
                false
            };
            if in_foreground && !is_app_foreground() {
                return;
            }
            client.set_presence(effective_presence).await;
            if client.is_connected().await && client.is_synced().await {
                if client
                    .call(1, serde_json::json!({ "interactive": effective_presence }))
                    .await
                    .is_err()
                {
                    drop(_presence_guard);
                    if in_foreground && !client.probe_liveness().await {
                        if is_daemon_running() {
                            trigger_daemon_reconnect();
                        } else if let (Some(lid), Some(root)) =
                            (mgr.active_local_id_value().await, mgr.resolve_root())
                        {
                            if !mgr.is_suppress_reconnect().await && !mgr.is_token_invalid().await {
                                if let Ok((reused, snapshot)) =
                                    mgr.ensure_session_for_account(&root, Some(lid), true).await
                                {
                                    mgr.emit_to_ui(
                                        "session:online",
                                        serde_json::json!({ "reused": reused, "snapshot": snapshot }),
                                    );
                                }
                            }
                        }
                    }
                } else if in_foreground {
                    let bg_reconnected = if let (Some(lid), Some(root)) =
                        (mgr.active_local_id_value().await, mgr.resolve_root())
                    {
                        if mgr.take_reconnected_while_detached(lid).await {
                            let snapshot = mgr.build_ui_snapshot(&root, lid).await;
                            mgr.emit_to_ui(
                                "session:online",
                                serde_json::json!({ "reused": true, "snapshot": snapshot }),
                            );
                            true
                        } else {
                            false
                        }
                    } else {
                        false
                    };
                    if !bg_reconnected {
                        mgr.emit_to_ui("session:foreground", serde_json::json!({}));
                    }
                }
            } else if in_foreground {
                if is_daemon_running() {
                    trigger_daemon_reconnect();
                } else if let (Some(lid), Some(root)) =
                    (mgr.active_local_id_value().await, mgr.resolve_root())
                {
                    if !mgr.is_suppress_reconnect().await && !mgr.is_token_invalid().await {
                        if let Ok((reused, snapshot)) =
                            mgr.ensure_session_for_account(&root, Some(lid), true).await
                        {
                            mgr.sync_background_accounts(&root).await;
                            mgr.emit_to_ui(
                                "session:online",
                                serde_json::json!({ "reused": reused, "snapshot": snapshot }),
                            );
                        }
                    }
                }
            }

            #[cfg(target_os = "android")]
            if !in_foreground && !is_background_notifications_enabled() {
                mgr.disconnect_all_clients().await;
            }
        }
    };

    spawn_bg_or_tauri(spawn_update());
}

pub fn trigger_daemon_reconnect() {
    get_reconnect_notify().notify_waiters();
    crate::session::manager().notify_reconnect();
}

#[cfg(target_os = "android")]
fn get_app_context<'a>(env: &mut Env<'a>) -> Result<JObject<'a>, jni::errors::Error> {
    let ctx_obj = if let Some(main_class) = crate::notifications::GLOBAL_MAIN_ACTIVITY_CLASS.get() {
        env.call_static_method(
            main_class,
            jni_str!("getApplicationContextStatic"),
            jni_sig!("()Landroid/content/Context;"),
            &[],
        )?
        .l()?
    } else {
        let main_class = env.find_class(jni_str!("me/junioraww/max/MainActivity"))?;
        env.call_static_method(
            main_class,
            jni_str!("getApplicationContextStatic"),
            jni_sig!("()Landroid/content/Context;"),
            &[],
        )?
        .l()?
    };
    Ok(ctx_obj)
}

#[cfg(target_os = "android")]
fn acquire_temp_wakelock(duration_ms: i64) {
    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        if let (Some(vm), Some(service_class)) = (
            crate::notifications::GLOBAL_JVM.get(),
            crate::notifications::GLOBAL_BG_SERVICE_CLASS.get(),
        ) {
            let _ = vm.attach_current_thread(|env| -> Result<(), jni::errors::Error> {
                let app_ctx = get_app_context(env)?;
                if app_ctx.is_null() {
                    return Ok(());
                }
                env.call_static_method(
                    service_class,
                    jni_str!("acquireTemporaryWakeLock"),
                    jni_sig!("(Landroid/content/Context;J)V"),
                    &[
                        jni::objects::JValue::Object(&app_ctx),
                        jni::objects::JValue::Long(duration_ms),
                    ],
                )?;
                Ok(())
            });
        }
    }));
}

#[cfg(target_os = "android")]
fn dispatch_incoming_message_to_jni(
    chat_id: i64,
    mid: &str,
    text: &str,
    sender_id: i64,
    account: i64,
    sender_name: &str,
    chat_title: &str,
    is_group: bool,
) {
    if let (Some(vm), Some(dispatcher_class)) = (
        crate::notifications::GLOBAL_JVM.get(),
        crate::notifications::GLOBAL_DISPATCHER_CLASS.get(),
    ) {
        let _ = vm.attach_current_thread(|env| -> Result<(), jni::errors::Error> {
            let app_ctx = get_app_context(env)?;
            if app_ctx.is_null() {
                return Ok(());
            }

            let j_mid = env.new_string(mid)?;
            let j_text = env.new_string(text)?;
            let j_sender_id = env.new_string(&sender_id.to_string())?;
            let j_sender_name = env.new_string(sender_name)?;
            let j_chat_title = env.new_string(chat_title)?;

            let j_mid_obj = JObject::from(j_mid);
            let j_text_obj = JObject::from(j_text);
            let j_sender_id_obj = JObject::from(j_sender_id);
            let j_sender_name_obj = JObject::from(j_sender_name);
            let j_chat_title_obj = JObject::from(j_chat_title);

            env.call_static_method(
                dispatcher_class,
                jni_str!("dispatchMessage"),
                jni_sig!("(Landroid/content/Context;JLjava/lang/String;Ljava/lang/String;Ljava/lang/String;JLjava/lang/String;Ljava/lang/String;Z)V"),
                &[
                    jni::objects::JValue::Object(&app_ctx),
                    jni::objects::JValue::Long(chat_id),
                    jni::objects::JValue::Object(&j_mid_obj),
                    jni::objects::JValue::Object(&j_text_obj),
                    jni::objects::JValue::Object(&j_sender_id_obj),
                    jni::objects::JValue::Long(account),
                    jni::objects::JValue::Object(&j_sender_name_obj),
                    jni::objects::JValue::Object(&j_chat_title_obj),
                    jni::objects::JValue::Bool(is_group),
                ],
            )?;

            Ok(())
        });
    }
}

#[cfg(target_os = "android")]
fn dispatch_incoming_call_to_jni(
    conversation_id: &str,
    caller_id: i64,
    user_name: &str,
    vcp: &str,
    is_video: bool,
    account: i64,
) {
    if let (Some(vm), Some(dispatcher_class)) = (
        crate::notifications::GLOBAL_JVM.get(),
        crate::notifications::GLOBAL_DISPATCHER_CLASS.get(),
    ) {
        let _ = vm.attach_current_thread(|env| -> Result<(), jni::errors::Error> {
            let app_ctx = get_app_context(env)?;
            if app_ctx.is_null() {
                return Ok(());
            }

            let j_cid = env.new_string(conversation_id)?;
            let j_name = env.new_string(user_name)?;
            let j_vcp = env.new_string(vcp)?;

            let j_cid_obj = JObject::from(j_cid);
            let j_name_obj = JObject::from(j_name);
            let j_vcp_obj = JObject::from(j_vcp);

            env.call_static_method(
                dispatcher_class,
                jni_str!("dispatchIncomingCallDirect"),
                jni_sig!("(Landroid/content/Context;Ljava/lang/String;JLjava/lang/String;Ljava/lang/String;ZJ)V"),
                &[
                    jni::objects::JValue::Object(&app_ctx),
                    jni::objects::JValue::Object(&j_cid_obj),
                    jni::objects::JValue::Long(caller_id),
                    jni::objects::JValue::Object(&j_name_obj),
                    jni::objects::JValue::Object(&j_vcp_obj),
                    jni::objects::JValue::Bool(is_video),
                    jni::objects::JValue::Long(account),
                ],
            )?;
            Ok(())
        });
    }
}

#[cfg(target_os = "android")]
fn dispatch_message_removed_to_jni(account: i64, chat_id: i64, mid: &str) {
    if let (Some(vm), Some(dispatcher_class)) = (
        crate::notifications::GLOBAL_JVM.get(),
        crate::notifications::GLOBAL_DISPATCHER_CLASS.get(),
    ) {
        let _ = vm.attach_current_thread(|env| -> Result<(), jni::errors::Error> {
            let app_ctx = get_app_context(env)?;
            if app_ctx.is_null() {
                return Ok(());
            }

            let j_mid = env.new_string(mid)?;
            let j_mid_obj = JObject::from(j_mid);

            env.call_static_method(
                dispatcher_class,
                jni_str!("dispatchMessageRemoved"),
                jni_sig!("(Landroid/content/Context;JJLjava/lang/String;)V"),
                &[
                    jni::objects::JValue::Object(&app_ctx),
                    jni::objects::JValue::Long(account),
                    jni::objects::JValue::Long(chat_id),
                    jni::objects::JValue::Object(&j_mid_obj),
                ],
            )?;
            Ok(())
        });
    }
}

#[cfg(target_os = "android")]
fn dispatch_message_edited_to_jni(account: i64, chat_id: i64, mid: &str, new_text: &str) {
    if let (Some(vm), Some(dispatcher_class)) = (
        crate::notifications::GLOBAL_JVM.get(),
        crate::notifications::GLOBAL_DISPATCHER_CLASS.get(),
    ) {
        let _ = vm.attach_current_thread(|env| -> Result<(), jni::errors::Error> {
            let app_ctx = get_app_context(env)?;
            if app_ctx.is_null() {
                return Ok(());
            }

            let j_mid = env.new_string(mid)?;
            let j_text = env.new_string(new_text)?;
            let j_mid_obj = JObject::from(j_mid);
            let j_text_obj = JObject::from(j_text);

            env.call_static_method(
                dispatcher_class,
                jni_str!("dispatchMessageEdited"),
                jni_sig!("(Landroid/content/Context;JJLjava/lang/String;Ljava/lang/String;)V"),
                &[
                    jni::objects::JValue::Object(&app_ctx),
                    jni::objects::JValue::Long(account),
                    jni::objects::JValue::Long(chat_id),
                    jni::objects::JValue::Object(&j_mid_obj),
                    jni::objects::JValue::Object(&j_text_obj),
                ],
            )?;
            Ok(())
        });
    }
}

pub(crate) fn format_message_preview(msg: &Value, sender_name: &str) -> String {
    let text = msg.get("text").and_then(|v| v.as_str()).unwrap_or("").trim();
    let attaches = msg.get("attaches").and_then(|v| v.as_array());

    if let Some(att_list) = attaches {
        for att in att_list {
            let t = att.get("_type").and_then(|v| v.as_str()).unwrap_or("");
            if t == "CONTROL" {
                let event = att.get("event").and_then(|v| v.as_str()).unwrap_or("");
                let msg_opt = att.get("message").or_else(|| att.get("title")).and_then(|v| v.as_str());
                match event {
                    "add" => return format!("{} добавил(а) нового участника", sender_name),
                    "remove" | "kick" => return format!("{} исключил(а) участника", sender_name),
                    "leave" => return format!("{} покинул(а) чат", sender_name),
                    "joinByLink" => return format!("{} присоединился(-ась) к чату по ссылке", sender_name),
                    "pin" => return format!("{} закрепил(а) сообщение", sender_name),
                    "botStarted" => return format!("{} запустил(а) бота", sender_name),
                    "new" => return format!("{} создал(а) чат", sender_name),
                    "icon" => return format!("{} обновил(а) фото чата", sender_name),
                    "title" => {
                        if let Some(title) = att.get("title").and_then(|v| v.as_str()) {
                            return format!("{} изменил(а) название чата на {}", sender_name, title);
                        }
                        return format!("{} изменил(а) название чата", sender_name);
                    }
                    "system" => {
                        if let Some(m) = msg_opt {
                            return m.to_string();
                        }
                        if !text.is_empty() {
                            return text.to_string();
                        }
                        return "Системное сообщение".to_string();
                    }
                    _ => {
                        if let Some(m) = msg_opt {
                            return m.to_string();
                        }
                    }
                }
            }
        }

        let mut attach_label = None;
        let photos_count = att_list.iter().filter(|x| {
            x.get("_type").and_then(|v| v.as_str()) == Some("PHOTO")
        }).count();

        if photos_count > 1 {
            attach_label = Some("Изображения");
        } else if photos_count == 1 {
            attach_label = Some("Изображение");
        } else {
            for att in att_list {
                let t = att.get("_type").and_then(|v| v.as_str()).unwrap_or("");
                match t {
                    "VIDEO" => {
                        let is_round = att.get("videoType").map_or(false, |v| v == "ROUND" || v == 1)
                            || att.get("isRound").and_then(|v| v.as_bool()) == Some(true);
                        attach_label = Some(if is_round { "Видео-сообщение" } else { "Видео" });
                        break;
                    }
                    "AUDIO" => {
                        attach_label = Some("Голосовое сообщение");
                        break;
                    }
                    "FILE" => {
                        attach_label = Some("Файл");
                        break;
                    }
                    "STICKER" => {
                        attach_label = Some("Стикер");
                        break;
                    }
                    "SHARE" => {
                        attach_label = Some("Ссылка");
                        break;
                    }
                    "POLL" => {
                        attach_label = Some("Опрос");
                        break;
                    }
                    "LOCATION" => {
                        attach_label = Some("Геопозиция");
                        break;
                    }
                    "CONTACT" => {
                        attach_label = Some("Контакт");
                        break;
                    }
                    "CALL" => {
                        let hang = att.get("hangupType").and_then(|v| v.as_str()).unwrap_or("");
                        if hang.eq_ignore_ascii_case("MISSED") || hang.eq_ignore_ascii_case("CANCELED") {
                            attach_label = Some("Пропущенный звонок");
                        } else {
                            attach_label = Some("Звонок");
                        }
                        break;
                    }
                    _ => {}
                }
            }
        }

        if let Some(label) = attach_label {
            if !text.is_empty() {
                return format!("{}, {}", label, text);
            }
            return label.to_string();
        }
    }

    if !text.is_empty() {
        return text.to_string();
    }

    "Новое сообщение".to_string()
}

#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub async fn handle_daemon_packet(
    val: &Value,
    account: i64,
    app_dir: &str,
    client: &rumax::MaxClient,
    is_active: bool,
) {
    if is_app_foreground() && is_active {
        return;
    }

    if val.get("type").and_then(|v| v.as_str()) != Some("rx") {
        return;
    }

    let resp = match val.get("response") {
        Some(r) => r,
        None => return,
    };

    let opcode = resp.get("opcode").and_then(|v| v.as_u64()).unwrap_or(0);
    let payload = match resp.get("payload") {
        Some(p) => p,
        None => return,
    };

    #[cfg(target_os = "android")]
    if matches!(opcode, 128 | 137 | 142) {
        acquire_temp_wakelock(10_000);
    }

    match opcode {
        128 => {
            let chat_id = payload.get("chatId").and_then(|v| v.as_i64()).unwrap_or(0);
            let msg = match payload.get("message") {
                Some(m) => m,
                None => return,
            };

            #[cfg(target_os = "android")]
            let mid = msg.get("id").and_then(|v| {
                v.as_i64().map(|i| i.to_string()).or_else(|| v.as_str().map(|s| s.to_string()))
            }).unwrap_or_default();

            let status = msg.get("status").and_then(|v| v.as_str()).unwrap_or("");
            if status == "REMOVED" {
                #[cfg(target_os = "android")]
                dispatch_message_removed_to_jni(account, chat_id, &mid);
                return;
            }
            if status == "EDITED" || msg.get("edited").and_then(|v| v.as_bool()) == Some(true) {
                #[cfg(target_os = "android")]
                {
                    let root = crate::stores::resolve_app_root(app_dir);
                    let creds = crate::stores::get_background_creds(app_dir, account as u64);
                    let local_id = creds.as_ref().map(|c| c.0).unwrap_or(0);
                    let is_encrypted = crate::stores::is_account_encrypted_disk(app_dir, local_id);
                    let key = crate::stores::get_crypto_key(local_id);
                    let new_text = if is_encrypted && key.is_none() {
                        "Сообщение изменено".to_string()
                    } else {
                        let resolved_msg = crate::crypto::commands::try_decrypt_message_for_daemon(&root, local_id, key, chat_id, msg);
                        format_message_preview(resolved_msg.as_ref().unwrap_or(msg), "")
                    };
                    dispatch_message_edited_to_jni(account, chat_id, &mid, &new_text);
                }
                return;
            }

            let root = crate::stores::resolve_app_root(app_dir);
            let creds = crate::stores::get_background_creds(app_dir, account as u64);
            let local_id = creds.as_ref().map(|c| c.0).unwrap_or(0);
            let self_uid = creds.as_ref().map(|c| c.1 as i64).unwrap_or(account);

            let sender_id = msg.get("sender").and_then(|v| v.as_i64()).unwrap_or(0);
            if sender_id == self_uid && self_uid != 0 {
                return;
            }
            let is_encrypted = crate::stores::is_account_encrypted_disk(app_dir, local_id);
            let key = crate::stores::get_crypto_key(local_id);

            if is_encrypted && key.is_none() {
                #[cfg(target_os = "android")]
                dispatch_incoming_message_to_jni(
                    chat_id,
                    &mid,
                    "Новое сообщение",
                    sender_id,
                    account,
                    "Новое сообщение",
                    "Чат",
                    false,
                );
                return;
            }

            let meta = crate::notifications::resolve_push_notification_meta(
                &root,
                local_id,
                key,
                true,
                chat_id,
                sender_id.max(0) as u64,
                None,
                client,
                true,
            )
            .await;

            #[cfg(target_os = "android")]
            {
                let resolved_msg = crate::crypto::commands::try_decrypt_message_for_daemon(
                    &root,
                    local_id,
                    key,
                    chat_id,
                    msg,
                );
                let preview_text = format_message_preview(resolved_msg.as_ref().unwrap_or(msg), &meta.sender_name);

                dispatch_incoming_message_to_jni(
                    chat_id,
                    &mid,
                    &preview_text,
                    sender_id,
                    account,
                    &meta.sender_name,
                    &meta.chat_title,
                    meta.is_group,
                );
            }
            #[cfg(not(target_os = "android"))]
            {
                let _ = meta;
            }
        }
        #[cfg(target_os = "android")]
        137 => {
            let conversation_id = payload.get("conversationId").and_then(|v| v.as_str()).unwrap_or("");
            let caller_id = payload.get("callerId").and_then(|v| v.as_i64()).unwrap_or(0);
            let user_name = payload.get("userName").and_then(|v| v.as_str()).unwrap_or("Входящий вызов");
            let vcp = payload.get("vcp").and_then(|v| v.as_str()).unwrap_or("");
            let is_video = payload.get("type").and_then(|v| v.as_str()) == Some("VIDEO");

            dispatch_incoming_call_to_jni(conversation_id, caller_id, user_name, vcp, is_video, account);
        }
        #[cfg(target_os = "android")]
        142 => {
            let chat_id = payload.get("chatId").and_then(|v| v.as_i64()).unwrap_or(0);
            if let Some(ids) = payload.get("messageIds").and_then(|v| v.as_array()) {
                for id_val in ids {
                    let mid = id_val.as_i64().map(|i| i.to_string()).or_else(|| id_val.as_str().map(|s| s.to_string())).unwrap_or_default();
                    if !mid.is_empty() {
                        dispatch_message_removed_to_jni(account, chat_id, &mid);
                    }
                }
            }
        }
        _ => {}
    }
}

pub fn start_daemon(app_dir: String, account_id: i64) {
    let root = crate::stores::resolve_app_root(&app_dir);
    if !load_background_notifications_setting(&root) {
        #[cfg(target_os = "android")]
        crate::notifications::android_log(4, "MaxPlusBG", "start_daemon skipped: background notifications disabled in settings");
        return;
    }
    #[cfg(target_os = "android")]
    if jni_is_background_daemon_enabled() == Some(false) {
        crate::notifications::android_log(4, "MaxPlusBG", "start_daemon skipped: native daemon disabled");
        save_background_notifications_setting(&root, false);
        return;
    }

    if DAEMON_RUNNING.swap(true, Ordering::SeqCst) {
        #[cfg(target_os = "android")]
        crate::notifications::android_log(4, "MaxPlusBG", "start_daemon skipped: already running");
        return;
    }

    rumax::ensure_tls_provider();
    crate::ssl::init_ssl_certificates();
    #[cfg(target_os = "android")]
    crate::bg_ipc::mark_bg_process();

    let Some(rt) = get_bg_runtime() else {
        DAEMON_RUNNING.store(false, Ordering::SeqCst);
        return;
    };

    rt.spawn(async move {
        struct DaemonRunningGuard;
        impl Drop for DaemonRunningGuard {
            fn drop(&mut self) {
                DAEMON_RUNNING.store(false, Ordering::SeqCst);
            }
        }
        let _running_guard = DaemonRunningGuard;

        #[cfg(target_os = "android")]
        {
            let prev_hook = std::panic::take_hook();
            std::panic::set_hook(Box::new(move |info| {
                crate::notifications::android_log(6, "MaxPlusBG", &format!("PANIC: {}", info));
                prev_hook(info);
            }));
            crate::notifications::android_log(4, "MaxPlusBG", "start_daemon loop started");
        }
        let reconnect_notify = get_reconnect_notify();
        let mgr = crate::session::manager();
        mgr.set_app_dir(app_dir.clone());
        let mut root = crate::stores::resolve_app_root(&app_dir);
        crate::proxy_manager::load_initial_settings_at(&root);

        #[cfg(target_os = "android")]
        {
            let ipc_root = root.clone();
            tokio::spawn(async move {
                crate::bg_ipc::start_ipc_server(ipc_root).await;
            });
        }
        #[cfg(target_os = "android")]
        crate::notifications::android_log(4, "MaxPlusBG", "settings loaded, entering while loop");

        while DAEMON_RUNNING.load(Ordering::SeqCst) {
            let latest_root = crate::stores::resolve_app_root(&app_dir);
            if latest_root != root {
                root = latest_root;
                crate::proxy_manager::load_initial_settings_at(&root);
                #[cfg(target_os = "android")]
                {
                    let ipc_root = root.clone();
                    tokio::spawn(async move {
                        crate::bg_ipc::start_ipc_server(ipc_root).await;
                    });
                }
            }
            let suppress = mgr.is_suppress_reconnect().await;
            let invalid = mgr.is_token_invalid().await;
            if suppress || invalid {
                #[cfg(target_os = "android")]
                crate::notifications::android_log(
                    5,
                    "MaxPlusBG",
                    &format!("paused in loop: suppress={} invalid={}", suppress, invalid),
                );
                tokio::select! {
                    _ = reconnect_notify.notified() => {}
                    _ = mgr.wait_for_reconnect_signal() => {}
                    _ = tokio::time::sleep(Duration::from_secs(30)) => {}
                }
                continue;
            }

            let target_id = if account_id != 0 { Some(account_id as u64) } else { None };
            let primary_ok = {
                let c = mgr.active_client();
                c.is_connected().await && c.is_synced().await
            };
            #[cfg(target_os = "android")]
            crate::notifications::android_log(4, "MaxPlusBG", &format!("primary_ok={}", primary_ok));
            if !primary_ok {
                #[cfg(target_os = "android")]
                crate::notifications::android_log(
                    4,
                    "MaxPlusBG",
                    &format!("connecting primary account target_id={:?}", target_id),
                );
                if let Err(err) = mgr
                    .ensure_session_for_account(&root, target_id, is_app_foreground())
                    .await
                {
                    #[cfg(target_os = "android")]
                    crate::notifications::android_log(
                        5,
                        "MaxPlusBG",
                        &format!("ensure_session_for_account failed: {}", err),
                    );
                    let err_msg = err.get("error").and_then(|v| v.as_str()).unwrap_or("");
                    let wait_secs = if err_msg.contains("locked")
                        || err_msg.contains("No accounts")
                        || err_msg.contains("No active account")
                        || mgr.is_token_invalid().await
                    {
                        30
                    } else {
                        5
                    };
                    tokio::select! {
                        _ = reconnect_notify.notified() => {}
                        _ = mgr.wait_for_reconnect_signal() => {}
                        _ = tokio::time::sleep(Duration::from_secs(wait_secs)) => {}
                    }
                    continue;
                }
                #[cfg(target_os = "android")]
                crate::notifications::android_log(4, "MaxPlusBG", "primary account connected & synced");
            }

            mgr.sync_background_accounts(&root).await;
            #[cfg(target_os = "android")]
            crate::notifications::android_log(4, "MaxPlusBG", "sync_background_accounts done");

            #[cfg(target_os = "android")]
            crate::notifications::android_log(4, "MaxPlusBG", "daemon connected & synced");

            loop {
                if !DAEMON_RUNNING.load(Ordering::SeqCst) {
                    break;
                }
                let client = mgr.active_client();
                if !client.is_connected().await || !client.is_synced().await {
                    #[cfg(target_os = "android")]
                    crate::notifications::android_log(5, "MaxPlusBG", "active_client lost connection/sync, reconnecting");
                    break;
                }

                tokio::select! {
                    _ = reconnect_notify.notified() => {
                        mgr.probe_and_repair_all(&root).await;
                    }
                    _ = mgr.wait_for_reconnect_signal() => {
                        mgr.probe_and_repair_all(&root).await;
                    }
                    _ = tokio::time::sleep(Duration::from_secs(45)) => {
                        mgr.probe_and_repair_all(&root).await;
                    }
                }
            }

            tokio::time::sleep(Duration::from_millis(500)).await;
        }
    });
}

pub fn stop_daemon() {
    DAEMON_RUNNING.store(false, Ordering::SeqCst);
    trigger_daemon_reconnect();
}

#[cfg(target_os = "android")]
#[no_mangle]
pub extern "system" fn Java_me_junioraww_max_MaxBackgroundService_startDaemonNative<'local>(
    mut unowned_env: EnvUnowned<'local>,
    _this: JObject<'local>,
    app_dir: JString<'local>,
    account: i64,
) {
    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let _ = unowned_env.with_env(|env| -> Result<(), jni::errors::Error> {
            crate::notifications::init_jni_globals(env)
        });

        let rust_app_dir: String = match unowned_env.with_env(|env| {
            app_dir.try_to_string(env)
        }).into_outcome() {
            jni::Outcome::Ok(v) => v,
            _ => return,
        };

        start_daemon(rust_app_dir, account);
    }));
}

#[cfg(target_os = "android")]
#[no_mangle]
pub extern "system" fn Java_me_junioraww_max_MaxBackgroundService_stopDaemonNative<'local>(
    _unowned_env: EnvUnowned<'local>,
    _this: JObject<'local>,
) {
    stop_daemon();
    spawn_bg_or_tauri(async move {
        crate::session::manager().disconnect_all_clients().await;
    });
}

#[cfg(target_os = "android")]
#[no_mangle]
pub extern "system" fn Java_me_junioraww_max_MaxBackgroundService_onNetworkChangedNative<'local>(
    _unowned_env: EnvUnowned<'local>,
    _this: JObject<'local>,
) {
    trigger_daemon_reconnect();
}

#[cfg(target_os = "android")]
#[no_mangle]
pub extern "system" fn Java_me_junioraww_max_AppState_notifyAppStateNative<'local>(
    _unowned_env: EnvUnowned<'local>,
    _this: JObject<'local>,
    in_foreground: jboolean,
) {
    set_app_foreground(in_foreground);
}

#[cfg(target_os = "android")]
#[no_mangle]
pub extern "system" fn Java_me_junioraww_max_DaemonControlReceiver_onDaemonDisabledNative<'local>(
    mut unowned_env: EnvUnowned<'local>,
    _this: JObject<'local>,
    app_dir: JString<'local>,
) {
    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let rust_app_dir: String = match unowned_env.with_env(|env| {
            app_dir.try_to_string(env)
        }).into_outcome() {
            jni::Outcome::Ok(v) => v,
            _ => return,
        };

        let root = crate::stores::resolve_app_root(&rust_app_dir);
        save_background_notifications_setting(&root, false);
        let _ = std::fs::remove_file(crate::bg_ipc::socket_path(&root));
        stop_daemon();

        let mgr = crate::session::manager();
        mgr.emit_to_ui(
            "client-settings:changed",
            serde_json::json!({ "androidBackgroundNotifications": false }),
        );

        if !is_app_foreground() {
            spawn_bg_or_tauri(async move {
                crate::session::manager().disconnect_all_clients().await;
            });
        }
    }));
}
