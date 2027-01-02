use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, RwLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

static TMP_SEQ: AtomicU64 = AtomicU64::new(1);

const MANAGED_SUBDIR_NAME: &str = "fgo_img_cache";
const MANIFEST_FILE_NAME: &str = ".fgo_cache_manifest.txt";
const KNOWN_CACHE_TOP_DIRS: &[&str] = &[
    "Faces",
    "CharaGraph",
    "Items",
    "Equip",
    "CommandCodes",
    "CommandGraph",
    "SkillIcons",
    "Enemys",
    "Servants",
    "CharaFigure",
    "CharaIcon",
    "ClassIcons",
    "MasterFigure",
];

fn is_valid_non_empty_file(path: &Path) -> bool {
    std::fs::metadata(path)
        .map(|m| m.is_file() && m.len() > 0)
        .unwrap_or(false)
}

fn normalize_rel_key(rel: &Path) -> String {
    rel.to_string_lossy().replace('\\', "/")
}

fn load_manifest(dir: &Path) -> HashSet<String> {
    let path = dir.join(MANIFEST_FILE_NAME);
    let Ok(text) = std::fs::read_to_string(path) else {
        return HashSet::new();
    };
    text.lines()
        .map(|l| l.trim())
        .filter(|l| !l.is_empty())
        .map(|l| l.to_string())
        .collect()
}

fn append_manifest_entry(dir: &Path, rel_path: &str) -> std::io::Result<()> {
    use std::io::Write;
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join(MANIFEST_FILE_NAME))?;
    writeln!(file, "{}", rel_path.replace('\\', "/"))
}

fn is_known_atlas_cache_rel(rel_key: &str) -> bool {
    let mut parts = rel_key.split('/');
    let Some(first) = parts.next() else {
        return false;
    };
    if parts.next().is_none() {
        return false;
    }
    if !KNOWN_CACHE_TOP_DIRS
        .iter()
        .any(|k| k.eq_ignore_ascii_case(first))
    {
        return false;
    }
    let low = rel_key.to_lowercase();
    low.ends_with(".png")
        || low.ends_with(".jpg")
        || low.ends_with(".jpeg")
        || low.ends_with(".webp")
}

/// Strictly checks whether `rel_key` is an app-managed cache entry (R01).
/// Only files explicitly recorded in `.fgo_cache_manifest.txt` are eligible for
/// deletion, migration, or managed stats — unregistered user images in `Faces/`
/// or `Items/` are never claimed or deleted.
fn is_managed_cache_rel(rel_key: &str, manifest: &HashSet<String>) -> bool {
    if rel_key == MANIFEST_FILE_NAME {
        return false;
    }
    if rel_key.contains(".tmp.")
        || rel_key.ends_with(".migrate.tmp")
        || rel_key.ends_with(".import.tmp")
    {
        return false;
    }
    manifest.contains(rel_key)
}

/// Compare two files byte-for-byte after checking file lengths (R05).
fn files_have_identical_bytes(a: &Path, b: &Path) -> Result<bool> {
    use std::io::Read;
    let ma = std::fs::metadata(a)?;
    let mb = std::fs::metadata(b)?;
    if !ma.is_file() || !mb.is_file() || ma.len() != mb.len() {
        return Ok(false);
    }
    let mut fa = std::fs::File::open(a)?;
    let mut fb = std::fs::File::open(b)?;
    let mut buf_a = [0u8; 16 * 1024];
    let mut buf_b = [0u8; 16 * 1024];
    loop {
        let na = fa.read(&mut buf_a)?;
        if na == 0 {
            let nb = fb.read(&mut buf_b[..1])?;
            return Ok(nb == 0);
        }
        let mut read_b = 0usize;
        while read_b < na {
            let nb = fb.read(&mut buf_b[read_b..na])?;
            if nb == 0 {
                return Ok(false);
            }
            read_b += nb;
        }
        if buf_a[..na] != buf_b[..na] {
            return Ok(false);
        }
    }
}

/// Unified exclusive operation state shared by download preparation, active download,
/// zip pack import, directory migration, and cache clearing (R12).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CacheOpKind {
    Idle,
    PreparingDownload,
    Downloading,
    Importing,
    Migrating,
    Clearing,
}

impl CacheOpKind {
    fn busy_message(self) -> &'static str {
        match self {
            CacheOpKind::Idle => "",
            CacheOpKind::PreparingDownload => "正在准备离线图片下载任务，请稍候",
            CacheOpKind::Downloading => "正在进行离线图片下载，请先停止或等待下载完成",
            CacheOpKind::Importing => "正在导入离线图片包，请等待导入完成",
            CacheOpKind::Migrating => "正在迁移图片缓存目录，请等待迁移完成",
            CacheOpKind::Clearing => "正在清空本地图片缓存，请稍候",
        }
    }
}

pub struct CacheOpGuard {
    state: Arc<(Mutex<CacheOpKind>, Condvar)>,
}

impl CacheOpGuard {
    pub fn transition(&self, next: CacheOpKind) {
        let (lock, cvar) = &*self.state;
        let mut st = lock.lock().unwrap();
        *st = next;
        cvar.notify_all();
    }
}

impl Drop for CacheOpGuard {
    fn drop(&mut self) {
        let (lock, cvar) = &*self.state;
        let mut st = lock.lock().unwrap();
        *st = CacheOpKind::Idle;
        cvar.notify_all();
    }
}

const ATLAS_JP_STATIC: &str = "https://static.atlasacademy.io/JP";
const ATLAS_CN_STATIC: &str = "https://static.atlasacademy.io/CN";

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImagePackImportResult {
    pub imported: u32,
    pub skipped: u32,
    pub ignored: u32,
    pub imported_bytes: u64,
    pub total_cached_files: u64,
    pub total_cached_bytes: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImagePackImportProgress {
    pub running: bool,
    pub done: u32,
    pub total: u32,
    pub imported: u32,
    pub skipped: u32,
    pub ignored: u32,
    pub finished: bool,
}

/// Normalize a zip entry name into a safe Atlas cache relative path (`Faces/...`, `Items/...`, etc.).
/// Strips any optional top-level wrapper folder (e.g. `FGO基础图标离线包/Faces/f_1001000.png` -> `Faces/f_1001000.png`)
/// and rejects path traversal (`..`, drive letters) or non-image / non-Atlas files.
fn extract_atlas_rel_from_zip_entry(raw_name: &str) -> Option<String> {
    let normalized = raw_name.replace('\\', "/");
    if normalized.ends_with('/') || normalized.contains(':') {
        return None;
    }
    let segments: Vec<&str> = normalized
        .split('/')
        .filter(|s| !s.is_empty() && *s != ".")
        .collect();
    if segments.iter().any(|s| *s == "..") {
        return None;
    }
    let start_idx = segments.iter().position(|seg| {
        KNOWN_CACHE_TOP_DIRS
            .iter()
            .any(|k| k.eq_ignore_ascii_case(seg))
    })?;
    if start_idx + 1 >= segments.len() {
        return None;
    }
    let canonical_top = KNOWN_CACHE_TOP_DIRS
        .iter()
        .find(|k| k.eq_ignore_ascii_case(segments[start_idx]))?;
    let mut rel_parts = Vec::with_capacity(segments.len() - start_idx);
    rel_parts.push(*canonical_top);
    rel_parts.extend_from_slice(&segments[start_idx + 1..]);
    let rel_key = rel_parts.join("/");
    if is_known_atlas_cache_rel(&rel_key) {
        Some(rel_key)
    } else {
        None
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageCacheStats {
    pub cached_files: u64,
    pub total_bytes: u64,
    #[serde(default)]
    pub cache_dir: String,
    #[serde(default)]
    pub is_default_dir: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageCacheMigrateProgress {
    pub running: bool,
    pub done: u64,
    pub total: u64,
    pub finished: bool,
    pub error: Option<String>,
    pub new_dir: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineDownloadProgress {
    pub running: bool,
    pub scope: String,
    pub done: u32,
    pub total: u32,
    pub downloaded: u32,
    pub skipped: u32,
    pub failed: u32,
    pub finished: bool,
    pub cancelled: bool,
}

pub struct ImageCacheManager {
    default_dir: PathBuf,
    cache_dir: Arc<RwLock<PathBuf>>,
    /// Optional read-only flat portable sibling dir (e.g. `<exe_dir>` when `<exe_dir>/Faces/` exists).
    /// Never written to, cleared, or migrated (R01).
    readonly_portable_dir: Option<PathBuf>,
    client: reqwest::Client,
    cancel_flag: Arc<AtomicBool>,
    op_state: Arc<(Mutex<CacheOpKind>, Condvar)>,
    manifest_lock: Arc<Mutex<()>>,
    progress: Arc<Mutex<OfflineDownloadProgress>>,
}

/// Extract clean relative static path from an Atlas Academy static URL.
/// Example: "https://static.atlasacademy.io/CN/CharaGraph/101800/101800b@2.png"
///       -> Some("CharaGraph/101800/101800b@2.png")
pub fn extract_atlas_rel_path(url: &str) -> Option<String> {
    let trimmed = url.trim();
    for prefix in [
        "https://static.atlasacademy.io/CN/",
        "https://static.atlasacademy.io/JP/",
        "https://static.atlasacademy.io/NA/",
        "http://fgoimg.localhost/",
    ] {
        if let Some(rest) = trimmed.strip_prefix(prefix) {
            return sanitize_rel_path(rest);
        }
    }
    None
}

/// Strict path sanitizer preventing directory traversal.
pub fn sanitize_rel_path(raw: &str) -> Option<String> {
    let clean = raw.trim_start_matches('/').split('?').next().unwrap_or("");
    if clean.is_empty() || clean.contains("..") || clean.contains('\\') {
        return None;
    }
    if !clean
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '.' | '_' | '-' | '@'))
    {
        return None;
    }
    Some(clean.to_string())
}

fn guess_content_type(rel_path: &str) -> &'static str {
    let low = rel_path.to_lowercase();
    if low.ends_with(".jpg") || low.ends_with(".jpeg") {
        "image/jpeg"
    } else if low.ends_with(".webp") {
        "image/webp"
    } else {
        "image/png"
    }
}

fn walk_managed_dir_stats(
    root: &Path,
    cur: &Path,
    manifest: &HashSet<String>,
    files: &mut u64,
    bytes: &mut u64,
) {
    let Ok(entries) = std::fs::read_dir(cur) else {
        return;
    };
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_dir() {
            walk_managed_dir_stats(root, &p, manifest, files, bytes);
        } else if let Ok(meta) = entry.metadata() {
            if meta.is_file() {
                if let Ok(rel) = p.strip_prefix(root) {
                    let key = normalize_rel_key(rel);
                    if is_managed_cache_rel(&key, manifest) {
                        *files += 1;
                        *bytes += meta.len();
                    }
                }
            }
        }
    }
}

fn dir_has_unmanaged_entries(root: &Path, cur: &Path, manifest: &HashSet<String>) -> bool {
    let Ok(entries) = std::fs::read_dir(cur) else {
        return false;
    };
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_dir() {
            if let Ok(rel) = p.strip_prefix(root) {
                let first = normalize_rel_key(rel);
                if cur == root
                    && !KNOWN_CACHE_TOP_DIRS
                        .iter()
                        .any(|k| k.eq_ignore_ascii_case(&first))
                {
                    return true;
                }
            }
            if dir_has_unmanaged_entries(root, &p, manifest) {
                return true;
            }
        } else if let Ok(meta) = entry.metadata() {
            if meta.is_file() {
                if let Ok(rel) = p.strip_prefix(root) {
                    let key = normalize_rel_key(rel);
                    if key == MANIFEST_FILE_NAME
                        || key.contains(".tmp.")
                        || key.ends_with(".migrate.tmp")
                    {
                        continue;
                    }
                    if !is_managed_cache_rel(&key, manifest) {
                        return true;
                    }
                }
            }
        }
    }
    false
}

fn normalize_path_cmp(p: &Path) -> String {
    let raw = std::fs::canonicalize(p)
        .unwrap_or_else(|_| p.to_path_buf())
        .to_string_lossy()
        .to_string();
    let trimmed = raw
        .strip_prefix(r"\\?\")
        .unwrap_or(&raw)
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_string();
    #[cfg(target_os = "windows")]
    {
        trimmed.to_lowercase()
    }
    #[cfg(not(target_os = "windows"))]
    {
        trimmed
    }
}

fn paths_overlap(a: &Path, b: &Path) -> bool {
    let na = normalize_path_cmp(a);
    let nb = normalize_path_cmp(b);
    if na == nb {
        return true;
    }
    let sep = if cfg!(target_os = "windows") { '\\' } else { '/' };
    let pa = format!("{}{}", na, sep);
    let pb = format!("{}{}", nb, sep);
    nb.starts_with(&pa) || na.starts_with(&pb)
}

fn collect_managed_relative_files(
    root: &Path,
    cur: &Path,
    manifest: &HashSet<String>,
    out: &mut Vec<PathBuf>,
) {
    let Ok(entries) = std::fs::read_dir(cur) else {
        return;
    };
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_dir() {
            collect_managed_relative_files(root, &p, manifest, out);
        } else if let Ok(meta) = entry.metadata() {
            if meta.is_file() {
                if let Ok(rel) = p.strip_prefix(root) {
                    let key = normalize_rel_key(rel);
                    if is_managed_cache_rel(&key, manifest) {
                        out.push(rel.to_path_buf());
                    }
                }
            }
        }
    }
}

fn remove_empty_managed_subdirs(root: &Path, cur: &Path) {
    let Ok(entries) = std::fs::read_dir(cur) else {
        return;
    };
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_dir() {
            if cur == root {
                let name = entry.file_name();
                let name_str = name.to_string_lossy();
                if !KNOWN_CACHE_TOP_DIRS
                    .iter()
                    .any(|k| k.eq_ignore_ascii_case(&name_str))
                {
                    continue;
                }
            }
            remove_empty_managed_subdirs(root, &p);
            let _ = std::fs::remove_dir(&p);
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum PortableSiblingLayout {
    /// Dedicated isolated `<exe_dir>/fgo_img_cache/` directory.
    Dedicated(PathBuf),
    /// Flat `<exe_dir>/Faces/` next to the executable — strictly read-only lookup source (R01).
    ReadOnlyFlat(PathBuf),
}

/// Detect a portable co-located image cache next to the executable (R01).
/// Dedicated `fgo_img_cache/` can act as an isolated cache dir; flat `Faces/` directly under `exe_dir`
/// is treated ONLY as a read-only lookup source so `exe_dir` itself is never cleared or migrated.
fn detect_portable_sibling_cache_layout(exe_dir: &Path) -> Option<PortableSiblingLayout> {
    let has_any_atlas_subdir = |dir: &Path| {
        KNOWN_CACHE_TOP_DIRS
            .iter()
            .any(|sub| dir.join(sub).is_dir())
    };
    let dedicated = exe_dir.join(MANAGED_SUBDIR_NAME);
    if dedicated.is_dir() && (has_any_atlas_subdir(&dedicated) || dedicated.join(MANIFEST_FILE_NAME).is_file()) {
        return Some(PortableSiblingLayout::Dedicated(dedicated));
    }
    if exe_dir.join("Faces").is_dir() {
        return Some(PortableSiblingLayout::ReadOnlyFlat(exe_dir.to_path_buf()));
    }
    None
}

impl ImageCacheManager {
    #[allow(dead_code)]
    pub fn new(app_data_dir: &Path) -> Self {
        Self::with_custom_dir_and_exe_dir(app_data_dir, None, None)
    }

    pub fn with_custom_dir(app_data_dir: &Path, custom_dir: Option<&str>) -> Self {
        let exe_dir = std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(|d| d.to_path_buf()));
        Self::with_custom_dir_and_exe_dir(app_data_dir, custom_dir, exe_dir.as_deref())
    }

    pub fn with_custom_dir_and_exe_dir(
        app_data_dir: &Path,
        custom_dir: Option<&str>,
        exe_dir: Option<&Path>,
    ) -> Self {
        let default_dir = app_data_dir.join("img_cache");
        let portable_layout = exe_dir.and_then(detect_portable_sibling_cache_layout);
        let custom_path = custom_dir
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .map(PathBuf::from);

        let (active_dir, readonly_portable_dir) = match (custom_path, portable_layout) {
            (Some(custom), Some(PortableSiblingLayout::ReadOnlyFlat(flat))) => {
                let ro = if normalize_path_cmp(&custom) == normalize_path_cmp(&flat) {
                    None
                } else {
                    Some(flat)
                };
                (custom, ro)
            }
            (Some(custom), _) => (custom, None),
            (None, Some(PortableSiblingLayout::Dedicated(dedicated))) => (dedicated, None),
            (None, Some(PortableSiblingLayout::ReadOnlyFlat(flat))) => {
                // Keep flat portable dir read-only; write new caches into isolated default_dir (R01)
                (default_dir.clone(), Some(flat))
            }
            (None, None) => (default_dir.clone(), None),
        };
        let _ = std::fs::create_dir_all(&active_dir);
        let client = reqwest::Client::builder()
            .user_agent("FGOMasterToolkit/0.8")
            .timeout(std::time::Duration::from_secs(25))
            .pool_max_idle_per_host(16)
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            default_dir,
            cache_dir: Arc::new(RwLock::new(active_dir)),
            readonly_portable_dir,
            client,
            cancel_flag: Arc::new(AtomicBool::new(false)),
            op_state: Arc::new((Mutex::new(CacheOpKind::Idle), Condvar::new())),
            manifest_lock: Arc::new(Mutex::new(())),
            progress: Arc::new(Mutex::new(OfflineDownloadProgress::default())),
        }
    }

    pub fn try_begin_op(&self, kind: CacheOpKind) -> Result<CacheOpGuard, String> {
        let (lock, _cvar) = &*self.op_state;
        let mut st = lock.lock().unwrap();
        if *st != CacheOpKind::Idle {
            return Err(st.busy_message().to_string());
        }
        *st = kind;
        Ok(CacheOpGuard {
            state: Arc::clone(&self.op_state),
        })
    }

    #[allow(dead_code)]
    pub fn current_op(&self) -> CacheOpKind {
        let (lock, _) = &*self.op_state;
        *lock.lock().unwrap()
    }

    #[allow(dead_code)]
    pub fn is_busy_mutating(&self) -> bool {
        self.current_op() != CacheOpKind::Idle
    }

    pub fn default_dir(&self) -> PathBuf {
        self.default_dir.clone()
    }

    pub fn current_dir(&self) -> PathBuf {
        self.cache_dir.read().unwrap().clone()
    }

    pub fn local_path(&self, rel_path: &str) -> PathBuf {
        self.current_dir().join(rel_path)
    }

    fn readonly_portable_path(&self, rel_path: &str) -> Option<PathBuf> {
        self.readonly_portable_dir.as_ref().map(|d| d.join(rel_path))
    }

    pub fn stats(&self) -> ImageCacheStats {
        let dir = self.current_dir();
        let manifest = {
            let _ml = self.manifest_lock.lock().unwrap();
            load_manifest(&dir)
        };
        let mut files = 0u64;
        let mut bytes = 0u64;
        walk_managed_dir_stats(&dir, &dir, &manifest, &mut files, &mut bytes);
        let is_default_dir = normalize_path_cmp(&dir) == normalize_path_cmp(&self.default_dir);
        ImageCacheStats {
            cached_files: files,
            total_bytes: bytes,
            cache_dir: dir.to_string_lossy().to_string(),
            is_default_dir,
        }
    }

    pub fn progress(&self) -> OfflineDownloadProgress {
        self.progress.lock().unwrap().clone()
    }

    pub fn cancel_download(&self) {
        self.cancel_flag.store(true, Ordering::SeqCst);
    }

    /// Safely clear ONLY manifest-tracked app-managed cached images inside the active cache directory (R01).
    /// Acquires exclusive `Clearing` state (cancelling & waiting for any active download task to exit first, R12)
    /// so cancelled workers can never recreate files after clearing.
    pub fn clear_cache(&self) -> Result<()> {
        let _guard = {
            let (lock, cvar) = &*self.op_state;
            let mut st = lock.lock().unwrap();
            if *st == CacheOpKind::Downloading {
                self.cancel_flag.store(true, Ordering::SeqCst);
                let deadline = Instant::now() + Duration::from_secs(15);
                while *st == CacheOpKind::Downloading {
                    let now = Instant::now();
                    if now >= deadline {
                        return Err(anyhow::anyhow!("等待离线下载停止超时，请稍后再清空缓存"));
                    }
                    let (next_st, timeout_res) =
                        cvar.wait_timeout(st, deadline - now).unwrap();
                    st = next_st;
                    if timeout_res.timed_out() && *st == CacheOpKind::Downloading {
                        return Err(anyhow::anyhow!("等待离线下载停止超时，请稍后再清空缓存"));
                    }
                }
            }
            if *st != CacheOpKind::Idle {
                return Err(anyhow::anyhow!("{}", st.busy_message()));
            }
            *st = CacheOpKind::Clearing;
            CacheOpGuard {
                state: Arc::clone(&self.op_state),
            }
        };

        let dir = self.current_dir();
        if dir.exists() {
            let _ml = self.manifest_lock.lock().unwrap();
            let manifest = load_manifest(&dir);
            let mut managed_files = Vec::new();
            collect_managed_relative_files(&dir, &dir, &manifest, &mut managed_files);
            for rel in managed_files {
                let _ = std::fs::remove_file(dir.join(rel));
            }
            let _ = std::fs::remove_file(dir.join(MANIFEST_FILE_NAME));
            remove_empty_managed_subdirs(&dir, &dir);
        } else {
            std::fs::create_dir_all(&dir)?;
        }
        Ok(())
    }

    /// Resolve a user-picked target directory into an isolated app-managed cache directory (R01).
    /// Keeps `default_dir` and already-dedicated `fgo_img_cache` paths as-is; otherwise places cache
    /// inside `<chosen>/fgo_img_cache` so unrelated user files in `<chosen>` can never be mixed or deleted.
    fn resolve_managed_target(&self, chosen: PathBuf) -> PathBuf {
        if normalize_path_cmp(&chosen) == normalize_path_cmp(&self.default_dir) {
            return chosen;
        }
        let already_dedicated = chosen
            .file_name()
            .and_then(|n| n.to_str())
            .map(|n| n.eq_ignore_ascii_case(MANAGED_SUBDIR_NAME))
            .unwrap_or(false);
        if already_dedicated {
            return chosen;
        }
        chosen.join(MANAGED_SUBDIR_NAME)
    }

    /// Safely migrate image cache directory to `chosen_dir` (same-volume atomic rename or cross-volume copy+verify+cleanup).
    /// Strictly isolates custom dirs into a dedicated `fgo_img_cache` subdir and ONLY moves app-managed cache files (R01).
    pub fn migrate_cache_dir(
        &self,
        chosen_dir: PathBuf,
        app: Option<&AppHandle>,
    ) -> Result<ImageCacheStats> {
        let _guard = self
            .try_begin_op(CacheOpKind::Migrating)
            .map_err(|msg| anyhow::anyhow!("{}", msg))?;

        let old_dir = self.current_dir();
        if normalize_path_cmp(&old_dir) == normalize_path_cmp(&chosen_dir) {
            return Ok(self.stats());
        }
        if paths_overlap(&old_dir, &chosen_dir) {
            return Err(anyhow::anyhow!(
                "目标目录不能是当前缓存目录的子目录或父目录，请另选独立文件夹"
            ));
        }

        let target_dir = self.resolve_managed_target(chosen_dir);
        if normalize_path_cmp(&old_dir) == normalize_path_cmp(&target_dir) {
            return Ok(self.stats());
        }
        if paths_overlap(&old_dir, &target_dir) {
            return Err(anyhow::anyhow!(
                "目标目录不能是当前缓存目录的子目录或父目录，请另选独立文件夹"
            ));
        }

        // Ensure target directory exists and is writable
        std::fs::create_dir_all(&target_dir)
            .map_err(|e| anyhow::anyhow!("无法创建目标目录 {}: {}", target_dir.display(), e))?;
        let probe = target_dir.join(format!(".fgo_write_probe_{}", std::process::id()));
        std::fs::write(&probe, b"ok")
            .map_err(|e| anyhow::anyhow!("目标目录无写入权限 {}: {}", target_dir.display(), e))?;
        let _ = std::fs::remove_file(&probe);

        let old_manifest = load_manifest(&old_dir);
        let mut rel_files = Vec::new();
        if old_dir.exists() {
            collect_managed_relative_files(&old_dir, &old_dir, &old_manifest, &mut rel_files);
        }
        let total = rel_files.len() as u64;
        let new_dir_str = target_dir.to_string_lossy().to_string();

        if let Some(a) = app {
            let _ = a.emit(
                "img-cache-migrate-progress",
                &ImageCacheMigrateProgress {
                    running: true,
                    done: 0,
                    total,
                    finished: false,
                    error: None,
                    new_dir: new_dir_str.clone(),
                },
            );
        }

        // Fast path: ONLY allow directory rename when old_dir has ZERO unmanaged user files AND target_dir is empty!
        let old_has_unmanaged =
            old_dir.exists() && dir_has_unmanaged_entries(&old_dir, &old_dir, &old_manifest);
        let target_is_empty = std::fs::read_dir(&target_dir)
            .map(|mut it| it.next().is_none())
            .unwrap_or(false);
        let mut fast_moved = false;
        if total > 0 && target_is_empty && !old_has_unmanaged {
            if std::fs::remove_dir(&target_dir).is_ok() {
                if std::fs::rename(&old_dir, &target_dir).is_ok() {
                    fast_moved = true;
                } else {
                    // Cross-volume rename failed; recreate empty target and fall back to copy+verify
                    std::fs::create_dir_all(&target_dir)?;
                }
            }
        }

        if !fast_moved && total > 0 {
            // Pre-flight byte-equality conflict scan BEFORE mutating target or deleting any source (R05)
            for rel in &rel_files {
                let src = old_dir.join(rel);
                let dst = target_dir.join(rel);
                if dst.exists() && !files_have_identical_bytes(&src, &dst)? {
                    return Err(anyhow::anyhow!(
                        "迁移冲突：目标目录已存在内容不同的同名文件 {}，已保留原目录数据",
                        normalize_rel_key(rel)
                    ));
                }
            }

            let mut copied_pairs: Vec<(PathBuf, PathBuf)> = Vec::with_capacity(rel_files.len());
            for (i, rel) in rel_files.iter().enumerate() {
                let src = old_dir.join(rel);
                let dst = target_dir.join(rel);
                if let Some(parent) = dst.parent() {
                    std::fs::create_dir_all(parent)?;
                }
                let src_len = std::fs::metadata(&src)?.len();
                if dst.exists() {
                    if !files_have_identical_bytes(&src, &dst)? {
                        return Err(anyhow::anyhow!("迁移冲突：目标文件已变更 {}", rel.display()));
                    }
                    // Identical bytes permit reuse, but do not transfer ownership of a user file.
                } else {
                    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
                    let tmp_dst = dst.with_extension(format!("migrate.{}.tmp", seq));
                    std::fs::copy(&src, &tmp_dst).map_err(|e| {
                        let _ = std::fs::remove_file(&tmp_dst);
                        anyhow::anyhow!("复制文件 {} 失败: {}", rel.display(), e)
                    })?;
                    let copied_len = std::fs::metadata(&tmp_dst)?.len();
                    if copied_len != src_len || !files_have_identical_bytes(&src, &tmp_dst)? {
                        let _ = std::fs::remove_file(&tmp_dst);
                        return Err(anyhow::anyhow!(
                            "文件内容校验失败: {}",
                            rel.display()
                        ));
                    }
                    if !self.commit_cached_image(&target_dir, &normalize_rel_key(rel), &tmp_dst)?
                        && !files_have_identical_bytes(&src, &dst)?
                    {
                        return Err(anyhow::anyhow!("迁移冲突：目标文件已变更 {}", rel.display()));
                    }
                }
                copied_pairs.push((src, dst));

                let done = (i as u64) + 1;
                if let Some(a) = app {
                    if done % 40 == 0 || done == total {
                        let _ = a.emit(
                            "img-cache-migrate-progress",
                            &ImageCacheMigrateProgress {
                                running: true,
                                done,
                                total,
                                finished: false,
                                error: None,
                                new_dir: new_dir_str.clone(),
                            },
                        );
                    }
                }
            }

            // Switch active directory FIRST before deleting old managed files
            *self.cache_dir.write().unwrap() = target_dir.clone();

            // Safely delete ONLY byte-verified migrated managed files from old directory (R05)
            for (src, dst) in copied_pairs {
                if files_have_identical_bytes(&src, &dst).unwrap_or(false) {
                    let _ = std::fs::remove_file(&src);
                }
            }
            {
                let _ml = self.manifest_lock.lock().unwrap();
                let _ = std::fs::remove_file(old_dir.join(MANIFEST_FILE_NAME));
            }
            remove_empty_managed_subdirs(&old_dir, &old_dir);
            if !old_has_unmanaged
                && std::fs::read_dir(&old_dir)
                    .map(|mut it| it.next().is_none())
                    .unwrap_or(false)
            {
                let _ = std::fs::remove_dir(&old_dir);
            }
        } else {
            // A directory rename already moved its manifest. An empty source owns no target files.
            *self.cache_dir.write().unwrap() = target_dir.clone();
        }

        if let Some(a) = app {
            let _ = a.emit(
                "img-cache-migrate-progress",
                &ImageCacheMigrateProgress {
                    running: false,
                    done: total,
                    total,
                    finished: true,
                    error: None,
                    new_dir: new_dir_str,
                },
            );
        }

        Ok(self.stats())
    }

    async fn fetch_remote_bytes(&self, rel_path: &str) -> Result<Vec<u8>> {
        // Try JP uncensored asset first, fall back to CN for CN-exclusive assets
        let jp_url = format!("{}/{}", ATLAS_JP_STATIC, rel_path);
        let cn_url = format!("{}/{}", ATLAS_CN_STATIC, rel_path);

        for url in [jp_url, cn_url] {
            if let Ok(resp) = self.client.get(&url).send().await {
                if resp.status().is_success() {
                    if let Ok(b) = resp.bytes().await {
                        if !b.is_empty() {
                            return Ok(b.to_vec());
                        }
                    }
                }
            }
        }
        Err(anyhow::anyhow!("Image fetch failed: {}", rel_path))
    }

    /// Publish one staged image and record it before processing another. A concurrent
    /// writer may have already supplied the image, in which case leave ownership alone.
    fn commit_cached_image(&self, dir: &Path, rel: &str, tmp: &Path) -> Result<bool> {
        let _ml = self.manifest_lock.lock().unwrap();
        let dst = dir.join(rel);
        if is_valid_non_empty_file(&dst) {
            std::fs::remove_file(tmp)?;
            return Ok(false);
        }
        if let Err(err) = std::fs::rename(tmp, &dst) {
            let _ = std::fs::remove_file(tmp);
            return Err(err.into());
        }
        if let Err(err) = append_manifest_entry(dir, rel) {
            std::fs::remove_file(&dst).map_err(|rollback| {
                anyhow::anyhow!("登记缓存失败: {}，回滚 {} 失败: {}", err, rel, rollback)
            })?;
            return Err(anyhow::anyhow!("登记缓存失败 {}: {}", rel, err));
        }
        Ok(true)
    }

    async fn persist_bytes(&self, rel_path: &str, bytes: &[u8]) -> Result<bool> {
        if bytes.is_empty() {
            return Err(anyhow::anyhow!("Refusing to persist empty image: {}", rel_path));
        }
        let dir = self.current_dir();
        let path = dir.join(rel_path);
        if let Some(parent) = path.parent() {
            tokio::fs::create_dir_all(parent).await?;
        }
        let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let tmp = path.with_extension(format!("tmp.{}", seq));
        if let Err(e) = tokio::fs::write(&tmp, bytes).await {
            let _ = tokio::fs::remove_file(&tmp).await;
            return Err(e.into());
        }
        // A live fetch can finish during a migration. Never publish it into the old
        // directory after migration has taken its manifest snapshot.
        let op = self.op_state.0.lock().unwrap();
        if matches!(*op, CacheOpKind::Migrating | CacheOpKind::Clearing)
            || dir != self.current_dir()
        {
            let _ = std::fs::remove_file(&tmp);
            return Err(anyhow::anyhow!("缓存目录正在变更，已跳过写入 {}", rel_path));
        }
        if !is_valid_non_empty_file(&tmp) {
            let _ = std::fs::remove_file(&tmp);
            return Err(anyhow::anyhow!("Persisted file verification failed: {}", rel_path));
        }
        self.commit_cached_image(&dir, rel_path, &tmp)
    }

    /// Read from active disk cache, then read-only portable sibling dir (R01), or fetch remote.
    /// Disk persistence errors do not block live rendering.
    pub async fn get_or_fetch(&self, rel_path: &str) -> Result<(Vec<u8>, &'static str)> {
        let content_type = guess_content_type(rel_path);
        let path = self.local_path(rel_path);
        if is_valid_non_empty_file(&path) {
            if let Ok(bytes) = tokio::fs::read(&path).await {
                if !bytes.is_empty() {
                    return Ok((bytes, content_type));
                }
            }
        }
        if let Some(ro_path) = self.readonly_portable_path(rel_path) {
            if is_valid_non_empty_file(&ro_path) {
                if let Ok(bytes) = tokio::fs::read(&ro_path).await {
                    if !bytes.is_empty() {
                        return Ok((bytes, content_type));
                    }
                }
            }
        }

        let bytes = self.fetch_remote_bytes(rel_path).await?;
        let _ = self.persist_bytes(rel_path, &bytes).await;
        Ok((bytes, content_type))
    }

    /// Offline persistence helper: returns Ok(false) if valid non-empty file already exists (skipped),
    /// Ok(true) if freshly fetched & persisted to disk, or Err if fetch OR disk persistence fails.
    pub async fn persist_or_skip_with<F, Fut>(
        &self,
        rel_path: &str,
        fetcher: F,
    ) -> Result<bool>
    where
        F: FnOnce(&str) -> Fut,
        Fut: std::future::Future<Output = Result<Vec<u8>>>,
    {
        let path = self.local_path(rel_path);
        if is_valid_non_empty_file(&path) {
            // Confirm readable
            if let Ok(existing) = tokio::fs::read(&path).await {
                if !existing.is_empty() {
                    return Ok(false);
                }
            }
        }
        if let Some(ro_path) = self.readonly_portable_path(rel_path) {
            if is_valid_non_empty_file(&ro_path) {
                if let Ok(existing) = tokio::fs::read(&ro_path).await {
                    if !existing.is_empty() {
                        return Ok(false);
                    }
                }
            }
        }
        let bytes = fetcher(rel_path).await?;
        if self.cancel_flag.load(Ordering::SeqCst) {
            return Err(anyhow::anyhow!("Offline download cancelled before persist"));
        }
        self.persist_bytes(rel_path, &bytes).await
    }

    /// Spawn concurrent offline batch downloader while holding the exclusive `CacheOpGuard`
    /// from preparation through full worker completion (R12).
    pub fn start_batch_download_with_guard(
        self: &Arc<Self>,
        op_guard: CacheOpGuard,
        scope: String,
        raw_urls: Vec<String>,
        app: AppHandle,
    ) -> OfflineDownloadProgress {
        // Deduplicate & sanitize
        let mut seen = HashSet::new();
        let mut rel_paths = Vec::new();
        for u in raw_urls {
            if let Some(rel) = extract_atlas_rel_path(&u) {
                if seen.insert(rel.clone()) {
                    rel_paths.push(rel);
                }
            }
        }

        self.cancel_flag.store(false, Ordering::SeqCst);
        let total = rel_paths.len() as u32;
        let init = OfflineDownloadProgress {
            running: total > 0,
            scope: scope.clone(),
            done: 0,
            total,
            downloaded: 0,
            skipped: 0,
            failed: 0,
            finished: total == 0,
            cancelled: false,
        };
        *self.progress.lock().unwrap() = init.clone();
        let _ = app.emit("offline-download-progress", &init);

        if total == 0 {
            drop(op_guard);
            return init;
        }

        op_guard.transition(CacheOpKind::Downloading);
        let mgr = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            let _op_guard = op_guard;
            let sem = Arc::new(tokio::sync::Semaphore::new(12));
            let mut handles = Vec::new();

            for rel in rel_paths {
                if mgr.cancel_flag.load(Ordering::SeqCst) {
                    break;
                }
                let Ok(permit) = sem.clone().acquire_owned().await else {
                    break;
                };
                if mgr.cancel_flag.load(Ordering::SeqCst) {
                    drop(permit);
                    break;
                }
                let m = Arc::clone(&mgr);
                let app_c = app.clone();
                handles.push(tokio::spawn(async move {
                    let _permit = permit;
                    let outcome = match m
                        .persist_or_skip_with(&rel, |r| {
                            let m2 = Arc::clone(&m);
                            let r_owned = r.to_string();
                            async move { m2.fetch_remote_bytes(&r_owned).await }
                        })
                        .await
                    {
                        Ok(false) => 0u8, // skipped (valid non-empty file)
                        Ok(true) => 1u8,  // downloaded & persisted
                        Err(_) => 2u8,    // fetch or disk persistence failed
                    };
                    let snapshot = {
                        let mut p = m.progress.lock().unwrap();
                        p.done += 1;
                        match outcome {
                            0 => p.skipped += 1,
                            1 => p.downloaded += 1,
                            _ => p.failed += 1,
                        }
                        if p.done % 8 == 0 || p.done == p.total {
                            Some(p.clone())
                        } else {
                            None
                        }
                    };
                    if let Some(snap) = snapshot {
                        let _ = app_c.emit("offline-download-progress", &snap);
                    }
                }));
            }

            for h in handles {
                let _ = h.await;
            }

            let cancelled = mgr.cancel_flag.load(Ordering::SeqCst);
            let final_snap = {
                let mut p = mgr.progress.lock().unwrap();
                p.running = false;
                p.finished = !cancelled;
                p.cancelled = cancelled;
                p.clone()
            };
            let _ = app.emit("offline-download-progress", &final_snap);
            // `_op_guard` drops here AFTER all worker tasks have completed, waking any waiting `clear_cache`
        });

        init
    }

    /// Incrementally merge an offline image pack `.zip` into the active local image cache directory.
    /// Existing non-empty images are skipped (never clobbered), non-Atlas/unsafe entries are ignored,
    /// each image is extracted via a size-capped temp file + atomic rename so a corrupt zip never
    /// leaves half-written PNGs behind, and all entries are recorded in `.fgo_cache_manifest.txt`.
    pub fn import_zip_archive(
        &self,
        zip_path: &Path,
        app: Option<&AppHandle>,
    ) -> Result<ImagePackImportResult, String> {
        const MAX_SINGLE_IMAGE_BYTES: u64 = 25 * 1024 * 1024;
        let _guard = self.try_begin_op(CacheOpKind::Importing)?;

        let emit_prog = |running: bool, done: u32, total: u32, imported: u32, skipped: u32, ignored: u32, finished: bool| {
            if let Some(handle) = app {
                let _ = handle.emit(
                    "image-pack-import-progress",
                    &ImagePackImportProgress {
                        running,
                        done,
                        total,
                        imported,
                        skipped,
                        ignored,
                        finished,
                    },
                );
            }
        };

        let file = std::fs::File::open(zip_path)
            .map_err(|e| format!("无法打开图片压缩包 {}: {}", zip_path.display(), e))?;
        let mut archive = zip::ZipArchive::new(file)
            .map_err(|e| format!("解析 .zip 压缩包失败（请确认是有效的 zip 文件）: {}", e))?;

        let cache_dir = self.current_dir();
        std::fs::create_dir_all(&cache_dir)
            .map_err(|e| format!("创建图片缓存目录失败: {}", e))?;

        let total_entries = archive.len() as u32;
        let mut imported: u32 = 0;
        let mut skipped: u32 = 0;
        let mut ignored: u32 = 0;
        let mut imported_bytes: u64 = 0;
        emit_prog(true, 0, total_entries, 0, 0, 0, false);

        for idx in 0..archive.len() {
            let entry = archive
                .by_index(idx)
                .map_err(|e| {
                    emit_prog(false, idx as u32, total_entries, imported, skipped, ignored, false);
                    format!("读取压缩包条目 #{} 失败: {}", idx, e)
                })?;
            if entry.is_dir() {
                continue;
            }
            let Some(rel_key) = extract_atlas_rel_from_zip_entry(entry.name()) else {
                ignored += 1;
                let done = (idx + 1) as u32;
                if done % 25 == 0 || done == total_entries {
                    emit_prog(true, done, total_entries, imported, skipped, ignored, false);
                }
                continue;
            };

            let target_path = cache_dir.join(&rel_key);
            if is_valid_non_empty_file(&target_path) {
                // Skip existing file without claiming unregistered user files into manifest (R01)
                skipped += 1;
                let done = (idx + 1) as u32;
                if done % 25 == 0 || done == total_entries {
                    emit_prog(true, done, total_entries, imported, skipped, ignored, false);
                }
                continue;
            }

            if let Some(parent) = target_path.parent() {
                std::fs::create_dir_all(parent)
                    .map_err(|e| {
                        emit_prog(false, idx as u32, total_entries, imported, skipped, ignored, false);
                        format!("创建子目录失败 {}: {}", parent.display(), e)
                    })?;
            }
            let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
            let tmp_path = target_path.with_extension(format!("tmp.{}.import.tmp", seq));
            let mut out = std::fs::File::create(&tmp_path)
                .map_err(|e| {
                    emit_prog(false, idx as u32, total_entries, imported, skipped, ignored, false);
                    format!("创建临时缓存图片失败 {}: {}", tmp_path.display(), e)
                })?;
            let mut limited = std::io::Read::take(entry, MAX_SINGLE_IMAGE_BYTES + 1);
            let copy_res = std::io::copy(&mut limited, &mut out);
            drop(out);

            let written = match copy_res {
                Ok(n) => n,
                Err(e) => {
                    let _ = std::fs::remove_file(&tmp_path);
                    emit_prog(false, idx as u32, total_entries, imported, skipped, ignored, false);
                    return Err(format!("解压图片失败 {}: {}", rel_key, e));
                }
            };
            if written == 0 {
                let _ = std::fs::remove_file(&tmp_path);
                ignored += 1;
                continue;
            }
            if written > MAX_SINGLE_IMAGE_BYTES {
                let _ = std::fs::remove_file(&tmp_path);
                emit_prog(false, idx as u32, total_entries, imported, skipped, ignored, false);
                return Err(format!(
                    "压缩包内单张图片 {} 超过 25 MB 安全上限，已中止导入",
                    rel_key
                ));
            }
            match self.commit_cached_image(&cache_dir, &rel_key, &tmp_path) {
                Ok(true) => {
                    imported += 1;
                    imported_bytes += written;
                }
                Ok(false) => skipped += 1,
                Err(e) => {
                    emit_prog(false, idx as u32, total_entries, imported, skipped, ignored, false);
                    return Err(format!("落盘缓存图片失败 {}: {}", rel_key, e));
                }
            }
            let done = (idx + 1) as u32;
            if done % 25 == 0 || done == total_entries {
                emit_prog(true, done, total_entries, imported, skipped, ignored, false);
            }
        }

        if imported == 0 && skipped == 0 {
            emit_prog(false, total_entries, total_entries, 0, 0, ignored, false);
            return Err(
                "压缩包内未找到有效的 FGO 图片缓存目录（Faces / Items / CommandCodes / SkillIcons / CharaGraph 等）"
                    .to_string(),
            );
        }

        emit_prog(false, total_entries, total_entries, imported, skipped, ignored, true);
        let st = self.stats();
        Ok(ImagePackImportResult {
            imported,
            skipped,
            ignored,
            imported_bytes,
            total_cached_files: st.cached_files,
            total_cached_bytes: st.total_bytes,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn test_offline_persist_rejects_empty_and_reports_write_failures() {
        let tmp_dir = std::env::temp_dir().join(format!("fgo_img_r11_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).unwrap();

        let mgr = ImageCacheManager::new(&tmp_dir);

        // 1. Pre-create a 0-byte file -> must NOT be skipped, must be overwritten!
        let empty_rel = "Faces/empty.png";
        let empty_path = mgr.local_path(empty_rel);
        std::fs::create_dir_all(empty_path.parent().unwrap()).unwrap();
        std::fs::write(&empty_path, b"").unwrap();

        // 2. Block parent directory with a regular file -> persistence MUST report failure!
        let blocked_rel = "BlockedDir/item.png";
        let blocker = mgr.local_path("BlockedDir");
        std::fs::write(&blocker, b"not a directory").unwrap();

        // 3. Normal target
        let ok_rel = "Faces/ok.png";

        let mut downloaded = 0u32;
        let mut skipped = 0u32;
        let mut failed = 0u32;
        for rel in [ok_rel, empty_rel, blocked_rel] {
            match mgr
                .persist_or_skip_with(rel, |_| async { Ok(b"PNGDATA8".to_vec()) })
                .await
            {
                Ok(false) => skipped += 1,
                Ok(true) => downloaded += 1,
                Err(_) => failed += 1,
            }
        }
        assert_eq!((downloaded, skipped, failed), (2, 0, 1));
        assert_eq!(std::fs::read(mgr.local_path(ok_rel)).unwrap(), b"PNGDATA8");
        assert_eq!(std::fs::read(mgr.local_path(empty_rel)).unwrap(), b"PNGDATA8");
        assert!(!mgr.local_path(blocked_rel).exists());

        // Clear conflict and retry -> only failed item downloads, other 2 skip!
        std::fs::remove_file(&blocker).unwrap();
        let (mut d2, mut s2, mut f2) = (0u32, 0u32, 0u32);
        for rel in [ok_rel, empty_rel, blocked_rel] {
            match mgr
                .persist_or_skip_with(rel, |_| async { Ok(b"PNGDATA8".to_vec()) })
                .await
            {
                Ok(false) => s2 += 1,
                Ok(true) => d2 += 1,
                Err(_) => f2 += 1,
            }
        }
        assert_eq!((d2, s2, f2), (1, 2, 0));
        assert_eq!(std::fs::read(mgr.local_path(blocked_rel)).unwrap(), b"PNGDATA8");

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_migrate_cache_dir_moves_files_and_rejects_overlap() {
        let root = std::env::temp_dir().join(format!("fgo_img_mig_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let app_dir = root.join("app");
        let custom_dir = root.join("custom_cache");
        std::fs::create_dir_all(&app_dir).unwrap();

        let mgr = ImageCacheManager::new(&app_dir);
        let sample = mgr.local_path("Faces/100100.png");
        std::fs::create_dir_all(sample.parent().unwrap()).unwrap();
        std::fs::write(&sample, b"IMG_BYTES_123").unwrap();
        append_manifest_entry(&mgr.current_dir(), "Faces/100100.png").unwrap();

        // Nested subdir must be rejected
        let nested = mgr.current_dir().join("sub");
        assert!(mgr.migrate_cache_dir(nested, None).is_err());

        // Migrate to custom_dir -> isolated inside custom_dir/fgo_img_cache (R01)
        let st = mgr.migrate_cache_dir(custom_dir.clone(), None).unwrap();
        assert_eq!(st.cached_files, 1);
        assert!(!st.is_default_dir);
        let managed_custom = custom_dir.join(MANAGED_SUBDIR_NAME);
        assert_eq!(
            std::fs::read(managed_custom.join("Faces/100100.png")).unwrap(),
            b"IMG_BYTES_123"
        );
        assert!(!sample.exists());

        // Migrate back to default_dir
        let default_dir = mgr.default_dir();
        let st2 = mgr.migrate_cache_dir(default_dir.clone(), None).unwrap();
        assert_eq!(st2.cached_files, 1);
        assert!(st2.is_default_dir);
        assert_eq!(std::fs::read(default_dir.join("Faces/100100.png")).unwrap(), b"IMG_BYTES_123");

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn test_r01_unrelated_files_preserved_across_clear_migrate_and_reset() {
        let root = std::env::temp_dir().join(format!("fgo_img_r01_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let app_dir = root.join("app");
        let user_dir = root.join("user_docs");
        let next_dir = root.join("next_location");
        std::fs::create_dir_all(&app_dir).unwrap();
        std::fs::create_dir_all(&user_dir).unwrap();

        // Pre-populate unrelated user files in user_dir
        let demo_file = user_dir.join("demo.txt");
        let nested_doc = user_dir.join("MyNotes").join("keep.md");
        std::fs::write(&demo_file, b"DO NOT DELETE").unwrap();
        std::fs::create_dir_all(nested_doc.parent().unwrap()).unwrap();
        std::fs::write(&nested_doc, b"KEEP ME").unwrap();

        // Scenario A: Selecting user_dir for migration creates isolated subdir and leaves demo.txt untouched
        let mgr = ImageCacheManager::new(&app_dir);
        let img = mgr.local_path("Faces/100100.png");
        std::fs::create_dir_all(img.parent().unwrap()).unwrap();
        std::fs::write(&img, b"PNG_DATA").unwrap();
        append_manifest_entry(&mgr.current_dir(), "Faces/100100.png").unwrap();
        mgr.migrate_cache_dir(user_dir.clone(), None).unwrap();
        mgr.clear_cache().unwrap();
        assert_eq!(std::fs::read(&demo_file).unwrap(), b"DO NOT DELETE");
        assert_eq!(std::fs::read(&nested_doc).unwrap(), b"KEEP ME");

        // Scenario B: Mixed directory with unregistered Faces/ & Items/ user photos alongside app-written images (R01)
        let legacy_mgr = ImageCacheManager::with_custom_dir(&app_dir, Some(user_dir.to_str().unwrap()));
        let unregistered_face = user_dir.join("Faces/100100.png");
        let unregistered_photo = user_dir.join("Items/holiday.jpg");
        std::fs::create_dir_all(unregistered_face.parent().unwrap()).unwrap();
        std::fs::create_dir_all(unregistered_photo.parent().unwrap()).unwrap();
        std::fs::write(&unregistered_face, b"USER_FACE_KEEP").unwrap();
        std::fs::write(&unregistered_photo, b"HOLIDAY_PHOTO").unwrap();

        let managed_img = legacy_mgr.local_path("Faces/200100.png");
        std::fs::write(&managed_img, b"LEGACY_PNG").unwrap();
        append_manifest_entry(&legacy_mgr.current_dir(), "Faces/200100.png").unwrap();

        // Stats must only count manifest-tracked app-managed cache files, never unregistered Faces/Items images
        assert_eq!(legacy_mgr.stats().cached_files, 1);

        // Migrating away from mixed dir must move ONLY manifest-tracked cache image, preserving unregistered images
        legacy_mgr.migrate_cache_dir(next_dir.clone(), None).unwrap();
        assert!(!managed_img.exists());
        assert_eq!(std::fs::read(&unregistered_face).unwrap(), b"USER_FACE_KEEP");
        assert_eq!(std::fs::read(&unregistered_photo).unwrap(), b"HOLIDAY_PHOTO");
        assert_eq!(std::fs::read(&demo_file).unwrap(), b"DO NOT DELETE");
        assert_eq!(std::fs::read(&nested_doc).unwrap(), b"KEEP ME");
        assert!(!next_dir.join(MANAGED_SUBDIR_NAME).join("Items/holiday.jpg").exists());
        assert!(!next_dir.join(MANAGED_SUBDIR_NAME).join("Faces/100100.png").exists());
        assert_eq!(
            std::fs::read(next_dir.join(MANAGED_SUBDIR_NAME).join("Faces/200100.png")).unwrap(),
            b"LEGACY_PNG"
        );

        // Clearing mixed dir directly must also preserve unregistered Faces/Items images
        let legacy_mgr2 = ImageCacheManager::with_custom_dir(&app_dir, Some(user_dir.to_str().unwrap()));
        let managed_img2 = legacy_mgr2.local_path("Items/18.png");
        std::fs::write(&managed_img2, b"RARE_PRISM").unwrap();
        append_manifest_entry(&legacy_mgr2.current_dir(), "Items/18.png").unwrap();
        legacy_mgr2.clear_cache().unwrap();
        assert!(!managed_img2.exists());
        assert_eq!(std::fs::read(&unregistered_face).unwrap(), b"USER_FACE_KEEP");
        assert_eq!(std::fs::read(&unregistered_photo).unwrap(), b"HOLIDAY_PHOTO");
        assert_eq!(std::fs::read(&demo_file).unwrap(), b"DO NOT DELETE");
        assert_eq!(std::fs::read(&nested_doc).unwrap(), b"KEEP ME");

        // Resetting back to default dir preserves unregistered images and migrates app-managed file cleanly
        let st_reset = legacy_mgr.migrate_cache_dir(legacy_mgr.default_dir(), None).unwrap();
        assert!(st_reset.is_default_dir);
        assert_eq!(st_reset.cached_files, 1);
        assert_eq!(
            std::fs::read(legacy_mgr.default_dir().join("Faces/200100.png")).unwrap(),
            b"LEGACY_PNG"
        );
        assert_eq!(std::fs::read(&unregistered_face).unwrap(), b"USER_FACE_KEEP");
        assert_eq!(std::fs::read(&unregistered_photo).unwrap(), b"HOLIDAY_PHOTO");

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn interrupted_zip_import_tracks_each_completed_image() {
        use std::io::Write;
        let root = std::env::temp_dir().join(format!(
            "fgo_zip_retry_{}_{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        std::fs::create_dir_all(&root).unwrap();
        let mgr = ImageCacheManager::new(&root);
        let zip_path = root.join("images.zip");
        let mut zip = zip::ZipWriter::new(std::fs::File::create(&zip_path).unwrap());
        for name in ["Faces/one.png", "Items/two.png"] {
            zip.start_file(name, zip::write::SimpleFileOptions::default()).unwrap();
            zip.write_all(b"image").unwrap();
        }
        zip.finish().unwrap();

        let dir = mgr.current_dir();
        std::fs::create_dir_all(&dir).unwrap();
        let blocker = dir.join("Items");
        std::fs::write(&blocker, b"existing").unwrap();
        assert!(mgr.import_zip_archive(&zip_path, None).is_err());
        assert_eq!(mgr.stats().cached_files, 1);
        assert_eq!(std::fs::read(dir.join("Faces/one.png")).unwrap(), b"image");
        std::fs::remove_file(blocker).unwrap();
        let retry = mgr.import_zip_archive(&zip_path, None).unwrap();
        assert_eq!((retry.imported, retry.skipped, retry.total_cached_files), (1, 1, 2));
        mgr.clear_cache().unwrap();
        assert!(!dir.join("Faces/one.png").exists());
        assert!(!dir.join("Items/two.png").exists());

        // If the manifest itself cannot be opened, don't strand an untracked image.
        std::fs::create_dir_all(dir.join(MANIFEST_FILE_NAME)).unwrap();
        assert!(mgr.import_zip_archive(&zip_path, None).is_err());
        assert!(!dir.join("Faces/one.png").exists());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn test_import_zip_archive_merges_safely_and_strips_wrapper() {
        use std::io::Write;
        let root = std::env::temp_dir().join(format!(
            "fgo_img_zip_import_test_{}_{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        let app_dir = root.join("app_data");
        std::fs::create_dir_all(&app_dir).unwrap();
        let mgr = ImageCacheManager::new(&app_dir);

        // Build zip #1 with wrapper directory, direct directory, zip-slip attempt, and non-image noise
        let zip1_path = root.join("pack1.zip");
        {
            let f = std::fs::File::create(&zip1_path).unwrap();
            let mut zw = zip::ZipWriter::new(f);
            let opts = zip::write::SimpleFileOptions::default();
            zw.start_file("FGO基础图标离线包/Faces/f_1001000.png", opts)
                .unwrap();
            zw.write_all(b"PNG_FACE_1").unwrap();
            zw.start_file("Items/94000100.png", opts).unwrap();
            zw.write_all(b"PNG_ITEM_1").unwrap();
            zw.start_file("../../evil.png", opts).unwrap();
            zw.write_all(b"EVIL").unwrap();
            zw.start_file("FGO基础图标离线包/README.txt", opts).unwrap();
            zw.write_all(b"hello").unwrap();
            zw.finish().unwrap();
        }

        let res1 = mgr.import_zip_archive(&zip1_path, None).unwrap();
        assert_eq!(res1.imported, 2);
        assert_eq!(res1.skipped, 0);
        assert_eq!(res1.ignored, 2);
        assert_eq!(res1.total_cached_files, 2);
        assert_eq!(
            std::fs::read(mgr.local_path("Faces/f_1001000.png")).unwrap(),
            b"PNG_FACE_1"
        );
        assert!(!root.join("evil.png").exists());

        // Build zip #2 with 1 overlapping image (must skip & keep original) + 1 new image
        let zip2_path = root.join("pack2.zip");
        {
            let f = std::fs::File::create(&zip2_path).unwrap();
            let mut zw = zip::ZipWriter::new(f);
            let opts = zip::write::SimpleFileOptions::default();
            zw.start_file("Faces/f_1001000.png", opts).unwrap();
            zw.write_all(b"SHOULD_NOT_OVERWRITE").unwrap();
            zw.start_file("SkillIcons/skill_001.png", opts).unwrap();
            zw.write_all(b"PNG_SKILL_1").unwrap();
            zw.finish().unwrap();
        }

        let res2 = mgr.import_zip_archive(&zip2_path, None).unwrap();
        assert_eq!(res2.imported, 1);
        assert_eq!(res2.skipped, 1);
        assert_eq!(res2.total_cached_files, 3);
        assert_eq!(
            std::fs::read(mgr.local_path("Faces/f_1001000.png")).unwrap(),
            b"PNG_FACE_1"
        );

        // Concurrent lock guard (R12): while any exclusive op guard is held, all other mutating ops reject cleanly
        {
            let _import_guard = mgr.try_begin_op(CacheOpKind::Importing).unwrap();
            assert!(mgr.is_busy_mutating());
            assert!(mgr.clear_cache().is_err());
            assert!(mgr.migrate_cache_dir(root.join("other"), None).is_err());
            assert!(mgr.import_zip_archive(&zip2_path, None).is_err());
            assert!(mgr.try_begin_op(CacheOpKind::PreparingDownload).is_err());
        }
        assert_eq!(mgr.current_op(), CacheOpKind::Idle);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn test_r01_flat_portable_dir_is_readonly_and_isolated() {
        let root = std::env::temp_dir().join(format!(
            "fgo_portable_r01_test_{}_{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        let app_dir = root.join("app_data");
        let exe_dir = root.join("portable_exe");
        std::fs::create_dir_all(exe_dir.join("Faces")).unwrap();
        std::fs::create_dir_all(exe_dir.join("Items")).unwrap();
        std::fs::write(exe_dir.join("Faces/100100.png"), b"PORTABLE_FACE").unwrap();
        std::fs::write(exe_dir.join("Items/holiday.jpg"), b"PERSONAL_PHOTO").unwrap();

        assert_eq!(
            detect_portable_sibling_cache_layout(&exe_dir),
            Some(PortableSiblingLayout::ReadOnlyFlat(exe_dir.clone()))
        );

        let mgr = ImageCacheManager::with_custom_dir_and_exe_dir(&app_dir, None, Some(&exe_dir));
        // Active writable dir MUST be isolated default_dir, NEVER exe_dir
        assert_eq!(normalize_path_cmp(&mgr.current_dir()), normalize_path_cmp(&mgr.default_dir()));
        assert_eq!(mgr.stats().cached_files, 0);

        // Read-only portable lookup works for Faces/100100.png without copying or registering it
        let (bytes, ct) = mgr.get_or_fetch("Faces/100100.png").await.unwrap();
        assert_eq!(bytes, b"PORTABLE_FACE");
        assert_eq!(ct, "image/png");

        // App-downloaded new asset goes to isolated active dir and is tracked in manifest
        let persisted = mgr
            .persist_or_skip_with("Faces/999999.png", |_| async { Ok(b"APP_DOWNLOADED".to_vec()) })
            .await
            .unwrap();
        assert!(persisted);
        assert_eq!(mgr.stats().cached_files, 1);

        // Clearing removes only app-downloaded asset; flat portable Faces & personal holiday.jpg remain untouched!
        mgr.clear_cache().unwrap();
        assert_eq!(mgr.stats().cached_files, 0);
        assert!(!mgr.local_path("Faces/999999.png").exists());
        assert_eq!(std::fs::read(exe_dir.join("Faces/100100.png")).unwrap(), b"PORTABLE_FACE");
        assert_eq!(std::fs::read(exe_dir.join("Items/holiday.jpg")).unwrap(), b"PERSONAL_PHOTO");

        // Dedicated fgo_img_cache subdir is recognized as Dedicated
        let exe_ded = root.join("portable_dedicated");
        std::fs::create_dir_all(exe_ded.join(MANAGED_SUBDIR_NAME).join("Faces")).unwrap();
        assert_eq!(
            detect_portable_sibling_cache_layout(&exe_ded),
            Some(PortableSiblingLayout::Dedicated(exe_ded.join(MANAGED_SUBDIR_NAME)))
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn test_r05_migrate_detects_same_length_different_content_conflict() {
        let root = std::env::temp_dir().join(format!(
            "fgo_img_r05_test_{}_{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        let app_dir = root.join("app_data");
        let dst_parent = root.join("target_parent");
        let dst_managed = dst_parent.join(MANAGED_SUBDIR_NAME);
        std::fs::create_dir_all(&app_dir).unwrap();
        std::fs::create_dir_all(dst_managed.join("Faces")).unwrap();

        let mgr = ImageCacheManager::new(&app_dir);
        let src_file = mgr.local_path("Faces/100100.png");
        std::fs::create_dir_all(src_file.parent().unwrap()).unwrap();
        std::fs::write(&src_file, b"new-asset").unwrap();
        append_manifest_entry(&mgr.current_dir(), "Faces/100100.png").unwrap();

        // Pre-populate equal-length different bytes in destination
        let dst_file = dst_managed.join("Faces/100100.png");
        std::fs::write(&dst_file, b"old-asset").unwrap();

        // Migration MUST detect byte mismatch as conflict, leaving both files intact!
        let err = mgr.migrate_cache_dir(dst_parent.clone(), None);
        assert!(err.is_err(), "equal-length different bytes must report conflict");
        assert_eq!(std::fs::read(&src_file).unwrap(), b"new-asset");
        assert_eq!(std::fs::read(&dst_file).unwrap(), b"old-asset");

        // Once destination has identical bytes, migration succeeds and cleans up verified source
        std::fs::write(&dst_file, b"new-asset").unwrap();
        // A second identical image was already managed on both sides.
        let registered = "Faces/managed.png";
        for dir in [mgr.current_dir(), dst_managed.clone()] {
            std::fs::write(dir.join(registered), b"managed").unwrap();
            append_manifest_entry(&dir, registered).unwrap();
        }
        let st = mgr.migrate_cache_dir(dst_parent, None).unwrap();
        assert_eq!(st.cached_files, 1);
        assert!(!load_manifest(&dst_managed).contains("Faces/100100.png"));
        assert!(!src_file.exists());
        mgr.clear_cache().unwrap();
        assert_eq!(std::fs::read(&dst_file).unwrap(), b"new-asset");
        assert!(!dst_managed.join(registered).exists());

        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn test_r12_shared_op_mutex_blocks_preparing_and_drains_cancelled_download_before_clear() {
        let root = std::env::temp_dir().join(format!(
            "fgo_img_r12_test_{}_{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        let app_dir = root.join("app_data");
        std::fs::create_dir_all(&app_dir).unwrap();
        let mgr = Arc::new(ImageCacheManager::new(&app_dir));

        // Live requests may finish while the old manifest is being read.
        {
            let _migration = mgr.try_begin_op(CacheOpKind::Migrating).unwrap();
            assert!(mgr.persist_bytes("Faces/live.png", b"live").await.is_err());
            assert!(!mgr.local_path("Faces/live.png").exists());
        }

        // 1. Hold PreparingDownload (simulating async pre-fetch before spawning download workers)
        let prep_guard = mgr.try_begin_op(CacheOpKind::PreparingDownload).unwrap();
        assert!(mgr.migrate_cache_dir(root.join("other"), None).is_err());
        assert!(mgr.import_zip_archive(&root.join("missing.zip"), None).is_err());
        assert!(mgr.clear_cache().is_err());

        // 2. Transition to Downloading and simulate an in-flight worker that respects cancel_flag
        prep_guard.transition(CacheOpKind::Downloading);
        mgr.cancel_flag.store(false, Ordering::SeqCst);
        let mgr_bg = Arc::clone(&mgr);
        let worker = tokio::spawn(async move {
            let _guard = prep_guard;
            let res = mgr_bg
                .persist_or_skip_with("Faces/late.png", |_| async {
                    tokio::time::sleep(Duration::from_millis(60)).await;
                    Ok(b"SHOULD_NOT_BE_WRITTEN_AFTER_CLEAR".to_vec())
                })
                .await;
            res
        });

        // 3. Call clear_cache on a blocking thread while Downloading is active:
        //    must cancel, wait for worker to finish, and NEVER allow late.png to exist afterward!
        tokio::time::sleep(Duration::from_millis(15)).await;
        let mgr_clear = Arc::clone(&mgr);
        let clear_res = tokio::task::spawn_blocking(move || mgr_clear.clear_cache())
            .await
            .unwrap();
        assert!(clear_res.is_ok());
        let worker_res = worker.await.unwrap();
        assert!(worker_res.is_err(), "cancelled worker must abort before persisting");
        assert!(!mgr.local_path("Faces/late.png").exists());
        assert_eq!(mgr.current_op(), CacheOpKind::Idle);

        let _ = std::fs::remove_dir_all(&root);
    }
}
