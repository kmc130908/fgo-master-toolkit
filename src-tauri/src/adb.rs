use crate::models::{AdbDevice, AdbDiscovery};
use crate::proxy::{pick_best_lan_ip, PROXY_PROBE_HOST, PROXY_PROBE_RESPONSE};
use anyhow::{anyhow, Result};
use md5::{Digest, Md5};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

const DEFAULT_ADB_TIMEOUT: Duration = Duration::from_secs(15);
const PROBE_ADB_TIMEOUT: Duration = Duration::from_secs(6);
const ADB_PATH_CACHE_TTL: Duration = Duration::from_secs(3);

static ADB_PATH_CACHE: OnceLock<Mutex<Option<(Instant, PathBuf)>>> = OnceLock::new();

fn run_adb_with_timeout(adb_path: &Path, args: &[&str], timeout: Duration) -> Result<String> {
    let mut cmd = Command::new(adb_path);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let mut child = cmd.spawn()?;
    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();

    let out_handle = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut r) = stdout_pipe {
            let _ = r.read_to_end(&mut buf);
        }
        buf
    });
    let err_handle = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut r) = stderr_pipe {
            let _ = r.read_to_end(&mut buf);
        }
        buf
    });

    let start = Instant::now();
    let status = loop {
        match child.try_wait()? {
            Some(st) => break st,
            None => {
                if start.elapsed() >= timeout {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = out_handle.join();
                    let _ = err_handle.join();
                    return Err(anyhow!(
                        "ADB 命令执行超时（{}s）：adb {}",
                        timeout.as_secs(),
                        args.join(" ")
                    ));
                }
                std::thread::sleep(Duration::from_millis(25));
            }
        }
    };

    let stdout_bytes = out_handle.join().unwrap_or_default();
    let stderr_bytes = err_handle.join().unwrap_or_default();
    let stdout = String::from_utf8_lossy(&stdout_bytes).to_string();
    let stderr = String::from_utf8_lossy(&stderr_bytes).to_string();
    if status.success() {
        Ok(stdout)
    } else {
        Err(anyhow!("{}{}", stdout, stderr))
    }
}

fn run_adb(adb_path: &Path, args: &[&str]) -> Result<String> {
    run_adb_with_timeout(adb_path, args, DEFAULT_ADB_TIMEOUT)
}

#[cfg(windows)]
mod win_proc {
    use std::ffi::OsString;
    use std::os::windows::ffi::OsStringExt;
    use std::path::PathBuf;

    const TH32CS_SNAPPROCESS: u32 = 0x00000002;
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const INVALID_HANDLE_VALUE: isize = -1;

    #[repr(C)]
    struct ProcessEntry32W {
        dw_size: u32,
        cnt_usage: u32,
        th32_process_id: u32,
        th32_default_heap_id: usize,
        th32_module_id: u32,
        cnt_threads: u32,
        th32_parent_process_id: u32,
        pc_pri_class_base: i32,
        dw_flags: u32,
        sz_exe_file: [u16; 260],
    }

    extern "system" {
        fn CreateToolhelp32Snapshot(dw_flags: u32, th32_process_id: u32) -> isize;
        fn Process32FirstW(h_snapshot: isize, lppe: *mut ProcessEntry32W) -> i32;
        fn Process32NextW(h_snapshot: isize, lppe: *mut ProcessEntry32W) -> i32;
        fn OpenProcess(dw_desired_access: u32, b_inherit_handle: i32, dw_process_id: u32) -> isize;
        fn QueryFullProcessImageNameW(
            h_process: isize,
            dw_flags: u32,
            lp_exe_name: *mut u16,
            lpdw_size: *mut u32,
        ) -> i32;
        fn CloseHandle(h_object: isize) -> i32;
    }

    fn query_process_image_path(pid: u32) -> Option<PathBuf> {
        if pid == 0 {
            return None;
        }
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if handle == 0 || handle == INVALID_HANDLE_VALUE {
                return None;
            }
            let mut buf = [0u16; 1024];
            let mut len = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(handle, 0, buf.as_mut_ptr(), &mut len);
            CloseHandle(handle);
            if ok != 0 && len > 0 {
                let s = OsString::from_wide(&buf[..len as usize]);
                return Some(PathBuf::from(s));
            }
            None
        }
    }

    /// Enumerate running processes `(lowercase_exe_name, full_exe_path)` in <3ms without spawning `tasklist.exe`.
    pub fn list_running_processes() -> Vec<(String, Option<PathBuf>)> {
        let mut out = Vec::new();
        unsafe {
            let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snap == INVALID_HANDLE_VALUE || snap == 0 {
                return out;
            }
            let mut entry: ProcessEntry32W = std::mem::zeroed();
            entry.dw_size = std::mem::size_of::<ProcessEntry32W>() as u32;
            if Process32FirstW(snap, &mut entry) != 0 {
                loop {
                    let nul = entry
                        .sz_exe_file
                        .iter()
                        .position(|&c| c == 0)
                        .unwrap_or(entry.sz_exe_file.len());
                    let name = String::from_utf16_lossy(&entry.sz_exe_file[..nul])
                        .to_ascii_lowercase();
                    // Only query full image path for interesting emulator/adb executables
                    let is_interesting = matches!(
                        name.as_str(),
                        "adb.exe"
                            | "nox_adb.exe"
                            | "hd-adb.exe"
                            | "dnplayer.exe"
                            | "ld9boxheadless.exe"
                            | "ldvboxheadless.exe"
                            | "mumunxdevice.exe"
                            | "mumunxmain.exe"
                            | "mumuplayer.exe"
                            | "nemuplayer.exe"
                            | "mumuvmmheadless.exe"
                            | "nox.exe"
                            | "noxvmhandle.exe"
                            | "hd-player.exe"
                            | "memu.exe"
                            | "memuheadless.exe"
                    );
                    if is_interesting {
                        let path = query_process_image_path(entry.th32_process_id);
                        out.push((name, path));
                    }
                    if Process32NextW(snap, &mut entry) == 0 {
                        break;
                    }
                }
            }
            CloseHandle(snap);
        }
        out
    }
}

/// Pure helper: derive likely bundled `adb.exe` candidate paths relative to a running emulator executable path
/// (works even when MuMu / LDPlayer / Nox / BlueStacks / MEmu is installed in an arbitrary nested custom folder).
pub fn derive_adb_candidates_from_exe_path(exe_path: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let Some(dir) = exe_path.parent() else {
        return out;
    };
    let bin_names = ["adb.exe", "nox_adb.exe", "HD-Adb.exe"];
    for bin in &bin_names {
        out.push(dir.join(bin));
    }
    out.push(dir.join("shell").join("adb.exe"));
    if let Some(p1) = dir.parent() {
        for bin in &bin_names {
            out.push(p1.join(bin));
        }
        out.push(p1.join("shell").join("adb.exe"));
        out.push(p1.join("nx_main").join("adb.exe"));
        if let Some(p2) = p1.parent() {
            out.push(p2.join("nx_main").join("adb.exe"));
            if let Some(p3) = p2.parent() {
                out.push(p3.join("nx_main").join("adb.exe"));
            }
        }
    }
    out
}

#[cfg(windows)]
fn detect_running_emulator_families() -> Vec<&'static str> {
    let procs = win_proc::list_running_processes();
    let mut families: Vec<&'static str> = Vec::new();
    let checks: &[(&str, &[&str])] = &[
        (
            "ldplayer",
            &["dnplayer.exe", "ld9boxheadless.exe", "ldvboxheadless.exe"],
        ),
        (
            "mumu",
            &[
                "mumunxdevice.exe",
                "mumunxmain.exe",
                "mumuplayer.exe",
                "nemuplayer.exe",
                "mumuvmmheadless.exe",
            ],
        ),
        ("nox", &["nox.exe", "noxvmhandle.exe"]),
        ("bluestacks", &["hd-player.exe"]),
        ("memu", &["memu.exe", "memuheadless.exe"]),
    ];
    for &(family, needles) in checks {
        if procs.iter().any(|(name, _)| needles.contains(&name.as_str())) {
            families.push(family);
        }
    }
    families
}

/// Immediately clear the short-lived `adb.exe` path cache (e.g. after user changes/resets custom ADB path).
pub fn invalidate_adb_path_cache() {
    if let Some(cache) = ADB_PATH_CACHE.get() {
        if let Ok(mut guard) = cache.lock() {
            *guard = None;
        }
    }
}

#[cfg(windows)]
fn find_adb_from_running_processes() -> Option<PathBuf> {
    let procs = win_proc::list_running_processes();

    // 1. Highest priority: if an `adb.exe` / `nox_adb.exe` / `HD-Adb.exe` daemon is ALREADY running
    //    on port 5037, reuse THAT exact binary so we NEVER restart the ADB server or drop `adb reverse` tunnels!
    for (name, path_opt) in &procs {
        if matches!(name.as_str(), "adb.exe" | "nox_adb.exe" | "hd-adb.exe") {
            if let Some(p) = path_opt {
                if p.is_file() {
                    return Some(p.clone());
                }
            }
        }
    }

    // 2. Otherwise inspect running emulator VM processes first (higher priority than background tray launchers
    //    like `MuMuNxMain.exe`), finding bundled `adb.exe` even in arbitrary custom nested install folders.
    let vm_exes = [
        "dnplayer.exe",
        "ld9boxheadless.exe",
        "ldvboxheadless.exe",
        "mumunxdevice.exe",
        "mumuplayer.exe",
        "nemuplayer.exe",
        "mumuvmmheadless.exe",
        "nox.exe",
        "noxvmhandle.exe",
        "hd-player.exe",
        "memu.exe",
        "memuheadless.exe",
    ];
    for (name, path_opt) in &procs {
        if vm_exes.contains(&name.as_str()) {
            if let Some(p) = path_opt {
                for cand in derive_adb_candidates_from_exe_path(p) {
                    if cand.is_file() {
                        return Some(cand);
                    }
                }
            }
        }
    }

    // 3. Last resort among running processes: background launcher/manager (e.g. `MuMuNxMain.exe`)
    for (name, path_opt) in &procs {
        if name == "mumunxmain.exe" {
            if let Some(p) = path_opt {
                for cand in derive_adb_candidates_from_exe_path(p) {
                    if cand.is_file() {
                        return Some(cand);
                    }
                }
            }
        }
    }

    None
}

#[cfg(not(windows))]
fn detect_running_emulator_families() -> Vec<&'static str> {
    Vec::new()
}

#[cfg(not(windows))]
fn find_adb_from_running_processes() -> Option<PathBuf> {
    None
}

fn candidate_paths_for_family(family: &str) -> &'static [&'static str] {
    match family {
        "ldplayer" => &[
            r"LDPlayer\LDPlayer9\adb.exe",
            r"LDPlayer\LDPlayer4.0\adb.exe",
            r"leidian\LDPlayer9\adb.exe",
            r"leidian\LDPlayer4.0\adb.exe",
            r"XuanZhi\LDPlayer9\adb.exe",
            r"ChangZhi\dnplayer2\adb.exe",
            r"Program Files\LDPlayer\LDPlayer9\adb.exe",
            r"Program Files\leidian\LDPlayer9\adb.exe",
        ],
        "mumu" => &[
            r"MuMuPlayer\nx_device\15.0\shell\adb.exe",
            r"MuMuPlayer\nx_device\12.0\shell\adb.exe",
            r"MuMuPlayer\nx_main\adb.exe",
            r"Program Files\Netease\MuMuPlayer-12.0\shell\adb.exe",
            r"Program Files\Netease\MuMu Player 12\shell\adb.exe",
            r"Program Files\Netease\MuMu\nx_device\12.0\shell\adb.exe",
            r"Program Files\Netease\MuMu\nx_device\15.0\shell\adb.exe",
        ],
        "nox" => &[
            r"Program Files\Nox\bin\nox_adb.exe",
            r"Program Files (x86)\Nox\bin\nox_adb.exe",
            r"Nox\bin\nox_adb.exe",
        ],
        "bluestacks" => &[
            r"Program Files\BlueStacks_nxt\HD-Adb.exe",
            r"Program Files\BlueStacks\HD-Adb.exe",
        ],
        "memu" => &[
            r"Program Files\Microvirt\MEmu\adb.exe",
            r"Microvirt\MEmu\adb.exe",
        ],
        _ => &[],
    }
}

fn find_first_existing_on_drives(rel_candidates: &[&str]) -> Option<PathBuf> {
    for drive in ["C", "D", "E", "F", "G", "H"] {
        for rel in rel_candidates {
            let candidate = PathBuf::from(format!("{}:\\{}", drive, rel));
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

/// Locate adb.exe with running-emulator affinity first (prevents adb server version clashes on port 5037
/// that silently wipe `adb reverse` tunnels when switching between LDPlayer, MuMu, Nox, etc.),
/// then PATH, then common Windows emulator directories.
pub fn find_adb_path(custom_path: Option<&str>) -> Option<PathBuf> {
    if let Some(p) = custom_path {
        let pb = PathBuf::from(p.trim());
        if pb.is_file() {
            return Some(pb);
        }
    }

    // Short TTL cache prevents spawning `tasklist` + scanning C..H drives 5-6 times within one refresh burst
    let cache = ADB_PATH_CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = cache.lock() {
        if let Some((ts, ref cached_path)) = *guard {
            if ts.elapsed() < ADB_PATH_CACHE_TTL && cached_path.is_file() {
                return Some(cached_path.clone());
            }
        }
    }

    let resolved = find_adb_path_uncached();
    if let Some(ref found) = resolved {
        if let Ok(mut guard) = cache.lock() {
            *guard = Some((Instant::now(), found.clone()));
        }
    }
    resolved
}

fn find_adb_path_uncached() -> Option<PathBuf> {
    // 0. Inspect running emulator / adb process full paths first (works even for arbitrary custom install folders!)
    if let Some(found) = find_adb_from_running_processes() {
        return Some(found);
    }

    // 1. Prioritize the currently running emulator's standard bundled adb.exe so port 5037 never restarts
    let running_families = detect_running_emulator_families();
    for family in &running_families {
        if let Some(found) = find_first_existing_on_drives(candidate_paths_for_family(family)) {
            return Some(found);
        }
    }

    // 2. Check PATH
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

    // 3. Fallback scan across all known emulator families
    for family in ["mumu", "ldplayer", "nox", "bluestacks", "memu"] {
        if let Some(found) = find_first_existing_on_drives(candidate_paths_for_family(family)) {
            return Some(found);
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

fn is_addr_listening(ip: &str, port: u16) -> bool {
    let Ok(parsed_ip) = ip.parse::<std::net::IpAddr>() else {
        return false;
    };
    let addr = SocketAddr::new(parsed_ip, port);
    TcpStream::connect_timeout(&addr, Duration::from_millis(80)).is_ok()
}

/// Priority score for deduplicating multiple ADB serials that point to the exact same Android VM
/// (e.g. MuMu exposing both `127.0.0.1:16384` and `emulator-5554` via `127.0.0.1:5555`).
/// Higher score wins so dedicated ports win over ambiguous `emulator-5554`.
fn serial_preference_score(serial: &str) -> u8 {
    let s = serial.trim();
    if s.starts_with("127.0.0.1:16384")
        || s.starts_with("127.0.0.1:16416")
        || s.starts_with("127.0.0.1:16448")
        || s.starts_with("127.0.0.1:16480")
    {
        5
    } else if s.starts_with("127.0.0.1:7555") || s.starts_with("127.0.0.1:62001") || s.starts_with("127.0.0.1:21503") {
        4
    } else if s.starts_with("127.0.0.1:") || s.starts_with("localhost:") {
        3
    } else if s.starts_with("emulator-") {
        1
    } else {
        2
    }
}

fn parse_device_identity_bundle(out: &str) -> (String, String, String, String) {
    let mut section = "";
    let mut android_id = String::new();
    let mut android_ver = String::new();
    let mut current_proxy = String::new();
    let mut emu_brand = String::new();

    for line in out.lines() {
        let t = line.trim();
        match t {
            "__ID__" => {
                section = "id";
                continue;
            }
            "__VER__" => {
                section = "ver";
                continue;
            }
            "__PROXY__" => {
                section = "proxy";
                continue;
            }
            "__EMU__" => {
                section = "emu";
                continue;
            }
            _ => {}
        }
        if t.is_empty() || t == "null" {
            continue;
        }
        match section {
            "id" if android_id.is_empty() => android_id = t.to_string(),
            "ver" if android_ver.is_empty() => android_ver = t.to_string(),
            "proxy" if current_proxy.is_empty() && t != ":0" => current_proxy = t.to_string(),
            "emu" if emu_brand.is_empty() => emu_brand = t.to_string(),
            _ => {}
        }
    }
    (android_id, android_ver, current_proxy, emu_brand)
}

/// Deduplicate discovered devices that share the same non-empty `android_id`
/// (e.g. MuMu showing up as both `127.0.0.1:16384` and `emulator-5554`).
pub fn deduplicate_discovered_devices(items: Vec<(String, AdbDevice)>) -> Vec<AdbDevice> {
    let mut deduped: Vec<(String, AdbDevice)> = Vec::new();
    for (aid, dev) in items {
        if !aid.is_empty() {
            if let Some(pos) = deduped.iter().position(|(existing_id, _)| existing_id == &aid) {
                if serial_preference_score(&dev.serial)
                    > serial_preference_score(&deduped[pos].1.serial)
                {
                    deduped[pos] = (aid, dev);
                }
                continue;
            }
        }
        deduped.push((aid, dev));
    }
    deduped.into_iter().map(|(_, d)| d).collect()
}

pub fn discover_devices(custom_adb: Option<&str>) -> AdbDiscovery {
    let Some(adb) = find_adb_path(custom_adb) else {
        return AdbDiscovery {
            adb_path: None,
            devices: vec![],
        };
    };

    let mut raw = run_adb(&adb, &["devices", "-l"]).unwrap_or_default();

    // Evict zombie `offline` TCP serials (e.g. after switching/closing MuMu or restarting LDPlayer):
    // `adb connect` on an `offline` entry replies "already connected" and stays stuck for minutes
    // unless `adb disconnect` clears the dead entry first!
    let mut disconnected_offline = false;
    for line in raw.lines().skip(1) {
        let mut parts = line.trim().split_whitespace();
        let Some(serial) = parts.next() else { continue };
        let Some(state) = parts.next() else { continue };
        if state == "offline" && serial.contains(':') {
            let _ = run_adb_with_timeout(&adb, &["disconnect", serial], PROBE_ADB_TIMEOUT);
            disconnected_offline = true;
        }
    }
    if disconnected_offline {
        raw = run_adb(&adb, &["devices", "-l"]).unwrap_or_default();
    }

    let has_online = raw.lines().skip(1).any(|line| {
        let mut parts = line.trim().split_whitespace();
        let _serial = parts.next();
        parts.next() == Some("device")
    });
    if !has_online && auto_connect_local_emulators(&adb) {
        raw = run_adb(&adb, &["devices", "-l"]).unwrap_or_default();
    }

    // Auto-discover additional multi-instance emulator ports even when 1+ device is already online:
    // - MuMu multi-instance ports: 16384, 16416, 16448, 16480 (+32 step)
    // - LDPlayer standalone: connect `127.0.0.1:5555` if not online yet (e.g. right after MuMu exited)
    // - LDPlayer + MuMu coexistence: connect `<lan_ip>:5555/5557/5559/5561` since MuMu shadows `127.0.0.1:5555`
    let running_families = detect_running_emulator_families();
    let mut connected_extra = false;
    if running_families.contains(&"mumu") {
        for port in [16384u16, 16416, 16448, 16480] {
            let target = format!("127.0.0.1:{}", port);
            if !raw.contains(&target) && is_local_port_listening(port) {
                if let Ok(out) = run_adb_with_timeout(&adb, &["connect", &target], PROBE_ADB_TIMEOUT) {
                    let low = out.to_ascii_lowercase();
                    if low.contains("connected to") || low.contains("already connected") {
                        connected_extra = true;
                    }
                }
            }
        }
    }
    if running_families.contains(&"ldplayer") && !running_families.contains(&"mumu") {
        for port in [5555u16, 5557, 5559, 5561] {
            let target = format!("127.0.0.1:{}", port);
            let emu_alias = format!("emulator-{}", port - 1);
            let already_online = raw.lines().skip(1).any(|line| {
                let mut parts = line.trim().split_whitespace();
                let s = parts.next().unwrap_or("");
                let st = parts.next().unwrap_or("");
                st == "device" && (s == target || s == emu_alias)
            });
            if !already_online && is_local_port_listening(port) {
                if let Ok(out) = run_adb_with_timeout(&adb, &["connect", &target], PROBE_ADB_TIMEOUT) {
                    let low = out.to_ascii_lowercase();
                    if low.contains("connected to") || low.contains("already connected") {
                        connected_extra = true;
                    }
                }
            }
        }
    }
    if running_families.contains(&"ldplayer") && running_families.contains(&"mumu") {
        let lan_ip = pick_best_lan_ip();
        if !lan_ip.is_empty() && lan_ip != "127.0.0.1" {
            for port in [5555u16, 5557, 5559, 5561] {
                let target = format!("{}:{}", lan_ip, port);
                if !raw.contains(&target) && is_addr_listening(&lan_ip, port) {
                    if let Ok(out) = run_adb_with_timeout(&adb, &["connect", &target], PROBE_ADB_TIMEOUT) {
                        let low = out.to_ascii_lowercase();
                        if low.contains("connected to") || low.contains("already connected") {
                            connected_extra = true;
                        }
                    }
                }
            }
        }
    }
    if connected_extra {
        raw = run_adb(&adb, &["devices", "-l"]).unwrap_or_default();
    }

    let mut tagged_devices: Vec<(String, AdbDevice)> = Vec::new();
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
        let mut raw_model = String::new();
        for tok in parts {
            if let Some(m) = tok.strip_prefix("model:") {
                raw_model = m.to_string();
            }
        }

        // Fetch android_id + Android version + proxy + emulator brand in ONE single adb shell round-trip
        let info_cmd = "echo __ID__; settings get secure android_id 2>/dev/null; \
            echo __VER__; getprop ro.build.version.release 2>/dev/null; \
            echo __PROXY__; settings get global http_proxy 2>/dev/null; \
            echo __EMU__; \
            if [ -e /system/bin/ldinit ] || [ -e /system/xbin/ldinit ] || [ -n \"$(getprop init.svc.ldinit)\" ] || [ -n \"$(getprop ro.ld.version)\" ]; then echo 雷电; \
            elif [ -n \"$(getprop ro.mumu.version)\" ] || [ -n \"$(getprop ro.mumu.nemud)\" ] || [ -e /system/bin/nemud ] || [ -e /vendor/bin/nemud ] || [ -d /system/priv-app/MuMu* ]; then echo MuMu; \
            elif [ -n \"$(getprop nox.version)\" ] || [ -e /system/bin/nox-prop ]; then echo 夜神; \
            elif [ -n \"$(getprop ro.bst.version)\" ] || [ -e /system/bin/bstfolderd ]; then echo 蓝叠; \
            elif [ -n \"$(getprop ro.memu.version)\" ]; then echo 逍遥; \
            fi";
        let info_out = run_adb_with_timeout(&adb, &["-s", serial, "shell", info_cmd], PROBE_ADB_TIMEOUT)
            .unwrap_or_default();
        let (android_id, android_ver, current_proxy, mut emu_brand) =
            parse_device_identity_bundle(&info_out);

        if emu_brand.is_empty() {
            if serial.ends_with(":16384")
                || serial.ends_with(":16416")
                || serial.ends_with(":16448")
                || serial.ends_with(":16480")
                || serial.ends_with(":7555")
            {
                emu_brand = "MuMu".to_string();
            } else if serial.ends_with(":62001") {
                emu_brand = "夜神".to_string();
            } else if serial.ends_with(":21503") {
                emu_brand = "逍遥".to_string();
            }
        }

        let base_model = if raw_model.is_empty() {
            serial.to_string()
        } else {
            raw_model
        };
        let mut label_parts: Vec<String> = Vec::new();
        if !emu_brand.is_empty() {
            label_parts.push(emu_brand);
        }
        label_parts.push(base_model);
        if !android_ver.is_empty() {
            label_parts.push(format!("Android {}", android_ver));
        }
        let display_model = label_parts.join(" · ");

        tagged_devices.push((
            android_id,
            AdbDevice {
                serial: serial.to_string(),
                state: state.to_string(),
                model: display_model,
                current_proxy,
            },
        ));
    }

    let devices = deduplicate_discovered_devices(tagged_devices);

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
/// Also recognizes `<own_host_lan_ip>:<emulator_port>` used when MuMu and LDPlayer coexist on port 5555.
pub fn is_local_emulator_serial(serial: &str) -> bool {
    let s = serial.trim();
    if s.starts_with("emulator-") || s.starts_with("127.0.0.1:") || s.starts_with("localhost:") {
        return true;
    }
    if let Some((ip, port_str)) = s.rsplit_once(':') {
        if let Ok(port) = port_str.parse::<u16>() {
            let is_emu_port = matches!(
                port,
                5555 | 5557 | 5559 | 5561 | 16384 | 16416 | 16448 | 16480 | 7555 | 62001 | 21503
            );
            if is_emu_port {
                let lan_ip = pick_best_lan_ip();
                if !lan_ip.is_empty() && ip == lan_ip {
                    return true;
                }
            }
        }
    }
    false
}

/// Forward device localhost:<port> -> host localhost:<port> via `adb reverse`.
pub fn setup_adb_reverse(serial: &str, port: u16, custom_adb: Option<&str>) -> Result<()> {
    let adb = find_adb_path(custom_adb).ok_or_else(|| anyhow!("未找到 adb.exe"))?;
    let spec = format!("tcp:{}", port);
    run_adb(&adb, &["-s", serial, "reverse", &spec, &spec])?;
    Ok(())
}

/// Pure helper to parse `adb reverse --list` output for a specific tcp port.
pub fn parse_reverse_list_has_port(output: &str, port: u16) -> bool {
    let needle = format!("tcp:{}", port);
    output
        .lines()
        .any(|line| line.split_whitespace().any(|tok| tok == needle))
}

/// Check whether `adb reverse tcp:<port>` is currently active on the given device.
pub fn is_adb_reverse_active(serial: &str, port: u16, custom_adb: Option<&str>) -> Result<bool> {
    let adb = find_adb_path(custom_adb).ok_or_else(|| anyhow!("未找到 adb.exe"))?;
    let out = run_adb_with_timeout(&adb, &["-s", serial, "reverse", "--list"], PROBE_ADB_TIMEOUT)?;
    Ok(parse_reverse_list_has_port(&out, port))
}

/// Best-effort removal of `adb reverse tcp:<port>`.
pub fn remove_adb_reverse(serial: &str, port: u16, custom_adb: Option<&str>) {
    if let Some(adb) = find_adb_path(custom_adb) {
        let spec = format!("tcp:{}", port);
        let _ = run_adb_with_timeout(
            &adb,
            &["-s", serial, "reverse", "--remove", &spec],
            PROBE_ADB_TIMEOUT,
        );
    }
}

/// Verify end-to-end reachability from inside the Android emulator to our local proxy
/// BEFORE writing `settings put global http_proxy`, preventing accidental game disconnects.
/// Returns `Ok(true)` if verified by an active in-emulator HTTP probe, `Ok(false)` if
/// the ROM lacks curl/nc/toybox-nc (in which case host listener + reverse list were verified),
/// or `Err` if connectivity definitely failed.
pub fn verify_device_proxy_reachable(
    serial: &str,
    host: &str,
    port: u16,
    is_reverse: bool,
    custom_adb: Option<&str>,
) -> Result<bool> {
    let host_addr = SocketAddr::from(([127, 0, 0, 1], port));
    if TcpStream::connect_timeout(&host_addr, Duration::from_millis(300)).is_err() {
        return Err(anyhow!(
            "本机代理端口 {} 未在监听（已中止写入设备代理，避免断网）",
            port
        ));
    }

    let adb = find_adb_path(custom_adb).ok_or_else(|| anyhow!("未找到 adb.exe"))?;

    if is_reverse {
        let active = is_adb_reverse_active(serial, port, custom_adb)?;
        if !active {
            return Err(anyhow!(
                "模拟器 {} 的 adb reverse 隧道（tcp:{}）未生效",
                serial,
                port
            ));
        }
    }

    // Active HTTP probe from inside Android emulator -> host proxy dedicated probe endpoint.
    // Note: keep stdin open briefly (`; sleep 1`) before EOF because Android toybox `nc` closes
    // immediately on stdin EOF before the HTTP reply returns across `adb reverse`!
    let probe_cmd = format!(
        "if command -v curl >/dev/null 2>&1; then \
           curl -sS --max-time 3 -x http://{h}:{p} http://{probe}/ping 2>/dev/null; \
         elif command -v nc >/dev/null 2>&1; then \
           (printf 'GET http://{probe}/ping HTTP/1.1\\r\\nHost: {probe}\\r\\nConnection: close\\r\\n\\r\\n'; sleep 1) | (nc -w 3 {h} {p} 2>/dev/null || nc {h} {p} 2>/dev/null); \
         elif command -v toybox >/dev/null 2>&1 && toybox nc --help >/dev/null 2>&1; then \
           (printf 'GET http://{probe}/ping HTTP/1.1\\r\\nHost: {probe}\\r\\nConnection: close\\r\\n\\r\\n'; sleep 1) | (toybox nc -w 3 {h} {p} 2>/dev/null || toybox nc {h} {p} 2>/dev/null); \
         elif command -v busybox >/dev/null 2>&1; then \
           (printf 'GET http://{probe}/ping HTTP/1.1\\r\\nHost: {probe}\\r\\nConnection: close\\r\\n\\r\\n'; sleep 1) | (busybox nc -w 3 {h} {p} 2>/dev/null || busybox nc {h} {p} 2>/dev/null); \
         else \
           echo __NO_PROBE_TOOL__; \
         fi",
        h = host,
        p = port,
        probe = PROXY_PROBE_HOST
    );

    match run_adb_with_timeout(&adb, &["-s", serial, "shell", &probe_cmd], PROBE_ADB_TIMEOUT) {
        Ok(out) => {
            if out.contains(PROXY_PROBE_RESPONSE) {
                Ok(true)
            } else if out.contains("__NO_PROBE_TOOL__") {
                Ok(false)
            } else {
                Err(anyhow!(
                    "模拟器无法访问代理 {}:{}（探活未返回预期响应，可能被防火墙拦截或隧道异常）",
                    host,
                    port
                ))
            }
        }
        Err(e) => Err(anyhow!(
            "模拟器连通性探活失败（{}:{}）：{}",
            host,
            port,
            e
        )),
    }
}

/// Check whether our CA cert (`<hash>.0`) is actually active in the device's system cacerts:
/// - On Android 14/15 (where `/apex/com.android.conscrypt/cacerts` exists), apps read ONLY APEX cacerts,
///   so we MUST verify `/apex/com.android.conscrypt/cacerts/<hash>.0` (prevents false positive from `/system`).
/// - On Android 7–13 (no APEX cacerts dir), verify `/system/etc/security/cacerts/<hash>.0`.
pub fn is_system_cert_installed(
    serial: &str,
    cert_path: &Path,
    custom_adb: Option<&str>,
) -> Result<bool> {
    let adb = find_adb_path(custom_adb).ok_or_else(|| anyhow!("未找到 adb.exe"))?;
    let cert_pem = std::fs::read_to_string(cert_path)?;
    let hash_name = android_cert_hash_name(&cert_pem)?;
    let check_cmd = format!(
        "if [ -d /apex/com.android.conscrypt/cacerts ]; then \
           if [ -s /apex/com.android.conscrypt/cacerts/{n} ]; then echo YES; else echo NO; fi; \
         else \
           if [ -s /system/etc/security/cacerts/{n} ]; then echo YES; else echo NO; fi; \
         fi",
        n = hash_name
    );
    let out = run_adb_with_timeout(&adb, &["-s", serial, "shell", &check_cmd], PROBE_ADB_TIMEOUT)?;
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

#[derive(Debug, Clone)]
pub struct CertInstallOutcome {
    pub method: String,
    pub message: String,
    pub restarted_adbd: bool,
}

fn wait_for_device_ready(adb: &Path, serial: &str, max_wait: Duration) -> bool {
    let start = Instant::now();
    while start.elapsed() < max_wait {
        if let Ok(state) = run_adb_with_timeout(adb, &["-s", serial, "get-state"], Duration::from_secs(2)) {
            if state.trim() == "device" {
                return true;
            }
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    false
}

/// Build the POSIX LF-only shell script pushed to `/data/local/tmp/fgo_install_cert.sh`.
/// Pushing a script file completely eliminates Windows/adb/su shell-quoting bugs and
/// supports read-only `/system` (LDPlayer without "系统盘可写入") AND Android 14/15 APEX via tmpfs overlay.
pub fn build_cert_install_script(remote_tmp_cert: &str, hash_name: &str) -> String {
    format!(
        "#!/system/bin/sh\n\
SRC=\"{src}\"\n\
NAME=\"{name}\"\n\
if [ ! -s \"$SRC\" ]; then\n\
  echo \"CERT_ERR=missing_src\"\n\
  exit 1\n\
fi\n\
\n\
install_dir_with_tmpfs() {{\n\
  TARGET=\"$1\"\n\
  STAGE=\"$2\"\n\
  LABEL=\"$3\"\n\
  rm -rf \"$STAGE\" 2>/dev/null\n\
  mkdir -p \"$STAGE\" || return 1\n\
  cp \"$TARGET\"/* \"$STAGE\"/ 2>/dev/null\n\
  CNT=$(ls \"$STAGE\" 2>/dev/null | wc -l)\n\
  if [ \"$CNT\" -lt 5 ]; then\n\
    rm -rf \"$STAGE\" 2>/dev/null\n\
    return 1\n\
  fi\n\
  cp \"$SRC\" \"$STAGE/$NAME\" || {{ rm -rf \"$STAGE\" 2>/dev/null; return 1; }}\n\
  if mount -t tmpfs -o mode=755 tmpfs \"$TARGET\" 2>/dev/null; then\n\
    cp \"$STAGE\"/* \"$TARGET\"/ 2>/dev/null\n\
    chmod 644 \"$TARGET\"/* 2>/dev/null\n\
    chown 0:0 \"$TARGET\"/* 2>/dev/null\n\
    chcon -R u:object_r:system_file:s0 \"$TARGET\" 2>/dev/null\n\
    rm -rf \"$STAGE\" 2>/dev/null\n\
    if [ -s \"$TARGET/$NAME\" ]; then\n\
      echo \"CERT_METHOD=$LABEL\"\n\
      return 0\n\
    fi\n\
  fi\n\
  rm -rf \"$STAGE\" 2>/dev/null\n\
  return 1\n\
}}\n\
\n\
APEX_NEEDED=0\n\
APEX_DONE=0\n\
SYS_DONE=0\n\
\n\
if [ -d /apex/com.android.conscrypt/cacerts ]; then\n\
  APEX_NEEDED=1\n\
  if cp \"$SRC\" \"/apex/com.android.conscrypt/cacerts/$NAME\" 2>/dev/null && [ -s \"/apex/com.android.conscrypt/cacerts/$NAME\" ]; then\n\
    chmod 644 \"/apex/com.android.conscrypt/cacerts/$NAME\" 2>/dev/null\n\
    chcon u:object_r:system_file:s0 \"/apex/com.android.conscrypt/cacerts/$NAME\" 2>/dev/null\n\
    echo \"CERT_METHOD=apex_direct\"\n\
    APEX_DONE=1\n\
  elif install_dir_with_tmpfs /apex/com.android.conscrypt/cacerts /data/local/tmp/fgo_cacerts_apex apex_tmpfs; then\n\
    APEX_DONE=1\n\
  fi\n\
fi\n\
\n\
if [ -d /system/etc/security/cacerts ]; then\n\
  if cp \"$SRC\" \"/system/etc/security/cacerts/$NAME\" 2>/dev/null && [ -s \"/system/etc/security/cacerts/$NAME\" ]; then\n\
    chmod 644 \"/system/etc/security/cacerts/$NAME\" 2>/dev/null\n\
    chown 0:0 \"/system/etc/security/cacerts/$NAME\" 2>/dev/null\n\
    chcon u:object_r:system_file:s0 \"/system/etc/security/cacerts/$NAME\" 2>/dev/null\n\
    echo \"CERT_METHOD=sys_direct\"\n\
    SYS_DONE=1\n\
  else\n\
    mount -o rw,remount /system 2>/dev/null\n\
    mount -o rw,remount / 2>/dev/null\n\
    if cp \"$SRC\" \"/system/etc/security/cacerts/$NAME\" 2>/dev/null && [ -s \"/system/etc/security/cacerts/$NAME\" ]; then\n\
      chmod 644 \"/system/etc/security/cacerts/$NAME\" 2>/dev/null\n\
      chown 0:0 \"/system/etc/security/cacerts/$NAME\" 2>/dev/null\n\
      chcon u:object_r:system_file:s0 \"/system/etc/security/cacerts/$NAME\" 2>/dev/null\n\
      echo \"CERT_METHOD=sys_remount\"\n\
      SYS_DONE=1\n\
    elif install_dir_with_tmpfs /system/etc/security/cacerts /data/local/tmp/fgo_cacerts_sys sys_tmpfs; then\n\
      SYS_DONE=1\n\
    fi\n\
  fi\n\
fi\n\
\n\
if [ \"$APEX_NEEDED\" = \"1\" ]; then\n\
  if [ \"$APEX_DONE\" = \"1\" ]; then exit 0; fi\n\
  echo \"CERT_ERR=apex_not_writable\"\n\
  exit 1\n\
fi\n\
if [ \"$SYS_DONE\" = \"1\" ]; then\n\
  exit 0\n\
fi\n\
echo \"CERT_ERR=no_writable_cacerts\"\n\
exit 1\n",
        src = remote_tmp_cert,
        name = hash_name
    )
}

fn parse_cert_method(script_output: &str) -> String {
    for line in script_output.lines() {
        if let Some(m) = line.trim().strip_prefix("CERT_METHOD=") {
            return m.trim().to_string();
        }
    }
    "system".to_string()
}

fn format_cert_method_label(method: &str) -> &'static str {
    match method {
        "apex_direct" => "Android 14/15 系统证书目录",
        "apex_tmpfs" => "Android 14/15 内存挂载（tmpfs）",
        "sys_tmpfs" => "内存挂载（tmpfs，无需开启系统盘可写入）",
        "sys_remount" => "系统目录重挂写入",
        "sys_direct" => "系统证书目录",
        _ => "系统证书目录",
    }
}

/// Push CA cert to Android system cacerts via ADB (supports LDPlayer, MuMu 12/15, Nox, BlueStacks, MEmu, Android 7–15).
/// Avoids unnecessary `adb root` restarts (which would drop `adb reverse` tunnels), uses a pushed POSIX script
/// to eliminate `su -c` quoting bugs, and falls back to tmpfs overlay when `/system` is mounted read-only.
pub fn install_system_cert(
    serial: &str,
    cert_path: &Path,
    custom_adb: Option<&str>,
) -> Result<CertInstallOutcome> {
    let adb = find_adb_path(custom_adb).ok_or_else(|| anyhow!("未找到 adb.exe"))?;
    let cert_pem = std::fs::read_to_string(cert_path)?;
    let hash_name = android_cert_hash_name(&cert_pem)?;
    let remote_tmp_cert = format!("/data/local/tmp/{}", hash_name);
    let remote_tmp_script = "/data/local/tmp/fgo_install_cert.sh";

    let script_content = build_cert_install_script(&remote_tmp_cert, &hash_name);
    let local_tmp_script = std::env::temp_dir().join(format!(
        "fgo_bond_install_cert_{}.sh",
        std::process::id()
    ));
    std::fs::write(&local_tmp_script, script_content.as_bytes())?;

    let push_payload = |adb_bin: &Path| -> Result<()> {
        run_adb(
            adb_bin,
            &["-s", serial, "push", &cert_path.to_string_lossy(), &remote_tmp_cert],
        )?;
        run_adb(
            adb_bin,
            &[
                "-s",
                serial,
                "push",
                &local_tmp_script.to_string_lossy(),
                remote_tmp_script,
            ],
        )?;
        let _ = run_adb_with_timeout(
            adb_bin,
            &["-s", serial, "shell", "chmod", "755", remote_tmp_script],
            PROBE_ADB_TIMEOUT,
        );
        Ok(())
    };

    let cleanup = |adb_bin: &Path| {
        let _ = run_adb_with_timeout(
            adb_bin,
            &[
                "-s",
                serial,
                "shell",
                "rm",
                "-f",
                &remote_tmp_cert,
                remote_tmp_script,
            ],
            PROBE_ADB_TIMEOUT,
        );
        let _ = std::fs::remove_file(&local_tmp_script);
    };

    if let Err(e) = push_payload(&adb) {
        cleanup(&adb);
        return Err(anyhow!("推送证书临时文件到模拟器失败：{}", e));
    }

    let mut restarted_adbd = false;
    let mut last_out = String::new();
    let mut ran_privileged = false;

    // 1. Check if adbd is ALREADY root (uid=0) -> zero restart!
    let shell_id = run_adb_with_timeout(&adb, &["-s", serial, "shell", "id"], PROBE_ADB_TIMEOUT)
        .unwrap_or_default();
    if shell_id.contains("uid=0") {
        ran_privileged = true;
        if let Ok(out) = run_adb(&adb, &["-s", serial, "shell", "sh", remote_tmp_script]) {
            last_out = out;
        }
    }

    // 2. If not installed yet, try `su` BEFORE `adb root` (LDPlayer / Nox / Magisk / MEmu path, zero adbd restart!)
    if !is_system_cert_installed(serial, cert_path, custom_adb).unwrap_or(false) {
        let su_c_id = run_adb_with_timeout(
            &adb,
            &["-s", serial, "shell", "su -c id"],
            PROBE_ADB_TIMEOUT,
        )
        .unwrap_or_default();
        if su_c_id.contains("uid=0") {
            ran_privileged = true;
            let cmd = format!("su -c 'sh {}'", remote_tmp_script);
            if let Ok(out) = run_adb(&adb, &["-s", serial, "shell", &cmd]) {
                last_out = out;
            }
        }
    }

    if !is_system_cert_installed(serial, cert_path, custom_adb).unwrap_or(false) {
        let su_0_id = run_adb_with_timeout(
            &adb,
            &["-s", serial, "shell", "su 0 id"],
            PROBE_ADB_TIMEOUT,
        )
        .unwrap_or_default();
        if su_0_id.contains("uid=0") {
            ran_privileged = true;
            let cmd = format!("su 0 sh {}", remote_tmp_script);
            if let Ok(out) = run_adb(&adb, &["-s", serial, "shell", &cmd]) {
                last_out = out;
            }
        }
    }

    // 3. Only if direct root and `su` did NOT succeed (e.g., MuMu 12/15 before `adb root`), try `adb root`
    if !is_system_cert_installed(serial, cert_path, custom_adb).unwrap_or(false) {
        if let Ok(root_out) = run_adb_with_timeout(&adb, &["-s", serial, "root"], Duration::from_secs(6)) {
            if root_out.contains("restarting") || root_out.contains("already running as root") {
                if root_out.contains("restarting") {
                    restarted_adbd = true;
                    let _ = wait_for_device_ready(&adb, serial, Duration::from_secs(6));
                    let _ = push_payload(&adb);
                }
                ran_privileged = true;
                if let Ok(out) = run_adb(&adb, &["-s", serial, "shell", "sh", remote_tmp_script]) {
                    last_out = out;
                }
            }
        }
    }

    let installed = is_system_cert_installed(serial, cert_path, custom_adb).unwrap_or(false);
    cleanup(&adb);

    if installed {
        let method = parse_cert_method(&last_out);
        let label = format_cert_method_label(&method);
        return Ok(CertInstallOutcome {
            method: method.clone(),
            message: format!("已通过{}注入系统证书 {} 到 {}", label, hash_name, serial),
            restarted_adbd,
        });
    }

    if !ran_privileged {
        Err(anyhow!(
            "推送系统证书失败：当前模拟器未开启 Root 权限（请在模拟器设置 → 其他设置中开启 Root 权限后重试，无需开启系统盘可写入）"
        ))
    } else {
        Err(anyhow!(
            "推送系统证书失败：已获得 Root 但系统证书目录不可写且内存挂载失败。请在模拟器设置中确认已开启 Root 权限或系统盘可写入。"
        ))
    }
}

/// Returns true only for known FGO Android package names (safe allowlist for detection & restart).
pub fn is_allowed_fgo_package(pkg: &str) -> bool {
    let p = pkg.trim();
    if p.is_empty() || p.contains(':') || !p.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'_') {
        return false;
    }
    p == "com.bilibili.fatego"
        || p.starts_with("com.bilibili.fatego.")
        || p == "com.bilibili.fgo"
        || p.starts_with("com.bilibili.fgo.")
        || p == "com.aniplex.fategrandorder"
        || p.starts_with("com.aniplex.fategrandorder.")
        || p == "com.komoe.fgomycard"
        || p == "com.xiaomeng.fategrandorder"
}

/// Pure helper to extract unique running FGO package names from `ps -A` / `ps` output.
pub fn parse_running_fgo_packages_from_ps(ps_output: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut result = Vec::new();
    for line in ps_output.lines() {
        let Some(last_tok) = line.split_whitespace().last() else {
            continue;
        };
        let base = last_tok.split(':').next().unwrap_or(last_tok);
        if is_allowed_fgo_package(base) && seen.insert(base.to_string()) {
            result.push(base.to_string());
        }
    }
    result.sort();
    result
}

/// Detect currently running FGO game processes on the emulator (CN / JP / EN / TW).
pub fn detect_running_fgo_packages(serial: &str, custom_adb: Option<&str>) -> Vec<String> {
    let Some(adb) = find_adb_path(custom_adb) else {
        return Vec::new();
    };
    let out = run_adb_with_timeout(
        &adb,
        &["-s", serial, "shell", "ps -A 2>/dev/null || ps"],
        PROBE_ADB_TIMEOUT,
    )
    .unwrap_or_default();
    parse_running_fgo_packages_from_ps(&out)
}

/// Parse combined shell health output (`__CERT__`, `__PROXY__`, `__PS__`) from `inspect_device_health`.
pub fn parse_device_health_bundle(out: &str) -> (bool, String, Vec<String>) {
    let mut section = "";
    let mut cert_installed = false;
    let mut current_proxy = String::new();
    let mut ps_lines = String::new();

    for line in out.lines() {
        let trimmed = line.trim();
        match trimmed {
            "__CERT__" => {
                section = "cert";
                continue;
            }
            "__PROXY__" => {
                section = "proxy";
                continue;
            }
            "__PS__" => {
                section = "ps";
                continue;
            }
            _ => {}
        }
        match section {
            "cert" => {
                if trimmed == "YES" {
                    cert_installed = true;
                }
            }
            "proxy" => {
                if current_proxy.is_empty()
                    && !trimmed.is_empty()
                    && trimmed != "null"
                    && trimmed != ":0"
                {
                    current_proxy = trimmed.to_string();
                }
            }
            "ps" => {
                ps_lines.push_str(line);
                ps_lines.push('\n');
            }
            _ => {}
        }
    }

    let running_fgo = parse_running_fgo_packages_from_ps(&ps_lines);
    (cert_installed, current_proxy, running_fgo)
}

/// Inspect cert status, current proxy, reverse tunnel, and running FGO packages in a minimal
/// number of ADB calls (1 combined `adb shell` + optional 1 `adb reverse --list`).
pub fn inspect_device_health(
    serial: &str,
    cert_path: &Path,
    proxy_port: u16,
    custom_adb: Option<&str>,
) -> crate::models::AdbDeviceHealth {
    let is_local = is_local_emulator_serial(serial);
    let Some(adb) = find_adb_path(custom_adb) else {
        return crate::models::AdbDeviceHealth {
            serial: serial.to_string(),
            cert_installed: false,
            cert_check_error: Some("未找到 adb.exe".to_string()),
            reverse_active: false,
            current_proxy: String::new(),
            running_fgo_packages: Vec::new(),
            is_local_emulator: is_local,
            adb_path: None,
        };
    };

    let adb_path_str = Some(adb.to_string_lossy().to_string());
    let hash_name = std::fs::read_to_string(cert_path)
        .ok()
        .and_then(|pem| android_cert_hash_name(&pem).ok());

    let (cert_installed, cert_check_error, current_proxy, running_fgo_packages) = match hash_name {
        Some(hash) => {
            let cmd = format!(
                "echo __CERT__; \
                 if [ -d /apex/com.android.conscrypt/cacerts ]; then \
                   if [ -s /apex/com.android.conscrypt/cacerts/{n} ]; then echo YES; else echo NO; fi; \
                 else \
                   if [ -s /system/etc/security/cacerts/{n} ]; then echo YES; else echo NO; fi; \
                 fi; \
                 echo __PROXY__; \
                 settings get global http_proxy 2>/dev/null; \
                 echo __PS__; \
                 ps -A 2>/dev/null || ps",
                n = hash
            );
            match run_adb_with_timeout(&adb, &["-s", serial, "shell", &cmd], PROBE_ADB_TIMEOUT) {
                Ok(out) => {
                    let (cert_ok, proxy, pkgs) = parse_device_health_bundle(&out);
                    (cert_ok, None, proxy, pkgs)
                }
                Err(e) => (false, Some(e.to_string()), String::new(), Vec::new()),
            }
        }
        None => (
            false,
            Some("无法读取本地 CA 证书哈希".to_string()),
            String::new(),
            Vec::new(),
        ),
    };

    let reverse_active = if is_local && proxy_port > 0 {
        run_adb_with_timeout(&adb, &["-s", serial, "reverse", "--list"], PROBE_ADB_TIMEOUT)
            .map(|out| parse_reverse_list_has_port(&out, proxy_port))
            .unwrap_or(false)
    } else {
        false
    };

    crate::models::AdbDeviceHealth {
        serial: serial.to_string(),
        cert_installed,
        cert_check_error,
        reverse_active,
        current_proxy,
        running_fgo_packages,
        is_local_emulator: is_local,
        adb_path: adb_path_str,
    }
}

/// Force-stop and relaunch an FGO app so Android reloads newly injected system CA certificates.
pub fn restart_fgo_app(serial: &str, package_name: &str, custom_adb: Option<&str>) -> Result<String> {
    let pkg = package_name.trim();
    if !is_allowed_fgo_package(pkg) {
        return Err(anyhow!("不支持的应用包名：{}", pkg));
    }
    let adb = find_adb_path(custom_adb).ok_or_else(|| anyhow!("未找到 adb.exe"))?;
    run_adb_with_timeout(&adb, &["-s", serial, "shell", "am", "force-stop", pkg], PROBE_ADB_TIMEOUT)?;
    std::thread::sleep(Duration::from_millis(450));
    run_adb_with_timeout(
        &adb,
        &[
            "-s",
            serial,
            "shell",
            "monkey",
            "-p",
            pkg,
            "-c",
            "android.intent.category.LAUNCHER",
            "1",
        ],
        DEFAULT_ADB_TIMEOUT,
    )?;
    Ok(format!("已重启 FGO（{}），新系统证书已生效，请在游戏内登录同步", pkg))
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

    #[test]
    fn test_parse_reverse_list_has_port() {
        let out = "UsbFfs tcp:8888 tcp:8888\nUsbFfs tcp:9090 tcp:9090\n";
        assert!(parse_reverse_list_has_port(out, 8888));
        assert!(parse_reverse_list_has_port(out, 9090));
        assert!(!parse_reverse_list_has_port(out, 888));
        assert!(!parse_reverse_list_has_port("", 8888));
    }

    #[test]
    fn test_fgo_package_detection_and_allowlist() {
        assert!(is_allowed_fgo_package("com.bilibili.fatego"));
        assert!(is_allowed_fgo_package("com.bilibili.fatego.huawei"));
        assert!(is_allowed_fgo_package("com.bilibili.fgo"));
        assert!(is_allowed_fgo_package("com.bilibili.fgo.huawei"));
        assert!(is_allowed_fgo_package("com.aniplex.fategrandorder"));
        assert!(is_allowed_fgo_package("com.aniplex.fategrandorder.en"));
        assert!(!is_allowed_fgo_package("com.bilibili.fatego:pushservice"));
        assert!(!is_allowed_fgo_package("com.android.settings"));
        assert!(!is_allowed_fgo_package("com.bilibili.fatego; rm -rf /"));

        let ps_out = "\
USER           PID  PPID     VSZ    RSS WCHAN            ADDR S NAME
u0_a52        2410  1502 4521000 321000 0                   0 S com.bilibili.fatego
u0_a52        2512  1502 1521000  82000 0                   0 S com.bilibili.fatego:pushservice
u0_a60        3100  1502 3800000 290000 0                   0 S com.aniplex.fategrandorder
u0_a10        1200  1502  900000  30000 0                   0 S com.android.systemui
";
        assert_eq!(
            parse_running_fgo_packages_from_ps(ps_out),
            vec![
                "com.aniplex.fategrandorder".to_string(),
                "com.bilibili.fatego".to_string()
            ]
        );
    }

    #[test]
    fn test_derive_adb_candidates_from_custom_emulator_path() {
        let mumu_exe = PathBuf::from(r"Z:\Games\Custom\MuMuPlayer\nx_device\15.0\shell\MuMuNxDevice.exe");
        let cands = derive_adb_candidates_from_exe_path(&mumu_exe);
        assert!(cands.contains(&PathBuf::from(
            r"Z:\Games\Custom\MuMuPlayer\nx_device\15.0\shell\adb.exe"
        )));
        assert!(cands.contains(&PathBuf::from(
            r"Z:\Games\Custom\MuMuPlayer\nx_main\adb.exe"
        )));

        let ld_exe = PathBuf::from(r"G:\MyEmulators\LD9\dnplayer.exe");
        let ld_cands = derive_adb_candidates_from_exe_path(&ld_exe);
        assert!(ld_cands.contains(&PathBuf::from(r"G:\MyEmulators\LD9\adb.exe")));
    }

    #[test]
    fn test_deduplicate_discovered_devices_prefers_dedicated_mumu_port() {
        let items = vec![
            (
                "same-mumu-id".to_string(),
                AdbDevice {
                    serial: "emulator-5554".into(),
                    state: "device".into(),
                    model: "MuMu · V2366GA · Android 15".into(),
                    current_proxy: "".into(),
                },
            ),
            (
                "same-mumu-id".to_string(),
                AdbDevice {
                    serial: "127.0.0.1:16384".into(),
                    state: "device".into(),
                    model: "MuMu · V2366GA · Android 15".into(),
                    current_proxy: "".into(),
                },
            ),
            (
                "ldplayer-id".to_string(),
                AdbDevice {
                    serial: "192.168.1.103:5555".into(),
                    state: "device".into(),
                    model: "雷电 · V2324A · Android 9".into(),
                    current_proxy: "127.0.0.1:8888".into(),
                },
            ),
        ];
        let deduped = deduplicate_discovered_devices(items);
        assert_eq!(deduped.len(), 2);
        assert_eq!(deduped[0].serial, "127.0.0.1:16384");
        assert_eq!(deduped[1].serial, "192.168.1.103:5555");
    }

    #[test]
    fn test_build_cert_install_script_is_lf_only_and_keeps_source() {
        let script = build_cert_install_script("/data/local/tmp/abcd1234.0", "abcd1234.0");
        assert!(!script.contains('\r'), "script must use LF line endings for Android sh");
        assert!(script.contains("install_dir_with_tmpfs"));
        assert!(script.contains("/apex/com.android.conscrypt/cacerts"));
        assert!(script.contains("/system/etc/security/cacerts"));
        assert!(script.contains("APEX_NEEDED=1"));
        assert!(script.contains("CERT_ERR=apex_not_writable"));
        assert!(!script.contains("rm -f \"$SRC\""), "script must not delete source cert before fallback attempts");
    }

    #[test]
    fn test_parse_device_health_bundle() {
        let raw = "\
__CERT__
YES
__PROXY__
127.0.0.1:8888
__PS__
u0_a52 2410 1502 0 0 0 0 S com.bilibili.fgo
u0_a52 2512 1502 0 0 0 0 S com.bilibili.fgo:push
";
        let (cert, proxy, pkgs) = parse_device_health_bundle(raw);
        assert!(cert);
        assert_eq!(proxy, "127.0.0.1:8888");
        assert_eq!(pkgs, vec!["com.bilibili.fgo".to_string()]);

        let raw_clean = "__CERT__\nNO\n__PROXY__\nnull\n__PS__\n";
        let (cert2, proxy2, pkgs2) = parse_device_health_bundle(raw_clean);
        assert!(!cert2);
        assert_eq!(proxy2, "");
        assert!(pkgs2.is_empty());
    }
}
