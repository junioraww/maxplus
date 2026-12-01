use rumax::MaxClient;
use std::sync::{Arc, OnceLock, RwLock};

static SHARED_SESSION_LOCK: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();

pub fn shared_session_lock() -> &'static tokio::sync::Mutex<()> {
    SHARED_SESSION_LOCK.get_or_init(|| tokio::sync::Mutex::new(()))
}

#[derive(Clone)]
pub struct CryptoSession {
    pub account: u64,
    pub key: [u8; 32],
}

#[derive(Clone)]
pub struct AppState {
    pub crypto: Arc<RwLock<Option<CryptoSession>>>,
}

impl AppState {
    pub fn client(&self) -> MaxClient {
        #[cfg(target_os = "android")]
        if crate::bg_ipc::is_ipc_client_active() {
            return crate::bg_ipc::ipc_proxy_client();
        }
        crate::session::manager().active_client()
    }
}
