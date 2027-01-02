use crate::db::Database;
use crate::models::ProxyStatus;
use crate::parser::{merge_ac_incremental, parse_ac_response};
use anyhow::{anyhow, Context, Result};
use chrono::{Datelike, Duration as ChronoDuration, Local, Utc};
use flate2::read::{GzDecoder, ZlibDecoder};
use rcgen::{
    date_time_ymd, BasicConstraints, CertificateParams, DnType, ExtendedKeyUsagePurpose, IsCa,
    KeyPair, KeyUsagePurpose,
};
use rustls::pki_types::{CertificateDer, PrivateKeyDer, ServerName};
use rustls::ServerConfig;
use std::collections::{HashMap, HashSet, VecDeque};
use std::io::Read;
use std::net::IpAddr;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;
use tokio_rustls::{TlsAcceptor, TlsConnector};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const UPSTREAM_PROXY_TIMEOUT: Duration = Duration::from_secs(3);
const UPSTREAM_PROXY_COOLDOWN_SECS: u64 = 15;
const IDLE_READ_TIMEOUT: Duration = Duration::from_secs(120);
const MIN_AC_BODY_LEN: usize = 64;
const MAX_HTTP_BODY_BYTES: usize = 40 * 1024 * 1024;
const SYS_PROXY_CACHE_TTL: Duration = Duration::from_secs(5);

static WINDOWS_SYS_PROXY_CACHE: OnceLock<Mutex<Option<(Instant, Option<(String, String)>)>>> =
    OnceLock::new();
static UPSTREAM_PROXY_COOLDOWN: OnceLock<Mutex<Option<(String, Instant)>>> = OnceLock::new();

/// Dedicated local-only health probe host answered directly by the proxy without dialing upstream.
pub const PROXY_PROBE_HOST: &str = "__fgo_bond_probe__.local";
pub const PROXY_PROBE_RESPONSE: &str = "FGO_BOND_PROXY_OK";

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
    local_port: u16,
    captured_count: Arc<AtomicU32>,
    last_capture_at: Arc<Mutex<Option<String>>>,
    tls_failed: Arc<AtomicBool>,
    import_lock: Arc<Mutex<()>>,
    seen_passthrough_hosts: Arc<Mutex<HashSet<String>>>,
    upstream_proxy_logged: Arc<AtomicBool>,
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

    pub fn is_running(&self) -> bool {
        self.running.load(Ordering::SeqCst)
    }

    pub fn current_port(&self) -> u16 {
        *self.port.lock().unwrap()
    }

    pub fn clear_tls_failed(&self, app: &AppHandle) {
        if self.tls_handshake_failed.swap(false, Ordering::SeqCst) {
            let _ = app.emit("proxy-tls-failed", false);
        }
    }

    pub fn log_external(&self, msg: impl AsRef<str>, app: &AppHandle) {
        let logger = ProxyLogger::new(self.logs.clone(), Some(app.clone()));
        logger.log(msg);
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
            local_port: port,
            captured_count: self.captured_count.clone(),
            last_capture_at: self.last_capture_at.clone(),
            tls_failed: self.tls_handshake_failed.clone(),
            import_lock: self.import_lock.clone(),
            seen_passthrough_hosts: Arc::new(Mutex::new(HashSet::new())),
            upstream_proxy_logged: Arc::new(AtomicBool::new(false)),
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
pub fn pick_best_lan_ip() -> String {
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

fn set_cert_validity_days(params: &mut CertificateParams, start_offset_days: i64, end_offset_days: i64) {
    let start = Utc::now() + ChronoDuration::days(start_offset_days);
    let end = Utc::now() + ChronoDuration::days(end_offset_days);
    params.not_before = date_time_ymd(start.year(), start.month() as u8, start.day() as u8);
    params.not_after = date_time_ymd(end.year(), end.month() as u8, end.day() as u8);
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
    set_cert_validity_days(&mut params, -1, 3650);
    params.key_usages = vec![
        KeyUsagePurpose::KeyCertSign,
        KeyUsagePurpose::CrlSign,
        KeyUsagePurpose::DigitalSignature,
    ];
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

fn host_matches_domain(host: &str, domain: &str) -> bool {
    host == domain
        || host
            .strip_suffix(domain)
            .map(|prefix| prefix.ends_with('.'))
            .unwrap_or(false)
}

/// Match FGO game API hosts across CN Official, CN Channel/Union, CN iOS, JP, US, and TW servers
/// (without intercepting unrelated Bilibili telemetry/logging/SDK/crash hosts).
pub fn is_fgo_game_host(host: &str) -> bool {
    let h = host.trim().to_ascii_lowercase();
    if h.contains("-log")
        || h.contains("log2")
        || h.contains("report")
        || h.contains("sdk")
        || h.contains("crash")
    {
        return false;
    }
    (h.starts_with("gameinfo") && h.ends_with(".biligame.net"))
        || (h.contains("fate") && (h.ends_with(".bilibiligame.net") || h.ends_with(".biligame.net")))
        || (h.contains("game-box-api") && h.ends_with(".biligame.com"))
        || host_matches_domain(&h, "game.fate-go.jp")
        || host_matches_domain(&h, "game.fate-go.us")
        || host_matches_domain(&h, "fate-go.com.tw")
        || (h.contains("fgo") && h.ends_with(".komoejoy.com"))
}

fn generate_leaf_cert_and_key(
    ca: &CaIdentity,
    host: &str,
) -> Result<(CertificateDer<'static>, PrivateKeyDer<'static>)> {
    let ca_key = KeyPair::from_pem(&ca.key_pem)?;
    let ca_params = CertificateParams::from_ca_cert_pem(&ca.cert_pem)?;
    let ca_cert = ca_params.self_signed(&ca_key)?;

    // CertificateParams::new already adds `host` as DNS SAN.
    // Use strict standards-compliant 365-day validity (<=397d) + ServerAuth EKU so Android 14/15 Conscrypt
    // and Apple iOS never reject the leaf certificate!
    let mut leaf_params = CertificateParams::new(vec![host.to_string()])?;
    leaf_params.is_ca = IsCa::NoCa;
    set_cert_validity_days(&mut leaf_params, -1, 365);
    leaf_params.key_usages = vec![
        KeyUsagePurpose::DigitalSignature,
        KeyUsagePurpose::KeyEncipherment,
    ];
    leaf_params.extended_key_usages = vec![ExtendedKeyUsagePurpose::ServerAuth];
    leaf_params
        .distinguished_name
        .push(DnType::CommonName, host);

    let leaf_key = KeyPair::generate()?;
    let leaf_cert = leaf_params.signed_by(&leaf_key, &ca_cert, &ca_key)?;
    let key_der = PrivateKeyDer::try_from(leaf_key.serialize_der())
        .map_err(|e| anyhow!("私钥编码失败: {}", e))?;
    Ok((leaf_cert.der().clone(), key_der))
}

fn build_leaf_server_config(ca: &CaIdentity, host: &str) -> Result<Arc<ServerConfig>> {
    let (leaf_der, key_der) = generate_leaf_cert_and_key(ca, host)?;
    let cert_chain: Vec<CertificateDer<'static>> =
        vec![leaf_der, CertificateDer::from(ca.cert_der.clone())];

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

fn host_matches_bypass_rule(host: &str, rule: &str) -> bool {
    let r = rule.trim().to_ascii_lowercase();
    if r.is_empty() {
        return false;
    }
    let h = host.trim().to_ascii_lowercase();
    if r == "<local>" {
        return !h.contains('.') || h == "localhost" || h.starts_with("127.");
    }
    if r == "*" {
        return true;
    }
    // Simple wildcard matching (`*` matches any sequence)
    let parts: Vec<&str> = r.split('*').collect();
    if parts.len() == 1 {
        return h == r;
    }
    let mut cursor = 0usize;
    for (idx, part) in parts.iter().enumerate() {
        if part.is_empty() {
            continue;
        }
        if idx == 0 {
            if !h.starts_with(part) {
                return false;
            }
            cursor = part.len();
        } else if idx == parts.len() - 1 && !r.ends_with('*') {
            if !h[cursor..].ends_with(part) {
                return false;
            }
            return true;
        } else if let Some(found) = h[cursor..].find(part) {
            cursor += found + part.len();
        } else {
            return false;
        }
    }
    true
}

/// Pure helper: parse Windows `ProxyServer` + `ProxyOverride` registry values for `target_host`,
/// with built-in self-loop protection against chaining into our own local proxy port.
pub fn parse_windows_upstream_proxy(
    proxy_server: &str,
    proxy_override: &str,
    target_host: &str,
    self_port: u16,
    self_lan_ip: &str,
) -> Option<(String, u16)> {
    let trimmed = proxy_server.trim();
    if trimmed.is_empty() {
        return None;
    }
    for rule in proxy_override.split(';') {
        if host_matches_bypass_rule(target_host, rule) {
            return None;
        }
    }

    let chosen: Option<&str> = if trimmed.contains('=') {
        let mut https_val: Option<&str> = None;
        let mut http_val: Option<&str> = None;
        for entry in trimmed.split(';') {
            let e = entry.trim();
            if let Some((k, v)) = e.split_once('=') {
                let kl = k.trim().to_ascii_lowercase();
                if kl == "https" {
                    https_val = Some(v.trim());
                } else if kl == "http" {
                    http_val = Some(v.trim());
                }
            }
        }
        https_val.or(http_val)
    } else {
        Some(trimmed)
    };

    let raw_addr = chosen?
        .trim()
        .strip_prefix("http://")
        .or_else(|| chosen?.trim().strip_prefix("https://"))
        .unwrap_or(chosen?.trim());
    let raw_addr = raw_addr.split('/').next().unwrap_or(raw_addr).trim();
    let (h, p_str) = raw_addr.rsplit_once(':')?;
    let host = h.trim().trim_matches(|c| c == '[' || c == ']').to_string();
    let port = p_str.trim().parse::<u16>().ok()?;
    if host.is_empty() || port == 0 {
        return None;
    }

    // Loop protection: NEVER chain into our own proxy listener!
    if port == self_port
        && (host == "127.0.0.1"
            || host.eq_ignore_ascii_case("localhost")
            || host == "0.0.0.0"
            || (!self_lan_ip.is_empty() && host == self_lan_ip))
    {
        return None;
    }

    Some((host, port))
}

#[cfg(windows)]
mod win_reg {
    // Win32 `winreg.h`: #define HKEY_CURRENT_USER ((HKEY)(ULONG_PTR)((LONG)0x80000001))
    // On 64-bit Windows this sign-extends to 0xFFFFFFFF80000001, NOT 0x0000000080000001.
    const HKEY_CURRENT_USER: isize = (0x8000_0001_u32 as i32) as isize;
    const KEY_READ: u32 = 0x20019;
    const REG_SZ: u32 = 1;
    const REG_EXPAND_SZ: u32 = 2;
    const REG_DWORD: u32 = 4;

    #[link(name = "advapi32")]
    extern "system" {
        fn RegOpenKeyExW(
            hkey: isize,
            lp_sub_key: *const u16,
            ul_options: u32,
            sam_desired: u32,
            phk_result: *mut isize,
        ) -> i32;
        fn RegQueryValueExW(
            hkey: isize,
            lp_value_name: *const u16,
            lp_reserved: *mut u32,
            lp_type: *mut u32,
            lp_data: *mut u8,
            lpcb_data: *mut u32,
        ) -> i32;
        fn RegCloseKey(hkey: isize) -> i32;
    }

    fn to_wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn query_dword(hkey: isize, name: &str) -> Option<u32> {
        let wname = to_wide(name);
        let mut val_type: u32 = 0;
        let mut data: u32 = 0;
        let mut size: u32 = std::mem::size_of::<u32>() as u32;
        let rc = unsafe {
            RegQueryValueExW(
                hkey,
                wname.as_ptr(),
                std::ptr::null_mut(),
                &mut val_type,
                (&mut data as *mut u32) as *mut u8,
                &mut size,
            )
        };
        if rc == 0 && val_type == REG_DWORD && size == 4 {
            Some(data)
        } else {
            None
        }
    }

    fn query_string(hkey: isize, name: &str) -> Option<String> {
        let wname = to_wide(name);
        let mut val_type: u32 = 0;
        let mut size: u32 = 0;
        let rc1 = unsafe {
            RegQueryValueExW(
                hkey,
                wname.as_ptr(),
                std::ptr::null_mut(),
                &mut val_type,
                std::ptr::null_mut(),
                &mut size,
            )
        };
        if rc1 != 0 || size == 0 || (val_type != REG_SZ && val_type != REG_EXPAND_SZ) || size > 16384 {
            return None;
        }
        let mut buf = vec![0u8; size as usize];
        let rc2 = unsafe {
            RegQueryValueExW(
                hkey,
                wname.as_ptr(),
                std::ptr::null_mut(),
                &mut val_type,
                buf.as_mut_ptr(),
                &mut size,
            )
        };
        if rc2 != 0 {
            return None;
        }
        let u16_count = (size as usize).min(buf.len()) / 2;
        let mut wide = Vec::with_capacity(u16_count);
        for chunk in buf[..u16_count * 2].chunks_exact(2) {
            wide.push(u16::from_le_bytes([chunk[0], chunk[1]]));
        }
        while wide.last() == Some(&0) {
            wide.pop();
        }
        Some(String::from_utf16_lossy(&wide))
    }

    #[cfg(test)]
    pub fn open_internet_settings_rc() -> i32 {
        let subkey = to_wide(r"Software\Microsoft\Windows\CurrentVersion\Internet Settings");
        let mut hkey: isize = 0;
        let rc = unsafe {
            RegOpenKeyExW(
                HKEY_CURRENT_USER,
                subkey.as_ptr(),
                0,
                KEY_READ,
                &mut hkey,
            )
        };
        if rc == 0 && hkey != 0 {
            unsafe {
                RegCloseKey(hkey);
            }
        }
        rc
    }

    /// Read Windows IE/WinINET System Proxy directly from registry in <0.1ms (zero subprocess spawn).
    pub fn read_system_proxy() -> Option<(String, String)> {
        let subkey = to_wide(r"Software\Microsoft\Windows\CurrentVersion\Internet Settings");
        let mut hkey: isize = 0;
        let rc = unsafe {
            RegOpenKeyExW(
                HKEY_CURRENT_USER,
                subkey.as_ptr(),
                0,
                KEY_READ,
                &mut hkey,
            )
        };
        if rc != 0 || hkey == 0 {
            return None;
        }
        let enabled = query_dword(hkey, "ProxyEnable").unwrap_or(0) != 0;
        let server = if enabled {
            query_string(hkey, "ProxyServer").unwrap_or_default()
        } else {
            String::new()
        };
        let bypass = if enabled && !server.trim().is_empty() {
            query_string(hkey, "ProxyOverride").unwrap_or_default()
        } else {
            String::new()
        };
        unsafe {
            RegCloseKey(hkey);
        }
        if enabled && !server.trim().is_empty() {
            Some((server.trim().to_string(), bypass))
        } else {
            None
        }
    }
}

#[cfg(windows)]
fn read_windows_system_proxy_cached() -> Option<(String, String)> {
    let cache = WINDOWS_SYS_PROXY_CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = cache.lock() {
        if let Some((ts, ref cached)) = *guard {
            if ts.elapsed() < SYS_PROXY_CACHE_TTL {
                return cached.clone();
            }
        }
    }
    let parsed = win_reg::read_system_proxy();
    if let Ok(mut guard) = cache.lock() {
        *guard = Some((Instant::now(), parsed.clone()));
    }
    parsed
}

#[cfg(not(windows))]
fn read_windows_system_proxy_cached() -> Option<(String, String)> {
    None
}

async fn connect_direct_with_timeout(host: &str, port: u16, timeout: Duration) -> Result<TcpStream> {
    match tokio::time::timeout(timeout, TcpStream::connect((host, port))).await {
        Ok(Ok(stream)) => Ok(stream),
        Ok(Err(e)) => Err(anyhow!("TCP 连接失败: {}", e)),
        Err(_) => Err(anyhow!("连接超时 ({}s)", timeout.as_secs())),
    }
}

async fn connect_via_http_proxy(
    proxy_host: &str,
    proxy_port: u16,
    target_host: &str,
    target_port: u16,
) -> Result<TcpStream> {
    let mut stream =
        connect_direct_with_timeout(proxy_host, proxy_port, UPSTREAM_PROXY_TIMEOUT).await?;
    let req = format!(
        "CONNECT {h}:{p} HTTP/1.1\r\nHost: {h}:{p}\r\nProxy-Connection: Keep-Alive\r\n\r\n",
        h = target_host,
        p = target_port
    );
    stream.write_all(req.as_bytes()).await?;
    stream.flush().await?;

    let mut resp_buf = Vec::with_capacity(512);
    let mut tmp = [0u8; 512];
    loop {
        if resp_buf.windows(4).any(|w| w == b"\r\n\r\n") {
            break;
        }
        if resp_buf.len() > 8192 {
            return Err(anyhow!("上游系统代理响应头过长"));
        }
        match tokio::time::timeout(UPSTREAM_PROXY_TIMEOUT, stream.read(&mut tmp)).await {
            Ok(Ok(0)) => return Err(anyhow!("上游系统代理提前关闭连接")),
            Ok(Ok(n)) => resp_buf.extend_from_slice(&tmp[..n]),
            Ok(Err(e)) => return Err(e.into()),
            Err(_) => return Err(anyhow!("上游系统代理握手超时")),
        }
    }
    let head = String::from_utf8_lossy(&resp_buf);
    let status_line = head.lines().next().unwrap_or("");
    let ok_200 = status_line
        .split_whitespace()
        .nth(1)
        .map(|code| code.starts_with('2'))
        .unwrap_or(false);
    if !ok_200 {
        return Err(anyhow!("上游系统代理拒绝隧道: {}", status_line));
    }
    Ok(stream)
}

fn is_upstream_proxy_in_cooldown(proxy_key: &str) -> bool {
    let cell = UPSTREAM_PROXY_COOLDOWN.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = cell.lock() {
        if let Some((ref key, ts)) = *guard {
            if key == proxy_key && ts.elapsed() < Duration::from_secs(UPSTREAM_PROXY_COOLDOWN_SECS) {
                return true;
            }
        }
    }
    false
}

fn mark_upstream_proxy_cooldown(proxy_key: String) {
    let cell = UPSTREAM_PROXY_COOLDOWN.get_or_init(|| Mutex::new(None));
    if let Ok(mut guard) = cell.lock() {
        *guard = Some((proxy_key, Instant::now()));
    }
}

async fn connect_with_timeout(host: &str, port: u16, ctx: &ProxyContext) -> Result<TcpStream> {
    if let Some((proxy_server, proxy_override)) = read_windows_system_proxy_cached() {
        let lan_ip = pick_best_lan_ip();
        if let Some((up_host, up_port)) = parse_windows_upstream_proxy(
            &proxy_server,
            &proxy_override,
            host,
            ctx.local_port,
            &lan_ip,
        ) {
            let proxy_key = format!("{}:{}", up_host, up_port);
            if !is_upstream_proxy_in_cooldown(&proxy_key) {
                match connect_via_http_proxy(&up_host, up_port, host, port).await {
                    Ok(tunneled) => {
                        if !ctx.upstream_proxy_logged.swap(true, Ordering::SeqCst) {
                            ctx.logger.log(format!(
                                "检测到系统代理 {}，上游流量已自动串联转发",
                                proxy_key
                            ));
                        }
                        return Ok(tunneled);
                    }
                    Err(_) => {
                        mark_upstream_proxy_cooldown(proxy_key);
                    }
                }
            }
        }
    }
    connect_direct_with_timeout(host, port, CONNECT_TIMEOUT).await
}

fn log_passthrough_host_if_helpful(host: &str, port: u16, ctx: &ProxyContext) {
    let h = host.to_ascii_lowercase();
    let is_game_related = h.contains("bili")
        || h.contains("fate")
        || h.contains("fgo")
        || h.contains("aniplex")
        || h.contains("komoe");
    let mut seen = ctx.seen_passthrough_hosts.lock().unwrap();
    let is_very_first = seen.is_empty();
    if (!is_very_first && !is_game_related) || seen.len() >= 25 {
        return;
    }
    let key = format!("{}:{}", h, port);
    if seen.insert(key) {
        if is_game_related {
            ctx.logger.log(format!(
                "放行非白名单游戏相关域名: {}:{}（若无法同步请反馈此域名）",
                host, port
            ));
        } else {
            ctx.logger.log(format!(
                "已收到模拟器流量并放行: {}:{}（说明代理链路已通，正等待 FGO 登录请求）",
                host, port
            ));
        }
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
            log_passthrough_host_if_helpful(&host, port, &ctx);
            let mut upstream = connect_with_timeout(&host, port, &ctx).await?;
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

        let upstream_tcp = match connect_with_timeout(&host, port, &ctx).await {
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

        // Respond directly to in-emulator connectivity probe so `adb_set_proxy` can verify
        // real end-to-end reachability before writing `settings put global http_proxy`.
        if host.eq_ignore_ascii_case(PROXY_PROBE_HOST) || target.contains(PROXY_PROBE_HOST) {
            let body = PROXY_PROBE_RESPONSE;
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            let _ = client.write_all(resp.as_bytes()).await;
            let _ = client.flush().await;
            let _ = client.shutdown().await;
            return Ok(());
        }

        let is_ac_php = first_line.to_ascii_lowercase().contains("ac.php");
        let is_fgo = is_fgo_game_host(&host) || is_ac_php;
        if !is_fgo {
            log_passthrough_host_if_helpful(&host, port, &ctx);
        }
        let mut upstream = match connect_with_timeout(&host, port, &ctx).await {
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
            let parsed = v
                .trim()
                .parse::<usize>()
                .map_err(|_| anyhow!("无效的 HTTP Content-Length: {}", v.trim()))?;
            if parsed > MAX_HTTP_BODY_BYTES {
                return Err(anyhow!(
                    "HTTP Content-Length 超出上限 ({} > {} bytes)",
                    parsed,
                    MAX_HTTP_BODY_BYTES
                ));
            }
            content_length = Some(parsed);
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
            let Some(msg_end) = header_end.checked_add(cl) else {
                return Err(anyhow!("HTTP Content-Length 溢出"));
            };
            if read_buf.len() < msg_end {
                stream.write_all(b"HTTP/1.1 100 Continue\r\n\r\n").await?;
                stream.flush().await?;
            }
        }
    }

    // Read full Content-Length body first (after sending 100 Continue if requested)
    if let Some(cl) = content_length {
        if cl > MAX_HTTP_BODY_BYTES {
            return Err(anyhow!(
                "HTTP Content-Length 超出上限 ({} > {} bytes)",
                cl,
                MAX_HTTP_BODY_BYTES
            ));
        }
        let Some(msg_end) = header_end.checked_add(cl) else {
            return Err(anyhow!("HTTP Content-Length 溢出"));
        };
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
        let max_total = header_end.saturating_add(MAX_HTTP_BODY_BYTES);
        let chunk_consumed = loop {
            if let Some(end_offset) = chunked_end_offset(&read_buf[header_end..]) {
                break Some(end_offset);
            }
            if read_buf.len() > max_total {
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
            .and_then(|c| header_end.checked_add(c))
            .map(|e| e.min(read_buf.len()))
            .unwrap_or_else(|| read_buf.len());
        let raw: Vec<u8> = read_buf.drain(..msg_end).collect();
        let decoded_body = decode_chunked(&raw[header_end..]);
        Ok(Some((raw, header_str, decoded_body)))
    } else if read_until_eof_if_no_len {
        let max_total = header_end.saturating_add(MAX_HTTP_BODY_BYTES);
        loop {
            if read_buf.len() > max_total {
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
        let Some(end) = start.checked_add(size) else {
            break;
        };
        if end > data.len() {
            out.extend_from_slice(&data[start..]);
            break;
        }
        out.extend_from_slice(&data[start..end]);
        data = &data[end..];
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
                let hints = match crate::parser::extract_incremental_account_hints(&text) {
                    Ok(h) => h,
                    Err(conflict_err) => {
                        ctx.logger.log(format!(
                            "跳过多账号身份冲突的抓包 ({}): {}",
                            host, conflict_err
                        ));
                        return;
                    }
                };
                let target_opt = if hints.0.is_some() || hints.1.is_some() {
                    match ctx
                        .db
                        .find_account_by_identity(hints.0.as_deref(), hints.1.as_deref())
                    {
                        Ok(found) => found,
                        Err(conflict_err) => {
                            ctx.logger.log(format!(
                                "跳过账号身份冲突的增量/抽卡包 ({}): {}",
                                host, conflict_err
                            ));
                            return;
                        }
                    }
                } else {
                    // Multi-account safety guard (R01): when a packet has NO owner identity hints,
                    // only fall back to the active account if there is strictly 1 stored account.
                    let total_accounts = ctx.db.account_count().unwrap_or(0);
                    if total_accounts > 1 {
                        ctx.logger.log(format!(
                            "跳过无法确认归属账号的增量/抽卡包 ({})：当前存在 {} 个本地账号",
                            host, total_accounts
                        ));
                        None
                    } else {
                        ctx.db
                            .load_account()
                            .ok()
                            .flatten()
                            .map(|acc| (acc, true))
                    }
                };

                if let Some((existing, is_active_target)) = target_opt {
                    // Double-check account identity match BEFORE recording live gacha draws (R01)
                    let existing_fc: String = existing
                        .user_info
                        .friend_code
                        .chars()
                        .filter(|c| c.is_ascii_digit())
                        .collect();
                    let existing_uid = existing.user_info.user_id.trim();
                    let fc_mismatch = hints
                        .0
                        .as_deref()
                        .map(|h| !existing_fc.is_empty() && !h.is_empty() && existing_fc != h)
                        .unwrap_or(false);
                    let uid_mismatch = hints
                        .1
                        .as_deref()
                        .map(|h| !existing_uid.is_empty() && !h.is_empty() && h != "0" && existing_uid != h)
                        .unwrap_or(false);
                    if fc_mismatch || uid_mismatch {
                        ctx.logger.log(format!(
                            "拦截跨账号抽卡/增量包 ({}): 与目标账号 {} 不匹配",
                            host, existing.user_info.name
                        ));
                        return;
                    }

                    // Live Track-2 Gacha Draw Logger: capture per-pull results silently (<1ms) even in Lightweight Mode
                    if let Ok(Some(draws)) = crate::parser::parse_gacha_draw_response(&text) {
                        match ctx.db.insert_gacha_draws(&existing.account_key, &draws) {
                            Ok(added) if added > 0 => {
                                let gacha_id = draws.first().map(|d| d.gacha_id).unwrap_or(0);
                                ctx.logger.log(format!(
                                    "自动记录抽卡流水: 卡池 #{}，新增 {} 抽（御主 {}）",
                                    gacha_id, added, existing.user_info.name
                                ));
                                let _ = ctx.app.emit(
                                    "gacha-draws-recorded",
                                    serde_json::json!({
                                        "accountKey": existing.account_key,
                                        "masterName": existing.user_info.name,
                                        "gachaId": gacha_id,
                                        "addedCount": added,
                                        "isActive": is_active_target,
                                    }),
                                );
                            }
                            Ok(_) => {}
                            Err(err) => {
                                ctx.logger.log(format!(
                                    "写入实时抽卡流水失败（御主 {}）: {}",
                                    existing.user_info.name, err
                                ));
                            }
                        }
                    }

                    match merge_ac_incremental(&existing, &text, &label) {
                        Ok(Some(merged)) => {
                            match ctx.db.save_incremental_account_silent_with_raw(&merged, &text) {
                                Ok((saved, is_active)) => {
                                    ctx.captured_count.fetch_add(1, Ordering::SeqCst);
                                    *ctx.last_capture_at.lock().unwrap() =
                                        Some(Local::now().format("%H:%M:%S").to_string());
                                    if is_active {
                                        ctx.logger.log(format!(
                                            "实时增量同步成功 ({}): 御主 {}，{} 张从者",
                                            host,
                                            saved.user_info.name,
                                            saved.owned_servants.len()
                                        ));
                                        let _ = ctx.app.emit("account-updated", &saved);
                                        let _ = ctx.app.emit("proxy-incremental", &saved);
                                    } else {
                                        ctx.logger.log(format!(
                                            "后台静默增量同步 ({}): 御主 {}，{} 张从者（未切换当前界面账号）",
                                            host,
                                            saved.user_info.name,
                                            saved.owned_servants.len()
                                        ));
                                        let _ = ctx.app.emit(
                                            "proxy-background-incremental",
                                            serde_json::json!({
                                                "accountKey": saved.account_key,
                                                "masterName": saved.user_info.name,
                                                "importedAt": saved.imported_at,
                                            }),
                                        );
                                    }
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
                } else if hints.0.is_some() || hints.1.is_some() {
                    ctx.logger.log(
                        "收到未建档账号的局后增量包（已跳过，不会影响当前账号）；请先让该账号返回标题界面完成一次全量登录同步",
                    );
                    return;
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

        // Huge hex chunk sizes must never overflow or panic
        assert!(!is_chunked_complete(b"ffffffffffffffff\r\nhello\r\n"));
        assert!(chunked_end_offset(b"ffffffffffffffff\r\nhello\r\n").is_none());
        assert_eq!(decode_chunked(b"ffffffffffffffff\r\nhello\r\n"), b"");
        assert_eq!(decode_chunked(b"fffffffffffffffe\r\nhello\r\n"), b"");
    }

    #[tokio::test]
    async fn test_read_http_message_rejects_huge_content_length_without_panic() {
        // 1) Content-Length == usize::MAX
        let (mut writer, mut reader) = tokio::io::duplex(4096);
        let max_cl_msg = format!(
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\nbody",
            usize::MAX
        );
        writer.write_all(max_cl_msg.as_bytes()).await.unwrap();
        writer.shutdown().await.unwrap();
        let mut buf = Vec::new();
        let res = read_one_http_message(&mut reader, &mut buf, true).await;
        assert!(res.is_err(), "usize::MAX Content-Length must be rejected cleanly");

        // 2) Content-Length > MAX_HTTP_BODY_BYTES (40 MiB + 1)
        let (mut writer2, mut reader2) = tokio::io::duplex(4096);
        let over_limit_msg = format!(
            "POST /ac.php HTTP/1.1\r\nExpect: 100-continue\r\nContent-Length: {}\r\n\r\n",
            MAX_HTTP_BODY_BYTES + 1
        );
        writer2.write_all(over_limit_msg.as_bytes()).await.unwrap();
        writer2.shutdown().await.unwrap();
        let mut buf2 = Vec::new();
        let res2 = read_one_http_message(&mut reader2, &mut buf2, false).await;
        assert!(res2.is_err(), "Content-Length > 40 MiB must be rejected cleanly");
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

    #[test]
    fn test_is_fgo_game_host_covers_all_servers_without_sdk_logs() {
        assert!(is_fgo_game_host("line1-s1-bili-fate.bilibiligame.net"));
        assert!(is_fgo_game_host("line1-s1-ios-fate.bilibiligame.net"));
        assert!(is_fgo_game_host("line2-s1-ly-fate.bilibiligame.net"));
        assert!(is_fgo_game_host("gameinfo-bili.biligame.net"));
        assert!(is_fgo_game_host("game.fate-go.jp"));
        assert!(is_fgo_game_host("s1.game.fate-go.jp"));
        assert!(is_fgo_game_host("game.fate-go.us"));
        assert!(is_fgo_game_host("line1-s1-tw-fate.fate-go.com.tw"));
        assert!(is_fgo_game_host("fate-go.com.tw"));
        assert!(is_fgo_game_host("api-fgo.komoejoy.com"));
        // Anchored suffix checks: must reject lookalike domains & spoofed prefixes
        assert!(!is_fgo_game_host("game.fate-go.jp.example.com"));
        assert!(!is_fgo_game_host("evilgame.fate-go.jp"));
        assert!(!is_fgo_game_host("game.fate-go.us.example.com"));
        assert!(!is_fgo_game_host("fate-go.com.tw.example.com"));
        assert!(!is_fgo_game_host("evil-fate-go.com.tw"));
        // Must NOT intercept unrelated Bilibili analytics/telemetry/SDK/crash domains
        assert!(!is_fgo_game_host("line1-log.biligame.net"));
        assert!(!is_fgo_game_host("line1-sdk-center-login-sh.biligame.net"));
        assert!(!is_fgo_game_host("le3-prod-all-log2billions-fate.bilibiligame.net"));
        assert!(!is_fgo_game_host("LE3-PROD-ALL-LOG2BILLIONS-FATE.BILIBILIGAME.NET"));
        assert!(!is_fgo_game_host("line1-fate-log.bilibiligame.net"));
        assert!(!is_fgo_game_host("fate-report.bilibiligame.net"));
        assert!(!is_fgo_game_host("fate-sdk-api.bilibiligame.net"));
        assert!(!is_fgo_game_host("fate-crash-collector.biligame.net"));
        assert!(!is_fgo_game_host("gameinfo-report.biligame.net"));
        assert!(!is_fgo_game_host("www.baidu.com"));
    }

    #[test]
    fn test_parse_windows_upstream_proxy_formats_bypass_and_loop_guard() {
        // Simple host:port (Clash default)
        assert_eq!(
            parse_windows_upstream_proxy("127.0.0.1:7890", "localhost;127.*;<local>", "game.fate-go.jp", 8888, "192.168.1.10"),
            Some(("127.0.0.1".to_string(), 7890))
        );
        // Protocol-keyed format
        assert_eq!(
            parse_windows_upstream_proxy("http=127.0.0.1:7890;https=127.0.0.1:7891;socks=127.0.0.1:7892", "", "game.fate-go.jp", 8888, "192.168.1.10"),
            Some(("127.0.0.1".to_string(), 7891))
        );
        // Bypass list match returns None (direct)
        assert_eq!(
            parse_windows_upstream_proxy("127.0.0.1:7890", "*.bilibiligame.net;<local>", "line1-s1-bili-fate.bilibiligame.net", 8888, "192.168.1.10"),
            None
        );
        // Self-loop guard: never chain into our own proxy port!
        assert_eq!(
            parse_windows_upstream_proxy("127.0.0.1:8888", "", "game.fate-go.jp", 8888, "192.168.1.10"),
            None
        );
        assert_eq!(
            parse_windows_upstream_proxy("192.168.1.10:8888", "", "game.fate-go.jp", 8888, "192.168.1.10"),
            None
        );
    }

    #[test]
    fn test_leaf_cert_has_short_validity_and_builds_server_config() {
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();
        let tmp = std::env::temp_dir().join(format!("fgo_bond_ca_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let ca = load_or_create_ca(&tmp).expect("create CA");
        let host = "line1-s1-bili-fate.bilibiligame.net";
        let (leaf_der, _) = generate_leaf_cert_and_key(&ca, host).expect("generate leaf cert");
        let (_, x509) = x509_parser::parse_x509_certificate(leaf_der.as_ref())
            .expect("parse generated leaf DER");

        // 1. Validity MUST be <= 397 days (strict Android 14/15 & iOS compliance)
        let nb = x509.validity().not_before.timestamp();
        let na = x509.validity().not_after.timestamp();
        let days = (na - nb) / 86400;
        assert!(
            (360..=397).contains(&days),
            "Leaf cert validity must be 360..=397 days, got {} days",
            days
        );
        // 2. Must NOT be a CA
        assert!(!x509.is_ca());
        // 3. Must have ExtendedKeyUsage: serverAuth
        let eku = x509
            .extended_key_usage()
            .expect("eku parse")
            .expect("leaf cert must include ExtendedKeyUsage");
        assert!(eku.value.server_auth, "leaf cert must enable serverAuth EKU");
        // 4. Must have SAN matching target host
        let san = x509
            .subject_alternative_name()
            .expect("san parse")
            .expect("leaf cert must include SAN");
        let has_host = san.value.general_names.iter().any(|gn| {
            matches!(gn, x509_parser::extensions::GeneralName::DNSName(d) if *d == host)
        });
        assert!(has_host, "leaf cert SAN must include {}", host);

        let cfg = build_leaf_server_config(&ca, host)
            .expect("build leaf ServerConfig with 365-day validity & ServerAuth EKU");
        assert_eq!(cfg.alpn_protocols, vec![b"http/1.1".to_vec()]);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[cfg(windows)]
    #[test]
    fn test_win_reg_opens_hkcu_internet_settings_without_error() {
        // Proves HKEY_CURRENT_USER is properly sign-extended on 64-bit Windows
        // (would fail with ERROR_INVALID_HANDLE = 6 if zero-extended).
        let rc = win_reg::open_internet_settings_rc();
        assert_eq!(rc, 0, "RegOpenKeyExW(HKEY_CURRENT_USER, Internet Settings) failed with rc={}", rc);
        let _ = win_reg::read_system_proxy();
    }
}
