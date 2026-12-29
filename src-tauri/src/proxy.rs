use crate::db::Database;
use crate::models::ProxyStatus;
use crate::parser::{merge_ac_incremental, parse_ac_response};
use anyhow::{anyhow, Context, Result};
use chrono::Local;
use flate2::read::{GzDecoder, ZlibDecoder};
use rcgen::{BasicConstraints, CertificateParams, DnType, IsCa, KeyPair};
use rustls::pki_types::{CertificateDer, PrivateKeyDer, ServerName};
use rustls::ServerConfig;
use std::collections::{HashMap, VecDeque};
use std::io::Read;
use std::net::IpAddr;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;
use tokio_rustls::{TlsAcceptor, TlsConnector};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const IDLE_READ_TIMEOUT: Duration = Duration::from_secs(120);
const MIN_AC_BODY_LEN: usize = 64;

struct CaIdentity {
    cert_pem: String,
    cert_der: Vec<u8>,
    key_pem: String,
    cert_path: PathBuf,
}

#[derive(Clone)]
struct ProxyLogger {
    logs: Arc<Mutex<VecDeque<String>>>,
    app: Option<AppHandle>,
}

impl ProxyLogger {
    fn new(logs: Arc<Mutex<VecDeque<String>>>, app: Option<AppHandle>) -> Self {
        Self { logs, app }
    }

    fn log(&self, msg: impl AsRef<str>) {
        let line = format!("[{}] {}", Local::now().format("%H:%M:%S"), msg.as_ref());
        let snapshot: Vec<String> = {
            let mut guard = self.logs.lock().unwrap();
            guard.push_back(line);
            while guard.len() > 30 {
                guard.pop_front();
            }
            guard.iter().cloned().collect()
        };
        if let Some(app) = &self.app {
            let _ = app.emit("proxy-logs", &snapshot);
        }
    }
}

#[derive(Clone)]
struct ProxyContext {
    ca: Arc<CaIdentity>,
    cert_cache: Arc<Mutex<HashMap<String, Arc<ServerConfig>>>>,
    tls_client_cfg: Arc<rustls::ClientConfig>,
    db: Arc<Database>,
    app: AppHandle,
    captured_count: Arc<AtomicU32>,
    last_capture_at: Arc<Mutex<Option<String>>>,
    tls_failed: Arc<AtomicBool>,
    import_lock: Arc<Mutex<()>>,
    logger: ProxyLogger,
}

pub struct ProxyManager {
    running: Arc<AtomicBool>,
    port: Mutex<u16>,
    cert_path: Mutex<PathBuf>,
    captured_count: Arc<AtomicU32>,
    last_capture_at: Arc<Mutex<Option<String>>>,
    tls_handshake_failed: Arc<AtomicBool>,
    logs: Arc<Mutex<VecDeque<String>>>,
    shutdown_tx: Mutex<Option<oneshot::Sender<()>>>,
    cert_cache: Arc<Mutex<HashMap<String, Arc<ServerConfig>>>>,
    cached_ca_der: Mutex<Vec<u8>>,
    import_lock: Arc<Mutex<()>>,
}

impl ProxyManager {
    pub fn new(app_data_dir: PathBuf) -> Self {
        let cert_path = app_data_dir.join("certs").join("fgo-bond-tool-ca.crt");
        Self {
            running: Arc::new(AtomicBool::new(false)),
            port: Mutex::new(8888),
            cert_path: Mutex::new(cert_path),
            captured_count: Arc::new(AtomicU32::new(0)),
            last_capture_at: Arc::new(Mutex::new(None)),
            tls_handshake_failed: Arc::new(AtomicBool::new(false)),
            logs: Arc::new(Mutex::new(VecDeque::new())),
            shutdown_tx: Mutex::new(None),
            cert_cache: Arc::new(Mutex::new(HashMap::new())),
            cached_ca_der: Mutex::new(Vec::new()),
            import_lock: Arc::new(Mutex::new(())),
        }
    }

    pub fn ensure_ca(&self, app_data_dir: &PathBuf) -> Result<PathBuf> {
        let ca = load_or_create_ca(app_data_dir)?;
        *self.cert_path.lock().unwrap() = ca.cert_path.clone();
        Ok(ca.cert_path)
    }

    pub fn status(&self) -> ProxyStatus {
        let lan_ip = pick_best_lan_ip();
        let logs = self.logs.lock().unwrap().iter().cloned().collect();
        ProxyStatus {
            running: self.running.load(Ordering::SeqCst),
            lan_ip,
            port: *self.port.lock().unwrap(),
            cert_path: self.cert_path.lock().unwrap().to_string_lossy().to_string(),
            captured_count: self.captured_count.load(Ordering::SeqCst),
            last_capture_at: self.last_capture_at.lock().unwrap().clone(),
            tls_handshake_failed: self.tls_handshake_failed.load(Ordering::SeqCst),
            logs,
            restore_warnings: Vec::new(),
            managed_devices: Vec::new(),
        }
    }

    pub fn stop(&self) {
        if let Some(tx) = self.shutdown_tx.lock().unwrap().take() {
            let _ = tx.send(());
        }
        self.running.store(false, Ordering::SeqCst);
    }

    pub fn start(
        &self,
        port: u16,
        app_data_dir: PathBuf,
        db: Arc<Database>,
        app: AppHandle,
    ) -> Result<ProxyStatus> {
        self.stop();

        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();
        let ca = Arc::new(load_or_create_ca(&app_data_dir)?);
        {
            let mut prev_ca = self.cached_ca_der.lock().unwrap();
            if *prev_ca != ca.cert_der {
                self.cert_cache.lock().unwrap().clear();
                *prev_ca = ca.cert_der.clone();
            }
        }
        *self.cert_path.lock().unwrap() = ca.cert_path.clone();
        *self.port.lock().unwrap() = port;

        let mut root_store = rustls::RootCertStore::empty();
        root_store.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
        #[allow(deprecated)]
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let tls_client_cfg = Arc::new(
            rustls::ClientConfig::builder_with_provider(provider)
                .with_safe_default_protocol_versions()?
                .with_root_certificates(root_store)
                .with_no_client_auth(),
        );

        let logger = ProxyLogger::new(self.logs.clone(), Some(app.clone()));

        // Synchronously bind TCP port BEFORE reporting success so port conflicts fail immediately!
        let addr = format!("0.0.0.0:{}", port);
        let std_listener = std::net::TcpListener::bind(&addr).map_err(|e| {
            let msg = format!("绑定端口 {} 失败（可能已被其他程序占用）: {}", port, e);
            logger.log(msg.clone());
            anyhow!(msg)
        })?;
        std_listener
            .set_nonblocking(true)
            .context("设置非阻塞监听套接字失败")?;

        let (tx, mut rx) = oneshot::channel::<()>();
        *self.shutdown_tx.lock().unwrap() = Some(tx);

        let running = self.running.clone();
        self.tls_handshake_failed.store(false, Ordering::SeqCst);
        running.store(true, Ordering::SeqCst);
        logger.log(format!("代理已监听 0.0.0.0:{}，等待设备连接...", port));

        let ctx = ProxyContext {
            ca,
            cert_cache: self.cert_cache.clone(),
            tls_client_cfg,
            db,
            app,
            captured_count: self.captured_count.clone(),
            last_capture_at: self.last_capture_at.clone(),
            tls_failed: self.tls_handshake_failed.clone(),
            import_lock: self.import_lock.clone(),
            logger: logger.clone(),
        };

        tauri::async_runtime::spawn(async move {
            let listener = match TcpListener::from_std(std_listener) {
                Ok(l) => l,
                Err(e) => {
                    logger.log(format!("初始化异步监听失败: {}", e));
                    running.store(false, Ordering::SeqCst);
                    return;
                }
            };

            loop {
                tokio::select! {
                    _ = &mut rx => {
                        logger.log("代理已停止");
                        break;
                    }
                    accept_res = listener.accept() => {
                        if let Ok((stream, peer)) = accept_res {
                            let ctx_c = ctx.clone();
                            tokio::spawn(async move {
                                let log_c = ctx_c.logger.clone();
                                if let Err(e) = handle_client(stream, peer.ip().to_string(), ctx_c).await {
                                    let msg = e.to_string();
                                    if !msg.contains("unexpected eof") && !msg.contains("connection reset") {
                                        log_c.log(format!("连接处理异常: {}", msg));
                                    }
                                }
                            });
                        }
                    }
                }
            }
            running.store(false, Ordering::SeqCst);
        });

        Ok(self.status())
    }
}

/// Pick real LAN IPv4 address, avoiding Clash/VPN TUN 198.18.x.x and loopback/link-local.
fn pick_best_lan_ip() -> String {
    if let Ok(ifaces) = local_ip_address::list_afinet_netifas() {
        let mut candidates: Vec<(i32, String)> = Vec::new();
        for (name, ip) in ifaces {
            if let IpAddr::V4(v4) = ip {
                let oct = v4.octets();
                if v4.is_loopback() || v4.is_link_local() {
                    continue;
                }
                // Skip Clash/Mihomo fake-ip / TUN range 198.18.0.0/15
                if oct[0] == 198 && (oct[1] == 18 || oct[1] == 19) {
                    continue;
                }
                let lname = name.to_lowercase();
                let mut score = 50;
                if lname.contains("wlan") || lname.contains("wi-fi") || lname.contains("ethernet") || lname.contains("以太网") {
                    score -= 20;
                }
                if lname.contains("vethernet") || lname.contains("vmware") || lname.contains("virtual") || lname.contains("meta") || lname.contains("clash") {
                    score += 30;
                }
                if oct[0] == 192 && oct[1] == 168 {
                    score -= 10;
                } else if oct[0] == 10 {
                    score -= 5;
                }
                candidates.push((score, v4.to_string()));
            }
        }
        candidates.sort_by_key(|(s, _)| *s);
        if let Some((_, best)) = candidates.first() {
            return best.clone();
        }
    }
    local_ip_address::local_ip()
        .map(|ip| ip.to_string())
        .unwrap_or_else(|_| "127.0.0.1".to_string())
}

fn load_or_create_ca(app_data_dir: &PathBuf) -> Result<CaIdentity> {
    let dir = app_data_dir.join("certs");
    std::fs::create_dir_all(&dir)?;
    let cert_path = dir.join("fgo-bond-tool-ca.crt");
    let key_path = dir.join("fgo-bond-tool-ca.key");

    if cert_path.exists() && key_path.exists() {
        let cert_pem = std::fs::read_to_string(&cert_path)?;
        let key_pem = std::fs::read_to_string(&key_path)?;
        let mut reader = std::io::BufReader::new(cert_pem.as_bytes());
        let certs: Vec<CertificateDer<'static>> = rustls_pemfile::certs(&mut reader)
            .filter_map(|r| r.ok())
            .collect();
        if let Some(first) = certs.first() {
            return Ok(CaIdentity {
                cert_pem,
                cert_der: first.as_ref().to_vec(),
                key_pem,
                cert_path,
            });
        }
    }

    let mut params = CertificateParams::default();
    params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
    params
        .distinguished_name
        .push(DnType::CommonName, "FGO Bond Tool Local Read-Only CA");
    params
        .distinguished_name
        .push(DnType::OrganizationName, "FGO Bond Tool (Local Only)");

    let key_pair = KeyPair::generate()?;
    let cert = params.self_signed(&key_pair)?;
    let cert_pem = cert.pem();
    let cert_der = cert.der().to_vec();
    let key_pem = key_pair.serialize_pem();

    std::fs::write(&cert_path, &cert_pem)?;
    std::fs::write(&key_path, &key_pem)?;

    Ok(CaIdentity {
        cert_pem,
        cert_der,
        key_pem,
        cert_path,
    })
}

fn is_fgo_game_host(host: &str) -> bool {
    let h = host.to_lowercase();
    // Match all Bilibili FGO load-balanced ac.php game API hosts (without touching SDK/log hosts like line1-log.biligame.net)
    (h.starts_with("gameinfo") && h.ends_with(".biligame.net"))
        || (h.contains("bili-fate") && h.ends_with(".bilibiligame.net"))
        || (h.contains("game-box-api") && h.ends_with(".biligame.com"))
        || h.contains("game.fate-go.jp")
        || h.contains("game.fate-go.us")
}

fn build_leaf_server_config(ca: &CaIdentity, host: &str) -> Result<Arc<ServerConfig>> {
    let ca_key = KeyPair::from_pem(&ca.key_pem)?;
    let ca_params = CertificateParams::from_ca_cert_pem(&ca.cert_pem)?;
    let ca_cert = ca_params.self_signed(&ca_key)?;

    // CertificateParams::new already adds `host` as DNS SAN
    let mut leaf_params = CertificateParams::new(vec![host.to_string()])?;
    leaf_params
        .distinguished_name
        .push(DnType::CommonName, host);

    let leaf_key = KeyPair::generate()?;
    let leaf_cert = leaf_params.signed_by(&leaf_key, &ca_cert, &ca_key)?;

    let cert_chain: Vec<CertificateDer<'static>> = vec![
        leaf_cert.der().clone(),
        CertificateDer::from(ca.cert_der.clone()),
    ];
    let key_der = PrivateKeyDer::try_from(leaf_key.serialize_der())
        .map_err(|e| anyhow!("私钥编码失败: {}", e))?;

    #[allow(deprecated)]
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let mut cfg = ServerConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()?
        .with_no_client_auth()
        .with_single_cert(cert_chain, key_der)?;
    cfg.alpn_protocols = vec![b"http/1.1".to_vec()];
    Ok(Arc::new(cfg))
}

fn get_or_build_leaf_server_config(
    ca: &CaIdentity,
    host: &str,
    cert_cache: &Mutex<HashMap<String, Arc<ServerConfig>>>,
) -> Result<Arc<ServerConfig>> {
    let key = host.to_ascii_lowercase();
    if let Some(cached) = cert_cache.lock().unwrap().get(&key) {
        return Ok(Arc::clone(cached));
    }
    let built = build_leaf_server_config(ca, host)?;
    let mut guard = cert_cache.lock().unwrap();
    Ok(Arc::clone(guard.entry(key).or_insert(built)))
}

async fn connect_with_timeout(host: &str, port: u16) -> Result<TcpStream> {
    match tokio::time::timeout(CONNECT_TIMEOUT, TcpStream::connect((host, port))).await {
        Ok(Ok(stream)) => Ok(stream),
        Ok(Err(e)) => Err(anyhow!("TCP 连接失败: {}", e)),
        Err(_) => Err(anyhow!("连接超时 ({}s)", CONNECT_TIMEOUT.as_secs())),
    }
}

async fn handle_client(mut client: TcpStream, peer_ip: String, ctx: ProxyContext) -> Result<()> {
    let mut client_buf = Vec::with_capacity(8192);
    // Peek/read first HTTP request head (or full plain-HTTP request)
    let Some((first_raw, first_head, _)) =
        read_one_http_message(&mut client, &mut client_buf, false).await?
    else {
        return Ok(());
    };
    let first_line = first_head.lines().next().unwrap_or("");
    let mut parts = first_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let target = parts.next().unwrap_or("");

    if method.eq_ignore_ascii_case("CONNECT") {
        let (host, port) = match target.rsplit_once(':') {
            Some((h, p)) => (h.to_string(), p.parse::<u16>().unwrap_or(443)),
            None => (target.to_string(), 443),
        };

        client
            .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
            .await?;

        if !is_fgo_game_host(&host) {
            let mut upstream = connect_with_timeout(&host, port).await?;
            let _ = tokio::io::copy_bidirectional(&mut client, &mut upstream).await;
            return Ok(());
        }

        ctx.logger
            .log(format!("收到 FGO HTTPS 连接: {} (来自 {})", host, peer_ip));

        let server_cfg = get_or_build_leaf_server_config(&ctx.ca, &host, &ctx.cert_cache)?;
        let acceptor = TlsAcceptor::from(server_cfg);
        let mut tls_client = match tokio::time::timeout(CONNECT_TIMEOUT, acceptor.accept(client)).await {
            Ok(Ok(s)) => {
                if ctx.tls_failed.swap(false, Ordering::SeqCst) {
                    let _ = ctx.app.emit("proxy-tls-failed", false);
                }
                s
            }
            Ok(Err(e)) => {
                ctx.tls_failed.store(true, Ordering::SeqCst);
                let _ = ctx.app.emit("proxy-tls-failed", true);
                ctx.logger.log(format!(
                    "HTTPS 握手失败 ({}): {} —— 需要信任根证书",
                    host, e
                ));
                return Ok(());
            }
            Err(_) => {
                ctx.logger.log(format!(
                    "HTTPS 客户端握手超时 ({}, {}s)",
                    host,
                    CONNECT_TIMEOUT.as_secs()
                ));
                return Ok(());
            }
        };

        let upstream_tcp = match connect_with_timeout(&host, port).await {
            Ok(s) => s,
            Err(e) => {
                let msg = format!("连接 FGO 服务器 {}:{} 失败: {}", host, port, e);
                ctx.logger.log(&msg);
                let _ = ctx.app.emit("proxy-error", &msg);
                return Ok(());
            }
        };
        let connector = TlsConnector::from(ctx.tls_client_cfg.clone());
        let server_name = ServerName::try_from(host.clone())?;
        let mut tls_upstream = match tokio::time::timeout(
            CONNECT_TIMEOUT,
            connector.connect(server_name, upstream_tcp),
        )
        .await
        {
            Ok(Ok(s)) => s,
            Ok(Err(e)) => {
                let msg = format!("连接 FGO 服务器 {}:{} TLS 握手失败: {}", host, port, e);
                ctx.logger.log(&msg);
                let _ = ctx.app.emit("proxy-error", &msg);
                return Ok(());
            }
            Err(_) => {
                let msg = format!(
                    "连接 FGO 服务器 {}:{} TLS 握手超时 ({}s)",
                    host,
                    port,
                    CONNECT_TIMEOUT.as_secs()
                );
                ctx.logger.log(&msg);
                let _ = ctx.app.emit("proxy-error", &msg);
                return Ok(());
            }
        };

        relay_and_inspect_http(
            &mut tls_client,
            &mut tls_upstream,
            Vec::new(),
            Vec::new(),
            &host,
            ctx,
        )
        .await?;
    } else {
        // Plain HTTP proxy request
        let host_val = first_head
            .lines()
            .find(|l| l.to_ascii_lowercase().starts_with("host:"))
            .map(|l| l[5..].trim().to_string())
            .unwrap_or_default();
        if host_val.is_empty() {
            return Ok(());
        }
        let (host, port) = match host_val.rsplit_once(':') {
            Some((h, p)) => (h.to_string(), p.parse::<u16>().unwrap_or(80)),
            None => (host_val, 80),
        };

        let is_fgo = is_fgo_game_host(&host);
        let mut upstream = match connect_with_timeout(&host, port).await {
            Ok(s) => s,
            Err(e) => {
                if is_fgo {
                    let msg = format!("连接 FGO 服务器 {}:{} 失败: {}", host, port, e);
                    ctx.logger.log(&msg);
                    let _ = ctx.app.emit("proxy-error", &msg);
                    return Ok(());
                }
                return Err(e);
            }
        };

        if !is_fgo {
            upstream.write_all(&first_raw).await?;
            if !client_buf.is_empty() {
                upstream.write_all(&client_buf).await?;
            }
            let _ = tokio::io::copy_bidirectional(&mut client, &mut upstream).await;
            return Ok(());
        }

        let is_ac_php = first_line.to_ascii_lowercase().contains("ac.php");
        if is_ac_php {
            ctx.logger
                .log(format!("收到 FGO HTTP 请求: {} (来自 {})", first_line, peer_ip));
        }

        // Forward first request and inspect its response
        upstream.write_all(&first_raw).await?;
        upstream.flush().await?;

        let mut upstream_buf = Vec::with_capacity(8192);
        if let Some((resp_raw, resp_head, resp_body)) =
            read_one_http_message(&mut upstream, &mut upstream_buf, true).await?
        {
            client.write_all(&resp_raw).await?;
            client.flush().await?;
            if is_ac_php || resp_body.len() > 200_000 {
                spawn_import_ac_body(host.clone(), resp_head, resp_body, ctx.clone());
            }
        }

        // Continue relaying subsequent keep-alive HTTP requests on this connection
        relay_and_inspect_http(
            &mut client,
            &mut upstream,
            client_buf,
            upstream_buf,
            &host,
            ctx,
        )
        .await?;
    }
    Ok(())
}

async fn read_one_http_message<S>(
    stream: &mut S,
    read_buf: &mut Vec<u8>,
    read_until_eof_if_no_len: bool,
) -> Result<Option<(Vec<u8>, String, Vec<u8>)>>
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
{
    let mut tmp = [0u8; 8192];
    let header_end = loop {
        if let Some(pos) = read_buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break pos + 4;
        }
        if read_buf.len() > 65536 {
            return Err(anyhow!("HTTP header too large"));
        }
        match tokio::time::timeout(IDLE_READ_TIMEOUT, stream.read(&mut tmp)).await {
            Ok(Ok(0)) => return Ok(None),
            Ok(Ok(n)) => read_buf.extend_from_slice(&tmp[..n]),
            Ok(Err(e)) => return Err(e.into()),
            Err(_) => {
                if read_buf.is_empty() {
                    return Ok(None);
                }
                return Err(anyhow!(
                    "读取 HTTP 头部超时 ({}s)",
                    IDLE_READ_TIMEOUT.as_secs()
                ));
            }
        }
    };

    let header_str = String::from_utf8_lossy(&read_buf[..header_end]).to_string();
    let mut content_length: Option<usize> = None;
    let mut is_chunked = false;
    let mut expect_100 = false;

    for line in header_str.lines().skip(1) {
        let lower = line.to_ascii_lowercase();
        if let Some(v) = lower.strip_prefix("content-length:") {
            content_length = v.trim().parse::<usize>().ok();
        } else if lower.starts_with("transfer-encoding:") && lower.contains("chunked") {
            is_chunked = true;
        } else if lower.starts_with("expect:") && lower.contains("100-continue") {
            expect_100 = true;
        }
    }

    // Bodyless HTTP responses (1xx / 204 / 304) never read until EOF
    if read_until_eof_if_no_len && content_length.is_none() && !is_chunked {
        if let Some(status_code) = header_str
            .lines()
            .next()
            .and_then(|l| l.split_whitespace().nth(1))
            .and_then(|s| s.parse::<u16>().ok())
        {
            if matches!(status_code, 100..=199 | 204 | 304) {
                content_length = Some(0);
            }
        }
    }

    // Handle HTTP/1.1 `Expect: 100-continue` (Unity/Android POST requests wait for 100 Continue before sending body!)
    if expect_100 && !read_until_eof_if_no_len {
        if let Some(cl) = content_length {
            if read_buf.len() < header_end + cl {
                stream.write_all(b"HTTP/1.1 100 Continue\r\n\r\n").await?;
                stream.flush().await?;
            }
        }
    }

    // Read full Content-Length body first (after sending 100 Continue if requested)
    if let Some(cl) = content_length {
        let msg_end = header_end + cl;
        while read_buf.len() < msg_end {
            match tokio::time::timeout(IDLE_READ_TIMEOUT, stream.read(&mut tmp)).await {
                Ok(Ok(0)) => break,
                Ok(Ok(n)) => read_buf.extend_from_slice(&tmp[..n]),
                Ok(Err(e)) => return Err(e.into()),
                Err(_) => {
                    return Err(anyhow!(
                        "读取 HTTP 响应体超时 ({}s)",
                        IDLE_READ_TIMEOUT.as_secs()
                    ))
                }
            }
        }
        let actual_end = read_buf.len().min(msg_end);
        let mut raw: Vec<u8> = read_buf.drain(..actual_end).collect();
        let body = raw[header_end..].to_vec();

        // Strip `Expect: 100-continue` before forwarding to upstream so upstream won't send an extra 100 response
        if expect_100 && !read_until_eof_if_no_len {
            let filtered_head: String = header_str
                .split("\r\n")
                .filter(|l| !l.to_ascii_lowercase().starts_with("expect:"))
                .collect::<Vec<_>>()
                .join("\r\n");
            let mut rebuilt = filtered_head.into_bytes();
            rebuilt.extend_from_slice(&body);
            raw = rebuilt;
        }
        Ok(Some((raw, header_str, body)))
    } else if is_chunked {
        let chunk_consumed = loop {
            if let Some(end_offset) = chunked_end_offset(&read_buf[header_end..]) {
                break Some(end_offset);
            }
            if read_buf.len() > 40 * 1024 * 1024 {
                break None;
            }
            match tokio::time::timeout(IDLE_READ_TIMEOUT, stream.read(&mut tmp)).await {
                Ok(Ok(0)) => break None,
                Ok(Ok(n)) => read_buf.extend_from_slice(&tmp[..n]),
                Ok(Err(e)) => return Err(e.into()),
                Err(_) => {
                    return Err(anyhow!(
                        "读取 HTTP Chunked 响应体超时 ({}s)",
                        IDLE_READ_TIMEOUT.as_secs()
                    ))
                }
            }
        };
        let msg_end = chunk_consumed
            .map(|c| header_end + c)
            .unwrap_or_else(|| read_buf.len());
        let raw: Vec<u8> = read_buf.drain(..msg_end).collect();
        let decoded_body = decode_chunked(&raw[header_end..]);
        Ok(Some((raw, header_str, decoded_body)))
    } else if read_until_eof_if_no_len {
        loop {
            if read_buf.len() > 40 * 1024 * 1024 {
                break;
            }
            match tokio::time::timeout(IDLE_READ_TIMEOUT, stream.read(&mut tmp)).await {
                Ok(Ok(0)) => break,
                Ok(Ok(n)) => read_buf.extend_from_slice(&tmp[..n]),
                Ok(Err(e)) => return Err(e.into()),
                Err(_) => {
                    return Err(anyhow!(
                        "读取 HTTP 响应流超时 ({}s)",
                        IDLE_READ_TIMEOUT.as_secs()
                    ))
                }
            }
        }
        let raw: Vec<u8> = read_buf.drain(..).collect();
        let body = raw[header_end..].to_vec();
        Ok(Some((raw, header_str, body)))
    } else {
        // Request with neither Content-Length nor chunked encoding has an empty body;
        // drain only the header so any pipelined next request remains in read_buf.
        let raw: Vec<u8> = read_buf.drain(..header_end).collect();
        Ok(Some((raw, header_str, Vec::new())))
    }
}

/// Parse RFC 9112 chunked transfer framing and return total consumed byte length
/// (including the `0[;ext]\r\n` terminator chunk, optional trailer headers, and final `\r\n`)
/// once a complete chunked body is present.
fn chunked_end_offset(data: &[u8]) -> Option<usize> {
    let mut pos = 0;
    loop {
        let line_rel = data[pos..].windows(2).position(|w| w == b"\r\n")?;
        let size_line = std::str::from_utf8(&data[pos..pos + line_rel]).ok()?;
        let size_hex = size_line.split(';').next().unwrap_or("").trim();
        if size_hex.is_empty() {
            return None;
        }
        let size = usize::from_str_radix(size_hex, 16).ok()?;
        pos += line_rel + 2;

        if size == 0 {
            if data[pos..].starts_with(b"\r\n") {
                return Some(pos + 2);
            }
            let trailer_end_rel = data[pos..].windows(4).position(|w| w == b"\r\n\r\n")?;
            return Some(pos + trailer_end_rel + 4);
        }

        let chunk_end = pos.checked_add(size)?.checked_add(2)?;
        if chunk_end > data.len() {
            return None;
        }
        if &data[pos + size..chunk_end] != b"\r\n" {
            return None;
        }
        pos = chunk_end;
    }
}

#[allow(dead_code)]
fn is_chunked_complete(data: &[u8]) -> bool {
    chunked_end_offset(data).is_some()
}

fn decode_chunked(mut data: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    while let Some(pos) = data.windows(2).position(|w| w == b"\r\n") {
        let size_str = String::from_utf8_lossy(&data[..pos]);
        let size_hex = size_str.split(';').next().unwrap_or("").trim();
        let Ok(size) = usize::from_str_radix(size_hex, 16) else {
            break;
        };
        if size == 0 {
            break;
        }
        let start = pos + 2;
        if start + size > data.len() {
            out.extend_from_slice(&data[start..]);
            break;
        }
        out.extend_from_slice(&data[start..start + size]);
        data = &data[start + size..];
        if data.starts_with(b"\r\n") {
            data = &data[2..];
        }
    }
    out
}

fn spawn_import_ac_body(host: String, resp_head: String, resp_body: Vec<u8>, ctx: ProxyContext) {
    if resp_body.len() < MIN_AC_BODY_LEN {
        return;
    }
    tokio::task::spawn_blocking(move || {
        try_import_ac_body(&host, &resp_head, &resp_body, &ctx);
    });
}

fn try_import_ac_body(host: &str, resp_head: &str, resp_body: &[u8], ctx: &ProxyContext) {
    if resp_body.len() < MIN_AC_BODY_LEN {
        return;
    }
    let encoding = resp_head
        .lines()
        .find(|l| l.to_ascii_lowercase().starts_with("content-encoding:"))
        .map(|l| l[17..].trim().to_ascii_lowercase())
        .unwrap_or_default();

    let body_text = if encoding.contains("gzip") {
        let mut dec = GzDecoder::new(resp_body);
        let mut s = String::new();
        match dec.read_to_string(&mut s) {
            Ok(_) => Some(s),
            Err(e) => {
                if resp_body.len() > 100_000 {
                    ctx.logger
                        .log(format!("gzip 解压失败 ({} bytes): {}", resp_body.len(), e));
                }
                None
            }
        }
    } else if encoding.contains("deflate") {
        let mut dec = ZlibDecoder::new(resp_body);
        let mut s = String::new();
        if dec.read_to_string(&mut s).is_ok() {
            Some(s)
        } else {
            None
        }
    } else {
        match String::from_utf8(resp_body.to_vec()) {
            Ok(s) => Some(s),
            Err(_) => {
                if resp_body.len() > 100_000 {
                    ctx.logger.log(format!(
                        "响应非 UTF-8（encoding='{}', {} bytes）",
                        encoding,
                        resp_body.len()
                    ));
                }
                None
            }
        }
    };

    if let Some(text) = body_text {
        let label = format!("proxy:{}/ac.php", host);
        match parse_ac_response(&text, "proxy", &label) {
            Ok(parsed) => {
                let _guard = ctx.import_lock.lock().unwrap();
                match ctx.db.save_account_with_raw(&parsed, Some(&text)) {
                    Ok(saved) => {
                        ctx.captured_count.fetch_add(1, Ordering::SeqCst);
                        *ctx.last_capture_at.lock().unwrap() =
                            Some(Local::now().format("%H:%M:%S").to_string());
                        ctx.logger.log(format!(
                            "成功捕获并导入 ac.php！御主 {}，{} 张从者",
                            saved.user_info.name,
                            saved.owned_servants.len()
                        ));
                        let _ = ctx.app.emit("account-updated", &saved);
                        // Dedicated live proxy capture event so snapshot rollback never triggers proxy-stop prompt (R05)
                        let _ = ctx.app.emit("proxy-captured", &saved);
                    }
                    Err(e) => {
                        ctx.logger
                            .log(format!("保存全量抓包失败（已回滚）: {}", e));
                    }
                }
            }
            Err(full_err) => {
                let _guard = ctx.import_lock.lock().unwrap();
                if let Ok(Some(existing)) = ctx.db.load_account() {
                    match merge_ac_incremental(&existing, &text, &label) {
                        Ok(Some(merged)) => {
                            match ctx.db.save_incremental_account_with_raw(&merged, &text) {
                                Ok(saved) => {
                                    ctx.captured_count.fetch_add(1, Ordering::SeqCst);
                                    *ctx.last_capture_at.lock().unwrap() =
                                        Some(Local::now().format("%H:%M:%S").to_string());
                                    ctx.logger.log(format!(
                                        "实时增量同步成功 ({}): 御主 {}，{} 张从者",
                                        host,
                                        saved.user_info.name,
                                        saved.owned_servants.len()
                                    ));
                                    let _ = ctx.app.emit("account-updated", &saved);
                                    // Emit proxy-incremental (NOT proxy-captured) so farming isn't interrupted by stop-proxy prompt
                                    let _ = ctx.app.emit("proxy-incremental", &saved);
                                }
                                Err(e) => {
                                    ctx.logger
                                        .log(format!("增量同步保存失败（已回滚）: {}", e));
                                }
                            }
                            return;
                        }
                        Ok(None) => return,
                        Err(_) => {}
                    }
                }
                if resp_body.len() > 100_000 {
                    ctx.logger.log(format!(
                        "大型响应解析未命中登录包 ({} bytes, enc='{}'): {}",
                        resp_body.len(),
                        encoding,
                        full_err
                    ));
                }
            }
        }
    }
}

async fn relay_and_inspect_http<C, U>(
    client: &mut C,
    upstream: &mut U,
    mut client_buf: Vec<u8>,
    mut upstream_buf: Vec<u8>,
    host: &str,
    ctx: ProxyContext,
) -> Result<()>
where
    C: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
    U: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
{
    loop {
        let Some((req_raw, req_head, _)) =
            read_one_http_message(client, &mut client_buf, false).await?
        else {
            break;
        };
        let req_line = req_head.lines().next().unwrap_or("");
        let is_ac_php = req_line.to_ascii_lowercase().contains("ac.php");

        upstream.write_all(&req_raw).await?;
        upstream.flush().await?;

        let Some((resp_raw, resp_head, resp_body)) =
            read_one_http_message(upstream, &mut upstream_buf, true).await?
        else {
            break;
        };

        client.write_all(&resp_raw).await?;
        client.flush().await?;

        let enc = resp_head
            .lines()
            .find(|l| l.to_ascii_lowercase().starts_with("content-encoding:"))
            .map(|l| l[17..].trim())
            .unwrap_or("none");
        let status_line = resp_head.lines().next().unwrap_or("");
        ctx.logger.log(format!(
            "FGO 请求: {} -> {} ({} B, enc={})",
            req_line.split_whitespace().take(2).collect::<Vec<_>>().join(" "),
            status_line.split_whitespace().nth(1).unwrap_or("?"),
            resp_body.len(),
            enc
        ));

        if is_ac_php || resp_body.len() > 200_000 {
            spawn_import_ac_body(host.to_string(), resp_head, resp_body, ctx.clone());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::AsyncWriteExt;

    #[test]
    fn test_chunked_complete_and_decode_with_extensions_and_trailers() {
        // Basic empty terminator
        assert!(is_chunked_complete(b"0\r\n\r\n"));
        assert_eq!(decode_chunked(b"0\r\n\r\n"), b"");

        // Chunk extensions + trailers + trailing leftover bytes from next Keep-Alive message
        let stream_bytes = b"5;ext=1;foo=bar\r\nHello\r\n6;next=yes\r\n World\r\n0;last=true\r\nX-Checksum: deadbeef\r\nX-Extra: 42\r\n\r\nHTTP/1.1 200 OK\r\n";
        assert!(is_chunked_complete(stream_bytes));
        let end = chunked_end_offset(stream_bytes).expect("must find chunk end");
        assert_eq!(&stream_bytes[end..], b"HTTP/1.1 200 OK\r\n");
        assert_eq!(decode_chunked(&stream_bytes[..end]), b"Hello World");

        // Incomplete trailer (missing final CRLF) must NOT be marked complete
        assert!(!is_chunked_complete(b"5\r\nHello\r\n0;ext=1\r\nX-Trailer: 1\r\n"));

        // Payload containing "\r\n0\r\n\r\n" inside a larger chunk must NOT false-positive
        assert!(!is_chunked_complete(b"20\r\nabc\r\n0\r\n\r\n"));
    }

    #[tokio::test]
    async fn test_keep_alive_leftover_buffer_splits_two_messages() {
        // 1) Two back-to-back Content-Length responses delivered in a single TCP write
        let (mut writer, mut reader) = tokio::io::duplex(4096);
        let msg1 = b"HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nFIRST";
        let msg2 = b"HTTP/1.1 200 OK\r\nContent-Length: 6\r\n\r\nSECOND";
        let mut combined = Vec::new();
        combined.extend_from_slice(msg1);
        combined.extend_from_slice(msg2);
        writer.write_all(&combined).await.unwrap();
        writer.shutdown().await.unwrap();

        let mut buf = Vec::new();
        let (raw1, _head1, body1) = read_one_http_message(&mut reader, &mut buf, true)
            .await
            .unwrap()
            .expect("first message");
        assert_eq!(raw1, msg1);
        assert_eq!(body1, b"FIRST");
        assert_eq!(buf, msg2, "leftover bytes of second message must remain buffered");

        let (raw2, _head2, body2) = read_one_http_message(&mut reader, &mut buf, true)
            .await
            .unwrap()
            .expect("second message");
        assert_eq!(raw2, msg2);
        assert_eq!(body2, b"SECOND");
        assert!(buf.is_empty());

        // 2) Chunked response with extensions & trailers immediately followed by a Content-Length response
        let (mut writer2, mut reader2) = tokio::io::duplex(4096);
        let chunked_msg = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n4;a=1\r\nPING\r\n0;end=1\r\nX-T: ok\r\n\r\n";
        let cl_msg = b"HTTP/1.1 200 OK\r\nContent-Length: 4\r\n\r\nPONG";
        let mut combined2 = Vec::new();
        combined2.extend_from_slice(chunked_msg);
        combined2.extend_from_slice(cl_msg);
        writer2.write_all(&combined2).await.unwrap();
        writer2.shutdown().await.unwrap();

        let mut buf2 = Vec::new();
        let (c_raw, _, c_body) = read_one_http_message(&mut reader2, &mut buf2, true)
            .await
            .unwrap()
            .expect("chunked message");
        assert_eq!(c_raw, chunked_msg);
        assert_eq!(c_body, b"PING");
        assert_eq!(buf2, cl_msg);

        let (n_raw, _, n_body) = read_one_http_message(&mut reader2, &mut buf2, true)
            .await
            .unwrap()
            .expect("second message after chunked");
        assert_eq!(n_raw, cl_msg);
        assert_eq!(n_body, b"PONG");
        assert!(buf2.is_empty());
    }
}
