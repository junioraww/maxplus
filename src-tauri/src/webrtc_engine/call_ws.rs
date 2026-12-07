use rumax::transport::web::{connect_proxied_websocket, TextWebSocket, TextWebSocketWriter};
use serde::Serialize;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, OnceLock};
use tauri::ipc::Channel;
use tokio::sync::Mutex;

#[derive(Clone, Serialize)]
#[serde(tag = "event", rename_all = "camelCase")]
pub enum CallWsEvent {
    Message { data: String },
    Close,
}

static NEXT_WS_ID: AtomicU32 = AtomicU32::new(1);
static CALL_SOCKETS: OnceLock<Arc<Mutex<HashMap<u32, Arc<Mutex<TextWebSocketWriter>>>>>> =
    OnceLock::new();

fn sockets() -> &'static Arc<Mutex<HashMap<u32, Arc<Mutex<TextWebSocketWriter>>>>> {
    CALL_SOCKETS.get_or_init(|| Arc::new(Mutex::new(HashMap::new())))
}

#[tauri::command]
pub async fn call_ws_connect(url: String, on_event: Channel<CallWsEvent>) -> Result<u32, String> {
    let (_, proxy_cfg) = crate::proxy_manager::active_calls_proxy_state();
    let ua = crate::proxy_manager::active_http_user_agent();
    let ws = connect_proxied_websocket(
        &url,
        proxy_cfg.as_ref(),
        Some(&ua),
        None,
        true,
        None,
    )
    .await
    .map_err(|e| e.to_string())?;

    let id = NEXT_WS_ID.fetch_add(1, Ordering::SeqCst);
    let (writer, mut reader) = TextWebSocket::from_ws(ws).split();
    sockets()
        .lock()
        .await
        .insert(id, Arc::new(Mutex::new(writer)));

    tokio::spawn(async move {
        while let Some(data) = reader.next_text().await {
            if on_event.send(CallWsEvent::Message { data }).is_err() {
                break;
            }
        }
        sockets().lock().await.remove(&id);
        let _ = on_event.send(CallWsEvent::Close);
    });

    Ok(id)
}

#[tauri::command]
pub async fn call_ws_send(id: u32, text: String) -> Result<(), String> {
    let sock = sockets()
        .lock()
        .await
        .get(&id)
        .cloned()
        .ok_or_else(|| "Call WebSocket is not connected".to_string())?;
    let mut guard = sock.lock().await;
    guard.send_text(text).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn call_ws_close(id: u32) -> Result<(), String> {
    if let Some(sock) = sockets().lock().await.remove(&id) {
        let mut guard = sock.lock().await;
        guard.close().await;
    }
    Ok(())
}
