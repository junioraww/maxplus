use rumax::transport::mobile::MobileTransport;
use rumax::transport::proxy::{open_proxied_stream, ProxyConfig, ProxyProtocol};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, OnceLock};
use tokio::io::copy_bidirectional;
use tokio::net::TcpListener;
use tokio::sync::{watch, Mutex};
use tokio::task::JoinHandle;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct RelayIceServer {
    pub urls: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub username: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub credential: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnRelayStartResult {
    pub id: Option<u32>,
    pub ice_servers: Vec<RelayIceServer>,
    pub relay_only: bool,
}

static NEXT_RELAY_ID: AtomicU32 = AtomicU32::new(1);
static ACTIVE_RELAYS: OnceLock<Arc<Mutex<HashMap<u32, TurnRelayGroup>>>> = OnceLock::new();

fn relays() -> &'static Arc<Mutex<HashMap<u32, TurnRelayGroup>>> {
    ACTIVE_RELAYS.get_or_init(|| Arc::new(Mutex::new(HashMap::new())))
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct TurnEndpoint {
    pub use_tls: bool,
    pub host: String,
    pub port: u16,
}

pub fn parse_turn_url(raw: &str) -> Option<TurnEndpoint> {
    let trimmed = raw.trim();
    let (use_tls, rest) = if let Some(r) = trimmed.strip_prefix("turns:") {
        (true, r)
    } else if let Some(r) = trimmed.strip_prefix("turn:") {
        (false, r)
    } else {
        return None;
    };

    let addr_part = rest.split('?').next()?.trim();
    if addr_part.is_empty() {
        return None;
    }

    let default_port = if use_tls { 5349 } else { 3478 };
    let (host, port) = if let Some(after_bracket) = addr_part.strip_prefix('[') {
        let end = after_bracket.find(']')?;
        let host = &after_bracket[..end];
        let port_part = &after_bracket[end + 1..];
        let port = if let Some(p) = port_part.strip_prefix(':') {
            p.parse::<u16>().ok()?
        } else if port_part.is_empty() {
            default_port
        } else {
            return None;
        };
        (host.to_string(), port)
    } else if let Some((h, p)) = addr_part.rsplit_once(':') {
        let port = p.parse::<u16>().ok()?;
        (h.to_string(), port)
    } else {
        (addr_part.to_string(), default_port)
    };

    if host.is_empty() {
        return None;
    }

    Some(TurnEndpoint {
        use_tls,
        host,
        port,
    })
}

pub struct TurnRelayGroup {
    shutdown_tx: watch::Sender<bool>,
    tasks: Vec<JoinHandle<()>>,
}

impl TurnRelayGroup {
    pub async fn start(servers: &mut [RelayIceServer], proxy_cfg: &ProxyConfig) -> Self {
        let (shutdown_tx, shutdown_rx) = watch::channel(false);
        let mut tasks = Vec::new();
        let mut endpoint_ports: HashMap<TurnEndpoint, u16> = HashMap::new();

        for server in servers.iter_mut() {
            let mut rewritten = Vec::with_capacity(server.urls.len());
            let mut seen_urls = HashSet::new();

            for url in &server.urls {
                let Some(endpoint) = parse_turn_url(url) else {
                    continue;
                };

                let local_port = if let Some(&port) = endpoint_ports.get(&endpoint) {
                    port
                } else {
                    match TcpListener::bind("127.0.0.1:0").await {
                        Ok(listener) => match listener.local_addr() {
                            Ok(addr) => {
                                let port = addr.port();
                                endpoint_ports.insert(endpoint.clone(), port);
                                let task = spawn_relay_listener(
                                    listener,
                                    endpoint,
                                    proxy_cfg.clone(),
                                    shutdown_rx.clone(),
                                );
                                tasks.push(task);
                                port
                            }
                            Err(e) => {
                                eprintln!("[webrtc:turn-relay] failed to read local_addr: {}", e);
                                continue;
                            }
                        },
                        Err(e) => {
                            eprintln!(
                                "[webrtc:turn-relay] failed to bind 127.0.0.1:0 for {}:{}: {}",
                                endpoint.host, endpoint.port, e
                            );
                            continue;
                        }
                    }
                };

                let local_url = format!("turn:127.0.0.1:{}?transport=tcp", local_port);
                if seen_urls.insert(local_url.clone()) {
                    rewritten.push(local_url);
                }
            }

            server.urls = rewritten;
        }

        Self { shutdown_tx, tasks }
    }

    pub fn shutdown(&mut self) {
        let _ = self.shutdown_tx.send(true);
        for task in self.tasks.drain(..) {
            task.abort();
        }
    }
}

impl Drop for TurnRelayGroup {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn spawn_relay_listener(
    listener: TcpListener,
    endpoint: TurnEndpoint,
    proxy_cfg: ProxyConfig,
    mut shutdown_rx: watch::Receiver<bool>,
) -> JoinHandle<()> {
    tokio::spawn(async move {
        loop {
            tokio::select! {
                changed = shutdown_rx.changed() => {
                    if changed.is_err() || *shutdown_rx.borrow() {
                        break;
                    }
                }
                accepted = listener.accept() => {
                    let Ok((mut local_stream, _)) = accepted else {
                        break;
                    };
                    let ep = endpoint.clone();
                    let proxy = proxy_cfg.clone();
                    let mut conn_shutdown = shutdown_rx.clone();
                    tokio::spawn(async move {
                        let _ = local_stream.set_nodelay(true);
                        if ep.use_tls {
                            match MobileTransport::connect_tls_with_proxy(
                                &ep.host,
                                ep.port,
                                true,
                                None,
                                Some(&proxy),
                            ).await {
                                Ok(transport) => {
                                    let mut remote_stream = transport.into_stream();
                                    tokio::select! {
                                        _ = copy_bidirectional(&mut local_stream, &mut remote_stream) => {}
                                        _ = conn_shutdown.changed() => {}
                                    }
                                }
                                Err(e) => {
                                    eprintln!("[webrtc:turn-relay] TLS proxy connect to {}:{} failed: {}", ep.host, ep.port, e);
                                }
                            }
                        } else {
                            match open_proxied_stream(Some(&proxy), &ep.host, ep.port).await {
                                Ok(mut remote_stream) => {
                                    let _ = remote_stream.set_nodelay(true);
                                    tokio::select! {
                                        _ = copy_bidirectional(&mut local_stream, &mut remote_stream) => {}
                                        _ = conn_shutdown.changed() => {}
                                    }
                                }
                                Err(e) => {
                                    eprintln!("[webrtc:turn-relay] TCP proxy connect to {}:{} failed: {}", ep.host, ep.port, e);
                                }
                            }
                        }
                    });
                }
            }
        }
    })
}

#[tauri::command]
pub async fn turn_relay_start(
    mut ice_servers: Vec<RelayIceServer>,
) -> Result<TurnRelayStartResult, String> {
    let (_, proxy_cfg) = crate::proxy_manager::active_calls_proxy_state();
    let Some(cfg) = proxy_cfg else {
        return Ok(TurnRelayStartResult {
            id: None,
            ice_servers,
            relay_only: false,
        });
    };
    if cfg.protocol == ProxyProtocol::Direct || cfg.bypasses_all() {
        return Ok(TurnRelayStartResult {
            id: None,
            ice_servers,
            relay_only: false,
        });
    }

    let relay = TurnRelayGroup::start(&mut ice_servers, &cfg).await;
    let filtered: Vec<RelayIceServer> = ice_servers
        .into_iter()
        .filter(|s| !s.urls.is_empty())
        .collect();
    let id = NEXT_RELAY_ID.fetch_add(1, Ordering::SeqCst);
    relays().lock().await.insert(id, relay);
    Ok(TurnRelayStartResult {
        id: Some(id),
        ice_servers: filtered,
        relay_only: true,
    })
}

#[tauri::command]
pub async fn turn_relay_stop(id: u32) -> Result<(), String> {
    if let Some(mut relay) = relays().lock().await.remove(&id) {
        relay.shutdown();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use rumax::transport::proxy::ProxyProtocol;
    use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};

    #[test]
    fn parses_turn_and_turns_urls() {
        assert_eq!(
            parse_turn_url("turn:turn.example.com:3478?transport=udp"),
            Some(TurnEndpoint {
                use_tls: false,
                host: "turn.example.com".into(),
                port: 3478,
            })
        );
        assert_eq!(
            parse_turn_url("turns:turn.example.com?transport=tcp"),
            Some(TurnEndpoint {
                use_tls: true,
                host: "turn.example.com".into(),
                port: 5349,
            })
        );
        assert_eq!(parse_turn_url("stun:stun.example.com:3478"), None);
    }

    #[tokio::test]
    async fn turn_relay_forwards_tcp_through_real_http_connect_proxy() {
        let echo_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let echo_port = echo_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            if let Ok((mut sock, _)) = echo_listener.accept().await {
                let mut buf = [0u8; 64];
                if let Ok(n) = sock.read(&mut buf).await {
                    let _ = sock.write_all(&buf[..n]).await;
                }
            }
        });

        let proxy_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let proxy_port = proxy_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            if let Ok((stream, _)) = proxy_listener.accept().await {
                let mut reader = BufReader::new(stream);
                let mut req_line = String::new();
                reader.read_line(&mut req_line).await.unwrap();
                let target = req_line.split_whitespace().nth(1).unwrap().to_string();
                loop {
                    let mut line = String::new();
                    reader.read_line(&mut line).await.unwrap();
                    if line == "\r\n" || line.is_empty() {
                        break;
                    }
                }
                let mut client_stream = reader.into_inner();
                let mut target_stream = tokio::net::TcpStream::connect(&target).await.unwrap();
                client_stream
                    .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                    .await
                    .unwrap();
                let _ = copy_bidirectional(&mut client_stream, &mut target_stream).await;
            }
        });

        let proxy_cfg = ProxyConfig {
            protocol: ProxyProtocol::HttpConnect,
            host: "127.0.0.1".into(),
            port: proxy_port,
            username: None,
            password: None,
            bypass_hosts: vec![],
        };
        let mut servers = vec![RelayIceServer {
            urls: vec![
                format!("turn:127.0.0.1:{}?transport=udp", echo_port),
                format!("turn:127.0.0.1:{}?transport=tcp", echo_port),
            ],
            username: Some("u".into()),
            credential: Some("p".into()),
        }];

        let mut relay = TurnRelayGroup::start(&mut servers, &proxy_cfg).await;
        assert_eq!(servers[0].urls.len(), 1);
        let rewritten = servers[0].urls[0].clone();
        let local_port: u16 = rewritten
            .strip_prefix("turn:127.0.0.1:")
            .unwrap()
            .strip_suffix("?transport=tcp")
            .unwrap()
            .parse()
            .unwrap();

        let mut client = tokio::net::TcpStream::connect(("127.0.0.1", local_port))
            .await
            .unwrap();
        client.write_all(b"turn-ping").await.unwrap();
        let mut resp = [0u8; 9];
        client.read_exact(&mut resp).await.unwrap();
        assert_eq!(&resp, b"turn-ping");

        relay.shutdown();
    }
}
