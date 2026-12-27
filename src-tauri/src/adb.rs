use crate::models::{AdbDevice, AdbDiscovery};
use anyhow::{anyhow, Result};
use md5::{Digest, Md5};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use std::time::Duration;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

fn run_adb(adb_path: &Path, args: &[&str]) -> Result<String> {
    let mut cmd = Command::new(adb_path);
    cmd.args(args);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let out = cmd.output()?;
    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).to_string();
    if out.status.success() {
        Ok(stdout)
    } else {
        Err(anyhow!("{}{}", stdout, stderr))
    }
}

/// Locate adb.exe from PATH or common Windows Android emulator directories (MuMu, LDPlayer, Nox, BlueStacks, MEmu).
pub fn find_adb_path(custom_path: Option<&str>) -> Option<PathBuf> {
    if let Some(p) = custom_path {
        let pb = PathBuf::from(p.trim());
        if pb.is_file() {
            return Some(pb);
        }
    }

    // Check PATH
    let mut which_cmd = Command::new("where.exe");
    which_cmd.arg("adb.exe");
    #[cfg(windows)]
    which_cmd.creation_flags(CREATE_NO_WINDOW);
    if let Ok(out) = which_cmd.output() {
        if out.status.success() {
            if let Some(line) = String::from_utf8_lossy(&out.stdout).lines().next() {
                let p = PathBuf::from(line.trim());
                if p.is_file() {
                    return Some(p);
                }
            }
        }
    }

    let rel_candidates = [
        r"MuMuPlayer\nx_device\15.0\shell\adb.exe",
        r"MuMuPlayer\nx_device\12.0\shell\adb.exe",
        r"MuMuPlayer\nx_main\adb.exe",
        r"Program Files\Netease\MuMuPlayer-12.0\shell\adb.exe",
        r"Program Files\Netease\MuMu Player 12\shell\adb.exe",
        r"Program Files\Netease\MuMu\nx_device\12.0\shell\adb.exe",
        r"Program Files\Netease\MuMu\nx_device\15.0\shell\adb.exe",
        r"LDPlayer\LDPlayer9\adb.exe",
        r"LDPlayer\LDPlayer4.0\adb.exe",
        r"leidian\LDPlayer9\adb.exe",
        r"Program Files\Nox\bin\nox_adb.exe",
        r"Program Files (x86)\Nox\bin\nox_adb.exe",
        r"Program Files\BlueStacks_nxt\HD-Adb.exe",
        r"Program Files\Microvirt\MEmu\adb.exe",
    ];

    for drive in ["C", "D", "E", "F"] {
        for rel in &rel_candidates {
            let candidate = PathBuf::from(format!("{}:\\{}", drive, rel));
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }

    None
}

fn is_local_port_listening(port: u16) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    TcpStream::connect_timeout(&addr, Duration::from_millis(60)).is_ok()
}

/// Probe common local Android emulator ADB ports and `adb connect` when no online device is visible
/// (fixes cases where an older adb daemon like LDPlayer's squats on port 5037 and doesn't auto-discover restarted MuMu).
/// Stops after connecting the first primary alias in the MuMu/default group (16384/7555/5555) to avoid duplicate entries.
fn auto_connect_local_emulators(adb: &Path) -> bool {
    let primary_group: &[u16] = &[16384, 7555, 5555];
    let other_ports: &[u16] = &[16416, 62001, 21503];
    let mut connected_any = false;

    for &port in primary_group {
        if is_local_port_listening(port) {
            let target = format!("127.0.0.1:{}", port);
            if let Ok(out) = run_adb(adb, &["connect", &target]) {
                let low = out.to_ascii_lowercase();
                if low.contains("connected to") || low.contains("already connected") {
                    connected_any = true;
                    break;
                }
            }
        }
    }

    for &port in other_ports {
        if is_local_port_listening(port) {
            let target = format!("127.0.0.1:{}", port);
            if let Ok(out) = run_adb(adb, &["connect", &target]) {
                let low = out.to_ascii_lowercase();
                if low.contains("connected to") || low.contains("already connected") {
                    connected_any = true;
                }
            }
        }
    }

    connected_any
}

pub fn ensure_local_emulators_connected(custom_adb: Option<&str>) {
    if let Some(adb) = find_adb_path(custom_adb) {
        let raw = run_adb(&adb, &["devices", "-l"]).unwrap_or_default();
        let has_online = raw.lines().skip(1).any(|line| {
            let mut parts = line.trim().split_whitespace();
            let _serial = parts.next();
            parts.next() == Some("device")
        });
        if !has_online {
            let _ = auto_connect_local_emulators(&adb);
        }
    }
}

pub fn discover_devices(custom_adb: Option<&str>) -> AdbDiscovery {
    let Some(adb) = find_adb_path(custom_adb) else {
        return AdbDiscovery {
            adb_path: None,
            devices: vec![],
        };
    };

    let mut raw = run_adb(&adb, &["devices", "-l"]).unwrap_or_default();
    let has_online = raw.lines().skip(1).any(|line| {
        let mut parts = line.trim().split_whitespace();
        let _serial = parts.next();
        parts.next() == Some("device")
    });
    if !has_online && auto_connect_local_emulators(&adb) {
        raw = run_adb(&adb, &["devices", "-l"]).unwrap_or_default();
    }

    let mut devices = Vec::new();
    for line in raw.lines().skip(1) {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let mut parts = line.split_whitespace();
        let Some(serial) = parts.next() else { continue };
        let Some(state) = parts.next() else { continue };
        if state != "device" {
            continue;
        }
        let mut model = String::new();
        for tok in parts {
            if let Some(m) = tok.strip_prefix("model:") {
                model = m.to_string();
            }
        }
        let current_proxy = run_adb(
            &adb,
            &["-s", serial, "shell", "settings", "get", "global", "http_proxy"],
        )
        .unwrap_or_default()
        .trim()
        .to_string();
        let current_proxy = if current_proxy == "null" || current_proxy == ":0" {
            String::new()
        } else {
            current_proxy
        };

        devices.push(AdbDevice {
            serial: serial.to_string(),
            state: state.to_string(),
            model: if model.is_empty() {
                serial.to_string()
            } else {
                model
            },
            current_proxy,
        });
    }

    AdbDiscovery {
        adb_path: Some(adb.to_string_lossy().to_string()),
        devices,
    }
}

/// Query device's current global http_proxy.
/// Distinguishes read failure (`Err`) from confirmed no-proxy (`Ok(None)`) and existing proxy (`Ok(Some(addr))`).
pub fn get_device_proxy(serial: &str, custom_adb: Option<&str>) -> Result<Option<String>> {
    let adb = find_adb_path(custom_adb)
        .ok_or_else(|| anyhow!("未找到 adb.exe，无法读取设备当前代理配置"))?;
    let out = run_adb(
        &adb,
        &["-s", serial, "shell", "settings", "get", "global", "http_proxy"],
    )
    .map_err(|e| anyhow!("读取设备 {} 原代理配置失败: {}", serial, e))?;
    let trimmed = out.trim();
    if trimmed.is_empty() || trimmed == "null" || trimmed == ":0" {
        Ok(None)
    } else {
        Ok(Some(trimmed.to_string()))
    }
}

pub fn set_device_proxy(serial: &str, proxy_addr: &str, custom_adb: Option<&str>) -> Result<String> {
    let adb = find_adb_path(custom_adb).ok_or_else(|| anyhow!("未找到 adb.exe，请确认已启动安卓模拟器"))?;
    run_adb(
        &adb,
        &[
            "-s",
            serial,
            "shell",
            "settings",
            "put",
            "global",
            "http_proxy",
            proxy_addr,
        ],
    )?;
    Ok(format!("已将 {} 的全局代理设为 {}", serial, proxy_addr))
}

pub fn clear_device_proxy(serial: &str, custom_adb: Option<&str>) -> Result<String> {
    let adb = find_adb_path(custom_adb).ok_or_else(|| anyhow!("未找到 adb.exe"))?;
    let r1 = run_adb(
        &adb,
        &["-s", serial, "shell", "settings", "put", "global", "http_proxy", ":0"],
    );
    let r2 = run_adb(
        &adb,
        &["-s", serial, "shell", "settings", "delete", "global", "http_proxy"],
    );
    if r1.is_err() && r2.is_err() {
        return Err(anyhow!(
            "清除 {} 代理失败：{}",
            serial,
            r2.err().unwrap_or_else(|| r1.unwrap_err())
        ));
    }
    Ok(format!("已清除 {} 的全局代理设置", serial))
}

pub fn restore_device_proxy(
    serial: &str,
    original_proxy: Option<&str>,
    custom_adb: Option<&str>,
) -> Result<String> {
    match original_proxy.map(|s| s.trim()).filter(|s| !s.is_empty() && *s != "null" && *s != ":0" && *s != "无代理") {
        None => clear_device_proxy(serial, custom_adb),
        Some(orig) => {
            set_device_proxy(serial, orig, custom_adb)?;
            Ok(format!("已将 {} 恢复为原有代理 {}", serial, orig))
        }
    }
}

/// Persisted record of an ADB device whose global http_proxy was modified by this app (R02).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ManagedAdbProxyEntry {
    pub serial: String,
    /// Original http_proxy before we modified it (`None` = confirmed no proxy).
    pub original_proxy: Option<String>,
    /// The exact proxy address we wrote so cross-restart restore can verify the user hasn't changed it.
    pub applied_proxy: String,
}

/// Safe tracker of ADB devices whose proxy was modified by this app.
/// Supports cross-process persistence, never touches unmanaged devices, refuses to overwrite
/// when original proxy cannot be read or when user manually changed the proxy later,
/// and retains failed devices for retry.
pub struct AdbProxyTracker {
    managed: Mutex<HashMap<String, ManagedAdbProxyEntry>>,
}

impl AdbProxyTracker {
    #[allow(dead_code)]
    pub fn new() -> Self {
        Self {
            managed: Mutex::new(HashMap::new()),
        }
    }

    pub fn from_entries(entries: Vec<ManagedAdbProxyEntry>) -> Self {
        let mut map = HashMap::new();
        for e in entries {
            map.insert(e.serial.clone(), e);
        }
        Self {
            managed: Mutex::new(map),
        }
    }

    pub fn entries(&self) -> Vec<ManagedAdbProxyEntry> {
        let mut list: Vec<ManagedAdbProxyEntry> =
            self.managed.lock().unwrap().values().cloned().collect();
        list.sort_by(|a, b| a.serial.cmp(&b.serial));
        list
    }

    pub fn managed_serials(&self) -> Vec<String> {
        let mut keys: Vec<String> = self.managed.lock().unwrap().keys().cloned().collect();
        keys.sort();
        keys
    }

    /// Unconditionally remove a serial from managed tracking (e.g. after explicit force-clear).
    pub fn remove_serial(&self, serial: &str) -> bool {
        self.managed.lock().unwrap().remove(serial).is_some()
    }

    pub fn enable_proxy_with<G, S>(
        &self,
        serial: &str,
        proxy_addr: &str,
        get_fn: G,
        set_fn: S,
    ) -> Result<String>
    where
        G: FnOnce(&str) -> Result<Option<String>>,
        S: FnOnce(&str, &str) -> Result<String>,
    {
        let existing_orig = self
            .managed
            .lock()
            .unwrap()
            .get(serial)
            .map(|e| e.original_proxy.clone());
        let orig = match existing_orig {
            Some(o) => o,
            None => get_fn(serial)?,
        };
        let res = set_fn(serial, proxy_addr)?;
        let mut guard = self.managed.lock().unwrap();
        guard.insert(
            serial.to_string(),
            ManagedAdbProxyEntry {
                serial: serial.to_string(),
                original_proxy: orig,
                applied_proxy: proxy_addr.trim().to_string(),
            },
        );
        Ok(res)
    }

    /// Verify current device proxy before restoring:
    /// - Unmanaged serial -> Ok(None) (never writes)
    /// - Query failure -> keeps record and returns Err
    /// - Device proxy no longer matches `applied_proxy` (user manually changed it) -> drops record WITHOUT overwriting
    /// - Matches `applied_proxy` -> restores `original_proxy` and drops record on success
    pub fn restore_device_verified_with<G, R>(
        &self,
        serial: &str,
        get_fn: G,
        restore_fn: R,
    ) -> Result<Option<String>>
    where
        G: FnOnce(&str) -> Result<Option<String>>,
        R: FnOnce(&str, Option<&str>) -> Result<String>,
    {
        let entry = {
            let guard = self.managed.lock().unwrap();
            match guard.get(serial) {
                Some(e) => e.clone(),
                None => return Ok(None),
            }
        };
        let current = get_fn(serial)?;
        if current.as_deref().map(|s| s.trim()) != Some(entry.applied_proxy.as_str()) {
            self.managed.lock().unwrap().remove(serial);
            return Ok(Some(format!(
                "设备 {} 代理已由用户手动变更（当前: {}），保持现状未覆盖",
                serial,
                current.as_deref().unwrap_or("无代理")
            )));
        }
        let msg = restore_fn(serial, entry.original_proxy.as_deref())?;
        self.managed.lock().unwrap().remove(serial);
        Ok(Some(msg))
    }

    /// Returns `(attempted_count, warnings)`.
    pub fn restore_all_verified_with<G, R>(&self, mut get_fn: G, mut restore_fn: R) -> (usize, Vec<String>)
    where
        G: FnMut(&str) -> Result<Option<String>>,
        R: FnMut(&str, Option<&str>) -> Result<String>,
    {
        let entries = self.entries();
        let attempted = entries.len();
        let mut warnings = Vec::new();
        let mut resolved = Vec::new();
        for entry in entries {
            match get_fn(&entry.serial) {
                Err(e) => {
                    warnings.push(format!("设备 {} 离线或无法读取代理，稍后可重试: {}", entry.serial, e));
                }
                Ok(current) => {
                    if current.as_deref().map(|s| s.trim()) != Some(entry.applied_proxy.as_str()) {
                        // User already changed or cleared proxy manually -> respect user's setting!
                        resolved.push(entry.serial);
                    } else {
                        match restore_fn(&entry.serial, entry.original_proxy.as_deref()) {
                            Ok(_) => resolved.push(entry.serial),
                            Err(e) => warnings.push(format!("设备 {} 恢复代理失败: {}", entry.serial, e)),
                        }
                    }
                }
            }
        }
        if !resolved.is_empty() {
            let mut guard = self.managed.lock().unwrap();
            for s in resolved {
                guard.remove(&s);
            }
        }
        (attempted, warnings)
    }
}

/// Returns true when the ADB serial belongs to a local PC Android emulator
/// (where `adb reverse tcp:<port> tcp:<port>` + `127.0.0.1:<port>` works reliably
/// even when the host switches Wi-Fi networks or changes LAN IP).
pub fn is_local_emulator_serial(serial: &str) -> bool {
    let s = serial.trim();
    s.starts_with("emulator-") || s.starts_with("127.0.0.1:") || s.starts_with("localhost:")
}

/// Forward device localhost:<port> -> host localhost:<port> via `adb reverse`.
pub fn setup_adb_reverse(serial: &str, port: u16, custom_adb: Option<&str>) -> Result<()> {
    let adb = find_adb_path(custom_adb).ok_or_else(|| anyhow!("未找到 adb.exe"))?;
    let spec = format!("tcp:{}", port);
    run_adb(&adb, &["-s", serial, "reverse", &spec, &spec])?;
    Ok(())
}

/// Best-effort removal of `adb reverse tcp:<port>`.
pub fn remove_adb_reverse(serial: &str, port: u16, custom_adb: Option<&str>) {
    if let Some(adb) = find_adb_path(custom_adb) {
        let spec = format!("tcp:{}", port);
        let _ = run_adb(&adb, &["-s", serial, "reverse", "--remove", &spec]);
    }
}

/// Check whether our CA cert (`<hash>.0`) is already present in the device's system cacerts
/// (supports both Android 14/15 `/apex/com.android.conscrypt/cacerts` and legacy `/system/etc/security/cacerts`).
pub fn is_system_cert_installed(
    serial: &str,
    cert_path: &Path,
    custom_adb: Option<&str>,
) -> Result<bool> {
    let adb = find_adb_path(custom_adb).ok_or_else(|| anyhow!("未找到 adb.exe"))?;
    let cert_pem = std::fs::read_to_string(cert_path)?;
    let hash_name = android_cert_hash_name(&cert_pem)?;
    let check_cmd = format!(
        "if [ -f /apex/com.android.conscrypt/cacerts/{n} ] || [ -f /system/etc/security/cacerts/{n} ]; then echo YES; else echo NO; fi",
        n = hash_name
    );
    let out = run_adb(&adb, &["-s", serial, "shell", &check_cmd])?;
    Ok(out.trim().contains("YES"))
}

/// Compute Android/OpenSSL `-subject_hash_old` (MD5 of raw Subject DN DER, first 4 bytes LE hex).
pub fn android_cert_hash_name(cert_pem: &str) -> Result<String> {
    let mut reader = std::io::BufReader::new(cert_pem.as_bytes());
    let certs: Vec<rustls::pki_types::CertificateDer<'static>> = rustls_pemfile::certs(&mut reader)
        .filter_map(|r| r.ok())
        .collect();
    let der = certs
        .first()
        .ok_or_else(|| anyhow!("无法读取 CA 证书 DER 数据"))?;
    let (_, x509) = x509_parser::parse_x509_certificate(der.as_ref())
        .map_err(|e| anyhow!("解析 X.509 证书失败: {:?}", e))?;
    let raw_subject = x509.tbs_certificate.subject.as_raw();
    let digest = Md5::digest(raw_subject);
    let hash_u32 = u32::from_le_bytes([digest[0], digest[1], digest[2], digest[3]]);
    Ok(format!("{:08x}.0", hash_u32))
}

/// Push CA cert to Android system cacerts via ADB (supports Android 7-13 AND Android 14/15 APEX conscrypt).
pub fn install_system_cert(
    serial: &str,
    cert_path: &Path,
    custom_adb: Option<&str>,
) -> Result<String> {
    let adb = find_adb_path(custom_adb).ok_or_else(|| anyhow!("未找到 adb.exe"))?;
    let cert_pem = std::fs::read_to_string(cert_path)?;
    let hash_name = android_cert_hash_name(&cert_pem)?;
    let remote_tmp = format!("/data/local/tmp/{}", hash_name);

    // Try `adb root` first (works natively on MuMu 12/15 and rooted emulators)
    if let Ok(root_out) = run_adb(&adb, &["-s", serial, "root"]) {
        if root_out.contains("restarting") {
            std::thread::sleep(std::time::Duration::from_millis(800));
        }
    }

    run_adb(&adb, &["-s", serial, "push", &cert_path.to_string_lossy(), &remote_tmp])?;

    // Copy to BOTH legacy /system/etc/security/cacerts AND Android 14/15 /apex/com.android.conscrypt/cacerts
    let install_script = format!(
        "for dir in /system/etc/security/cacerts /apex/com.android.conscrypt/cacerts; do \
           if [ -d \"$dir\" ]; then \
             cp {tmp} \"$dir/{name}\" 2>/dev/null || \
             (mount -o rw,remount / 2>/dev/null; mount -o rw,remount /system 2>/dev/null; cp {tmp} \"$dir/{name}\" 2>/dev/null); \
             chmod 644 \"$dir/{name}\" 2>/dev/null; \
             chcon u:object_r:system_file:s0 \"$dir/{name}\" 2>/dev/null; \
           fi; \
         done; \
         rm -f {tmp}",
        tmp = remote_tmp,
        name = hash_name
    );

    // 1. Try direct root shell (after `adb root`)
    let _ = run_adb(&adb, &["-s", serial, "shell", &install_script]);

    let verify_apex = run_adb(
        &adb,
        &["-s", serial, "shell", "ls", &format!("/apex/com.android.conscrypt/cacerts/{}", hash_name)],
    );
    let verify_sys = run_adb(
        &adb,
        &["-s", serial, "shell", "ls", &format!("/system/etc/security/cacerts/{}", hash_name)],
    );
    if verify_apex.is_ok() || verify_sys.is_ok() {
        return Ok(format!(
            "已成功推送系统证书 {} 到 {}（兼容 Android 14/15），请重启一下 FGO 再登录！",
            hash_name, serial
        ));
    }

    // 2. Fallback: try `su -c` (for LDPlayer / Magisk / Nox)
    let _ = run_adb(&adb, &["-s", serial, "shell", "su", "-c", &install_script]);
    let verify_apex2 = run_adb(
        &adb,
        &["-s", serial, "shell", "ls", &format!("/apex/com.android.conscrypt/cacerts/{}", hash_name)],
    );
    let verify_sys2 = run_adb(
        &adb,
        &["-s", serial, "shell", "ls", &format!("/system/etc/security/cacerts/{}", hash_name)],
    );
    if verify_apex2.is_ok() || verify_sys2.is_ok() {
        return Ok(format!(
            "已通过 su 成功推送系统证书 {} 到 {}，请重启一下 FGO 再登录！",
            hash_name, serial
        ));
    }

    Err(anyhow!(
        "推送系统证书失败：未能获得系统证书目录写权限。请确认模拟器已开启 Root 与可写系统盘。"
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    #[test]
    fn test_adb_tracker_protects_unmanaged_devices_and_handles_cross_restart_retry() {
        let tracker = AdbProxyTracker::new();
        let writes: RefCell<Vec<(String, Option<String>)>> = RefCell::new(Vec::new());

        // 1. Read failure on device C must NOT modify device C or record it
        let err = tracker.enable_proxy_with(
            "dev-C",
            "127.0.0.1:8888",
            |_| Err(anyhow!("adb offline")),
            |s, p| {
                writes.borrow_mut().push((s.to_string(), Some(p.to_string())));
                Ok("ok".into())
            },
        );
        assert!(err.is_err());
        assert!(writes.borrow().is_empty());
        assert!(tracker.managed_serials().is_empty());

        // 2. Enable proxy on device A (originally had proxy "10.0.0.1:7890")
        tracker
            .enable_proxy_with(
                "dev-A",
                "192.168.1.5:8888",
                |_| Ok(Some("10.0.0.1:7890".into())),
                |s, p| {
                    writes.borrow_mut().push((s.to_string(), Some(p.to_string())));
                    Ok("ok".into())
                },
            )
            .unwrap();
        assert_eq!(tracker.managed_serials(), vec!["dev-A"]);

        // 3. Restoring unmanaged device B (user switched dropdown to B) must be a no-op and NEVER write to B
        let b_res = tracker
            .restore_device_verified_with(
                "dev-B",
                |_| Ok(Some("10.0.0.2:7890".into())),
                |s, orig| {
                    writes
                        .borrow_mut()
                        .push((s.to_string(), orig.map(|x| x.to_string())));
                    Ok("restored".into())
                },
            )
            .unwrap();
        assert!(b_res.is_none());
        assert!(!writes.borrow().iter().any(|(s, _)| s == "dev-B"));

        // 4. Offline exit: restore fails -> dev-A stays persisted
        let (att1, w1) = tracker.restore_all_verified_with(
            |_| Err(anyhow!("device offline")),
            |_, _| Ok("restored".into()),
        );
        assert_eq!(att1, 1);
        assert_eq!(w1.len(), 1);
        let persisted_json = serde_json::to_string(&tracker.entries()).unwrap();

        // 5. Simulate process restart: reload tracker from persisted entries & retry when device is back online
        let reloaded_entries: Vec<ManagedAdbProxyEntry> =
            serde_json::from_str(&persisted_json).unwrap();
        let tracker2 = AdbProxyTracker::from_entries(reloaded_entries);
        assert_eq!(tracker2.managed_serials(), vec!["dev-A"]);
        let (att2, w2) = tracker2.restore_all_verified_with(
            |_| Ok(Some("192.168.1.5:8888".into())),
            |s, orig| {
                writes
                    .borrow_mut()
                    .push((s.to_string(), orig.map(|x| x.to_string())));
                Ok("restored".into())
            },
        );
        assert_eq!(att2, 1);
        assert!(w2.is_empty());
        assert!(tracker2.managed_serials().is_empty());
        assert_eq!(
            writes.borrow().last().unwrap(),
            &("dev-A".to_string(), Some("10.0.0.1:7890".to_string()))
        );

        // 6. Simulate restart where user manually changed device proxy to "10.9.9.9:1080" -> must NOT overwrite!
        let tracker3 = AdbProxyTracker::from_entries(vec![ManagedAdbProxyEntry {
            serial: "dev-D".into(),
            original_proxy: None,
            applied_proxy: "192.168.1.5:8888".into(),
        }]);
        let before_writes = writes.borrow().len();
        let (att3, w3) = tracker3.restore_all_verified_with(
            |_| Ok(Some("10.9.9.9:1080".into())),
            |s, orig| {
                writes
                    .borrow_mut()
                    .push((s.to_string(), orig.map(|x| x.to_string())));
                Ok("restored".into())
            },
        );
        assert_eq!(att3, 1);
        assert!(w3.is_empty());
        assert!(tracker3.managed_serials().is_empty());
        assert_eq!(writes.borrow().len(), before_writes, "User-changed proxy must not be overwritten!");
    }

    #[test]
    fn test_adb_tracker_remove_serial_handles_tracked_and_untracked() {
        let tracker = AdbProxyTracker::from_entries(vec![ManagedAdbProxyEntry {
            serial: "127.0.0.1:16384".into(),
            original_proxy: None,
            applied_proxy: "192.168.1.10:8888".into(),
        }]);
        assert!(!tracker.remove_serial("untracked-device"));
        assert_eq!(tracker.managed_serials(), vec!["127.0.0.1:16384"]);
        assert!(tracker.remove_serial("127.0.0.1:16384"));
        assert!(tracker.managed_serials().is_empty());
        assert!(!tracker.remove_serial("127.0.0.1:16384"));
    }

    #[test]
    fn test_is_local_emulator_serial() {
        assert!(is_local_emulator_serial("emulator-5554"));
        assert!(is_local_emulator_serial("127.0.0.1:16384"));
        assert!(is_local_emulator_serial("localhost:5555"));
        assert!(!is_local_emulator_serial("192.168.1.88:5555"));
        assert!(!is_local_emulator_serial("R58M123456A"));
    }
}
