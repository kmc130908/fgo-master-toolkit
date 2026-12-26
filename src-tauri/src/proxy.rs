use crate::db::Database;
use crate::models::ProxyStatus;
use crate::parser::parse_ac_response;
use anyhow::{anyhow, Context, Result};
use chrono::Local;
use flate2::read::{GzDecoder, ZlibDecoder};
use rcgen::{BasicConstraints, CertificateParams, DnType, IsCa, KeyPair};
use rustls::pki_types::{CertificateDer, PrivateKeyDer, ServerName};
use rustls::ServerConfig;
use std::collections::VecDeque;
use std::io::Read;
use std::net::IpAddr;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;
use tokio_rustls::{TlsAcceptor, TlsConnector};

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

pub struct ProxyManager {
    running: Arc<AtomicBool>,
    port: Mutex<u16>,
    cert_path: Mutex<PathBuf>,
    captured_count: Arc<AtomicU32>,
    last_capture_at: Arc<Mutex<Option<String>>>,
    tls_handshake_failed: Arc<AtomicBool>,
    logs: Arc<Mutex<VecDeque<String>>>,
    shutdown_tx: Mutex<Option<oneshot::Sender<()>>>,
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
        *self.cert_path.lock().unwrap() = ca.cert_path.clone();
        *self.port.lock().unwrap() = port;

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
        let captured_count = self.captured_count.clone();
        let last_capture_at = self.last_capture_at.clone();
        let tls_failed = self.tls_handshake_failed.clone();

        tls_failed.store(false, Ordering::SeqCst);
        running.store(true, Ordering::SeqCst);
        logger.log(format!("代理已监听 0.0.0.0:{}，等待设备连接...", port));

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
                            let ca_c = ca.clone();
                            let db_c = db.clone();
                            let app_c = app.clone();
                            let cnt_c = captured_count.clone();
                            let last_c = last_capture_at.clone();
                            let tls_c = tls_failed.clone();
                            let log_c = logger.clone();
                            tokio::spawn(async move {
                                if let Err(e) = handle_client(stream, peer.ip().to_string(), ca_c, db_c, app_c, cnt_c, last_c, tls_c, log_c.clone()).await {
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

async fn handle_client(
    mut client: TcpStream,
    peer_ip: String,
    ca: Arc<CaIdentity>,
    db: Arc<Database>,
    app: AppHandle,
    captured_count: Arc<AtomicU32>,
    last_capture_at: Arc<Mutex<Option<String>>>,
    tls_failed: Arc<AtomicBool>,
    logger: ProxyLogger,
) -> Result<()> {
    // Peek/read first HTTP request head (or full plain-HTTP request)
    let Some((first_raw, first_head, _)) = read_one_http_message(&mut client, false).await? else {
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
            let mut upstream = TcpStream::connect((host.as_str(), port)).await?;
            let _ = tokio::io::copy_bidirectional(&mut client, &mut upstream).await;
            return Ok(());
        }

        logger.log(format!("收到 FGO HTTPS 连接: {} (来自 {})", host, peer_ip));

        let server_cfg = build_leaf_server_config(&ca, &host)?;
        let acceptor = TlsAcceptor::from(server_cfg);
        let mut tls_client = match acceptor.accept(client).await {
            Ok(s) => {
                if tls_failed.swap(false, Ordering::SeqCst) {
                    let _ = app.emit("proxy-tls-failed", false);
                }
                s
            }
            Err(e) => {
                tls_failed.store(true, Ordering::SeqCst);
                let _ = app.emit("proxy-tls-failed", true);
                logger.log(format!(
                    "HTTPS 握手失败 ({}): {} —— 需要信任根证书",
                    host, e
                ));
                return Ok(());
            }
        };

        let mut root_store = rustls::RootCertStore::empty();
        root_store.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
        #[allow(deprecated)]
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let client_cfg = rustls::ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()?
            .with_root_certificates(root_store)
            .with_no_client_auth();
        let connector = TlsConnector::from(Arc::new(client_cfg));
        let upstream_tcp = TcpStream::connect((host.as_str(), port)).await?;
        let server_name = ServerName::try_from(host.clone())?;
        let mut tls_upstream = connector.connect(server_name, upstream_tcp).await?;

        relay_and_inspect_http(
            &mut tls_client,
            &mut tls_upstream,
            &host,
            db,
            app,
            captured_count,
            last_capture_at,
            logger,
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

        let mut upstream = TcpStream::connect((host.as_str(), port)).await?;

        if !is_fgo_game_host(&host) {
            upstream.write_all(&first_raw).await?;
            let _ = tokio::io::copy_bidirectional(&mut client, &mut upstream).await;
            return Ok(());
        }

        let is_ac_php = first_line.contains("ac.php");
        if is_ac_php {
            logger.log(format!("收到 FGO HTTP 请求: {} (来自 {})", first_line, peer_ip));
        }

        // Forward first request and inspect its response
        upstream.write_all(&first_raw).await?;
        upstream.flush().await?;

        if let Some((resp_raw, resp_head, resp_body)) =
            read_one_http_message(&mut upstream, true).await?
        {
            client.write_all(&resp_raw).await?;
            client.flush().await?;
            if is_ac_php {
                try_import_ac_body(
                    &host,
                    &resp_head,
                    &resp_body,
                    &db,
                    &app,
                    &captured_count,
                    &last_capture_at,
                    &logger,
                );
            }
        }

        // Continue relaying subsequent keep-alive HTTP requests on this connection
        relay_and_inspect_http(
            &mut client,
            &mut upstream,
            &host,
            db,
            app,
            captured_count,
            last_capture_at,
            logger,
        )
        .await?;
    }
    Ok(())
}

async fn read_one_http_message<S>(
    stream: &mut S,
    read_until_eof_if_no_len: bool,
) -> Result<Option<(Vec<u8>, String, Vec<u8>)>>
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
{
    let mut raw = Vec::with_capacity(8192);
    let mut tmp = [0u8; 8192];
    let header_end;

    loop {
        let n = stream.read(&mut tmp).await?;
        if n == 0 {
            return Ok(None);
        }
        raw.extend_from_slice(&tmp[..n]);
        if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
            header_end = pos + 4;
            break;
        }
        if raw.len() > 65536 {
            return Err(anyhow!("HTTP header too large"));
        }
    }

    let header_str = String::from_utf8_lossy(&raw[..header_end]).to_string();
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

    // Handle HTTP/1.1 `Expect: 100-continue` (Unity/Android POST requests wait for 100 Continue before sending body!)
    if expect_100 && !read_until_eof_if_no_len {
        if let Some(cl) = content_length {
            if raw.len() < header_end + cl {
                stream.write_all(b"HTTP/1.1 100 Continue\r\n\r\n").await?;
                stream.flush().await?;
            }
        }
    }

    // Read full Content-Length body first (after sending 100 Continue if requested)
    if let Some(cl) = content_length {
        while raw.len() < header_end + cl {
            let n = stream.read(&mut tmp).await?;
            if n == 0 {
                break;
            }
            raw.extend_from_slice(&tmp[..n]);
        }
        // Strip `Expect: 100-continue` before forwarding to upstream so upstream won't send an extra 100 response
        if expect_100 && !read_until_eof_if_no_len {
            let filtered_head: String = header_str
                .split("\r\n")
                .filter(|l| !l.to_ascii_lowercase().starts_with("expect:"))
                .collect::<Vec<_>>()
                .join("\r\n");
            let mut rebuilt = filtered_head.into_bytes();
            rebuilt.extend_from_slice(&raw[header_end..]);
            raw = rebuilt;
        }
        let current_head_end = raw
            .windows(4)
            .position(|w| w == b"\r\n\r\n")
            .map(|p| p + 4)
            .unwrap_or(header_end);
        let body = raw[current_head_end..raw.len().min(current_head_end + cl)].to_vec();
        Ok(Some((raw, header_str, body)))
    } else if is_chunked {
        loop {
            if is_chunked_complete(&raw[header_end..]) {
                break;
            }
            let n = stream.read(&mut tmp).await?;
            if n == 0 {
                break;
            }
            raw.extend_from_slice(&tmp[..n]);
            if raw.len() > 40 * 1024 * 1024 {
                break;
            }
        }
        let decoded_body = decode_chunked(&raw[header_end..]);
        Ok(Some((raw, header_str, decoded_body)))
    } else if read_until_eof_if_no_len {
        loop {
            let n = stream.read(&mut tmp).await?;
            if n == 0 {
                break;
            }
            raw.extend_from_slice(&tmp[..n]);
            if raw.len() > 40 * 1024 * 1024 {
                break;
            }
        }
        let body = raw[header_end..].to_vec();
        Ok(Some((raw, header_str, body)))
    } else {
        let body = raw[header_end..].to_vec();
        Ok(Some((raw, header_str, body)))
    }
}

fn is_chunked_complete(data: &[u8]) -> bool {
    if data.ends_with(b"\r\n0\r\n\r\n") || data == b"0\r\n\r\n" {
        return true;
    }
    false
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
        data = &data[(start + size).min(data.len())..];
        if data.starts_with(b"\r\n") {
            data = &data[2..];
        }
    }
    out
}

fn try_import_ac_body(
    host: &str,
    resp_head: &str,
    resp_body: &[u8],
    db: &Arc<Database>,
    app: &AppHandle,
    captured_count: &Arc<AtomicU32>,
    last_capture_at: &Arc<Mutex<Option<String>>>,
    logger: &ProxyLogger,
) {
    if resp_body.len() < 1024 {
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
                    logger.log(format!("gzip 解压失败 ({} bytes): {}", resp_body.len(), e));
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
                    logger.log(format!(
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
                if db.save_account(&parsed).is_ok() {
                    captured_count.fetch_add(1, Ordering::SeqCst);
                    *last_capture_at.lock().unwrap() =
                        Some(Local::now().format("%H:%M:%S").to_string());
                    logger.log(format!(
                        "成功捕获并导入 ac.php！御主 {}，{} 张从者",
                        parsed.user_info.name,
                        parsed.owned_servants.len()
                    ));
                    let _ = app.emit("account-updated", &parsed);
                    // Dedicated live proxy capture event so snapshot rollback never triggers proxy-stop prompt (R05)
                    let _ = app.emit("proxy-captured", &parsed);
                }
            }
            Err(e) => {
                if resp_body.len() > 100_000 {
                    logger.log(format!(
                        "大型响应解析未命中登录包 ({} bytes, enc='{}'): {}",
                        resp_body.len(),
                        encoding,
                        e
                    ));
                }
            }
        }
    }
}

async fn relay_and_inspect_http<C, U>(
    client: &mut C,
    upstream: &mut U,
    host: &str,
    db: Arc<Database>,
    app: AppHandle,
    captured_count: Arc<AtomicU32>,
    last_capture_at: Arc<Mutex<Option<String>>>,
    logger: ProxyLogger,
) -> Result<()>
where
    C: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
    U: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
{
    loop {
        let Some((req_raw, req_head, _)) = read_one_http_message(client, false).await? else {
            break;
        };
        let req_line = req_head.lines().next().unwrap_or("");
        let is_ac_php = req_line.to_ascii_lowercase().contains("ac.php");

        upstream.write_all(&req_raw).await?;
        upstream.flush().await?;

        let Some((resp_raw, resp_head, resp_body)) = read_one_http_message(upstream, true).await?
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
        logger.log(format!(
            "FGO 请求: {} -> {} ({} B, enc={})",
            req_line.split_whitespace().take(2).collect::<Vec<_>>().join(" "),
            status_line.split_whitespace().nth(1).unwrap_or("?"),
            resp_body.len(),
            enc
        ));

        if is_ac_php || resp_body.len() > 200_000 {
            try_import_ac_body(
                host,
                &resp_head,
                &resp_body,
                &db,
                &app,
                &captured_count,
                &last_capture_at,
                &logger,
            );
        }
    }
    Ok(())
}
