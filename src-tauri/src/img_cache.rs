use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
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

fn append_manifest_entry(dir: &Path, rel_path: &str) {
    use std::io::Write;
    let clean = rel_path.replace('\\', "/");
    let path = dir.join(MANIFEST_FILE_NAME);
    if let Ok(mut f) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
    {
        let _ = writeln!(f, "{}", clean);
    }
}

fn save_manifest(dir: &Path, entries: &HashSet<String>) {
    let path = dir.join(MANIFEST_FILE_NAME);
    if entries.is_empty() {
        let _ = std::fs::remove_file(&path);
        return;
    }
    let mut sorted: Vec<&str> = entries.iter().map(|s| s.as_str()).collect();
    sorted.sort_unstable();
    let content = sorted.join("\n") + "\n";
    let _ = std::fs::write(&path, content);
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
    manifest.contains(rel_key) || is_known_atlas_cache_rel(rel_key)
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
    client: reqwest::Client,
    cancel_flag: Arc<AtomicBool>,
    migrating: Arc<AtomicBool>,
    importing: Arc<AtomicBool>,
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

/// Detect a portable co-located image cache next to the executable so a green zip bundle
/// containing `FGO御主工具箱.exe` + `fgo_img_cache/` (or `Faces/` directly) works 0-config out of the box.
fn detect_portable_sibling_cache_dir(exe_dir: &Path) -> Option<PathBuf> {
    let has_any_atlas_subdir = |dir: &Path| {
        KNOWN_CACHE_TOP_DIRS
            .iter()
            .any(|sub| dir.join(sub).is_dir())
    };
    let dedicated = exe_dir.join(MANAGED_SUBDIR_NAME);
    if dedicated.is_dir() && has_any_atlas_subdir(&dedicated) {
        return Some(dedicated);
    }
    if exe_dir.join("Faces").is_dir() {
        return Some(exe_dir.to_path_buf());
    }
    None
}

impl ImageCacheManager {
    #[allow(dead_code)]
    pub fn new(app_data_dir: &Path) -> Self {
        Self::with_custom_dir(app_data_dir, None)
    }

    pub fn with_custom_dir(app_data_dir: &Path, custom_dir: Option<&str>) -> Self {
        let default_dir = app_data_dir.join("img_cache");
        let active_dir = custom_dir
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .map(PathBuf::from)
            .or_else(|| {
                std::env::current_exe()
                    .ok()
                    .and_then(|p| p.parent().map(|d| d.to_path_buf()))
                    .and_then(|exe_dir| detect_portable_sibling_cache_dir(&exe_dir))
            })
            .unwrap_or_else(|| default_dir.clone());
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
            client,
            cancel_flag: Arc::new(AtomicBool::new(false)),
            migrating: Arc::new(AtomicBool::new(false)),
            importing: Arc::new(AtomicBool::new(false)),
            progress: Arc::new(Mutex::new(OfflineDownloadProgress::default())),
        }
    }

    pub fn is_busy_mutating(&self) -> bool {
        self.migrating.load(Ordering::SeqCst) || self.importing.load(Ordering::SeqCst)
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

    pub fn stats(&self) -> ImageCacheStats {
        let dir = self.current_dir();
        let manifest = load_manifest(&dir);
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

    /// Safely clear ONLY app-managed cached images inside the cache directory (R01).
    /// Never recursively deletes unrelated user files in custom directories.
    pub fn clear_cache(&self) -> Result<()> {
        if self.migrating.load(Ordering::SeqCst) {
            return Err(anyhow::anyhow!("正在迁移图片缓存目录，请稍后再清空"));
        }
        if self.importing.load(Ordering::SeqCst) {
            return Err(anyhow::anyhow!("正在导入离线图片包，请稍后再清空"));
        }
        self.cancel_download();
        let dir = self.current_dir();
        if dir.exists() {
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
        if self.progress.lock().unwrap().running {
            return Err(anyhow::anyhow!("正在进行离线图片下载，请先停止下载再更换目录"));
        }
        if self.importing.load(Ordering::SeqCst) {
            return Err(anyhow::anyhow!("正在导入离线图片包，请等待导入完成后再更换目录"));
        }
        if self
            .migrating
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return Err(anyhow::anyhow!("图片缓存正在迁移中，请稍候"));
        }

        struct MigrateGuard(Arc<AtomicBool>);
        impl Drop for MigrateGuard {
            fn drop(&mut self) {
                self.0.store(false, Ordering::SeqCst);
            }
        }
        let _guard = MigrateGuard(Arc::clone(&self.migrating));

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
            let mut target_manifest = load_manifest(&target_dir);
            let mut copied_pairs: Vec<(PathBuf, PathBuf)> = Vec::with_capacity(rel_files.len());
            for (i, rel) in rel_files.iter().enumerate() {
                let src = old_dir.join(rel);
                let dst = target_dir.join(rel);
                if let Some(parent) = dst.parent() {
                    std::fs::create_dir_all(parent)?;
                }
                let src_len = std::fs::metadata(&src)?.len();
                let need_copy = match std::fs::metadata(&dst) {
                    Ok(m) if m.is_file() && m.len() == src_len && src_len > 0 => false,
                    _ => true,
                };
                if need_copy {
                    let tmp_dst = dst.with_extension("migrate.tmp");
                    std::fs::copy(&src, &tmp_dst).map_err(|e| {
                        let _ = std::fs::remove_file(&tmp_dst);
                        anyhow::anyhow!("复制文件 {} 失败: {}", rel.display(), e)
                    })?;
                    let copied_len = std::fs::metadata(&tmp_dst)?.len();
                    if copied_len != src_len {
                        let _ = std::fs::remove_file(&tmp_dst);
                        return Err(anyhow::anyhow!(
                            "文件大小校验失败: {} ({} != {})",
                            rel.display(),
                            copied_len,
                            src_len
                        ));
                    }
                    if dst.exists() {
                        let _ = std::fs::remove_file(&dst);
                    }
                    std::fs::rename(&tmp_dst, &dst)?;
                }
                target_manifest.insert(normalize_rel_key(rel));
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
            save_manifest(&target_dir, &target_manifest);

            // Switch active directory FIRST before deleting old managed files
            *self.cache_dir.write().unwrap() = target_dir.clone();

            // Safely delete ONLY verified migrated managed files from old directory
            for (src, _) in copied_pairs {
                let _ = std::fs::remove_file(&src);
            }
            let _ = std::fs::remove_file(old_dir.join(MANIFEST_FILE_NAME));
            remove_empty_managed_subdirs(&old_dir, &old_dir);
            if !old_has_unmanaged
                && std::fs::read_dir(&old_dir)
                    .map(|mut it| it.next().is_none())
                    .unwrap_or(false)
            {
                let _ = std::fs::remove_dir(&old_dir);
            }
        } else {
            let mut target_manifest = load_manifest(&target_dir);
            for rel in &rel_files {
                target_manifest.insert(normalize_rel_key(rel));
            }
            save_manifest(&target_dir, &target_manifest);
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

    async fn persist_bytes(&self, rel_path: &str, bytes: &[u8]) -> Result<()> {
        if bytes.is_empty() {
            return Err(anyhow::anyhow!("Refusing to persist empty image: {}", rel_path));
        }
        let path = self.local_path(rel_path);
        if let Some(parent) = path.parent() {
            tokio::fs::create_dir_all(parent).await?;
        }
        let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let tmp = path.with_extension(format!("tmp.{}", seq));
        if let Err(e) = tokio::fs::write(&tmp, bytes).await {
            let _ = tokio::fs::remove_file(&tmp).await;
            return Err(e.into());
        }
        if let Err(e) = tokio::fs::rename(&tmp, &path).await {
            let _ = tokio::fs::remove_file(&tmp).await;
            return Err(e.into());
        }
        let meta = tokio::fs::metadata(&path).await?;
        if !meta.is_file() || meta.len() == 0 {
            return Err(anyhow::anyhow!("Persisted file verification failed: {}", rel_path));
        }
        append_manifest_entry(&self.current_dir(), rel_path);
        Ok(())
    }

    /// Read from disk cache or fetch (JP uncensored first, then CN fallback) for live display.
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
        let bytes = fetcher(rel_path).await?;
        self.persist_bytes(rel_path, &bytes).await?;
        Ok(true)
    }

    /// Spawn concurrent offline batch downloader for a deduplicated list of relative paths.
    pub fn start_batch_download(
        self: &Arc<Self>,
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
            return init;
        }

        let mgr = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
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
        if self.progress.lock().unwrap().running {
            return Err("正在执行离线图片下载，请先取消或等待下载完成后再导入图片包".to_string());
        }
        if self.migrating.load(Ordering::SeqCst) {
            return Err("正在迁移图片缓存目录，请等待迁移完成后再导入图片包".to_string());
        }
        if self
            .importing
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return Err("已有图片压缩包正在导入中，请稍候".to_string());
        }
        struct ImportGuard(Arc<AtomicBool>);
        impl Drop for ImportGuard {
            fn drop(&mut self) {
                self.0.store(false, Ordering::SeqCst);
            }
        }
        let _guard = ImportGuard(Arc::clone(&self.importing));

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
        let mut manifest = load_manifest(&cache_dir);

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
                manifest.insert(rel_key);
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
            if let Err(e) = std::fs::rename(&tmp_path, &target_path) {
                let _ = std::fs::remove_file(&tmp_path);
                emit_prog(false, idx as u32, total_entries, imported, skipped, ignored, false);
                return Err(format!("落盘缓存图片失败 {}: {}", rel_key, e));
            }
            manifest.insert(rel_key);
            imported += 1;
            imported_bytes += written;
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

        save_manifest(&cache_dir, &manifest);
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
        mgr.migrate_cache_dir(user_dir.clone(), None).unwrap();
        mgr.clear_cache().unwrap();
        assert_eq!(std::fs::read(&demo_file).unwrap(), b"DO NOT DELETE");
        assert_eq!(std::fs::read(&nested_doc).unwrap(), b"KEEP ME");

        // Scenario B: Legacy mixed custom directory (user_dir directly configured in v0.8.2/v0.8.3)
        let legacy_mgr = ImageCacheManager::with_custom_dir(&app_dir, Some(user_dir.to_str().unwrap()));
        let legacy_img = legacy_mgr.local_path("Faces/200100.png");
        std::fs::create_dir_all(legacy_img.parent().unwrap()).unwrap();
        std::fs::write(&legacy_img, b"LEGACY_PNG").unwrap();

        // Stats must only count managed cache files, not demo.txt / keep.md
        assert_eq!(legacy_mgr.stats().cached_files, 1);

        // Migrating away from legacy mixed dir must move ONLY cache image, leaving user files untouched
        legacy_mgr.migrate_cache_dir(next_dir.clone(), None).unwrap();
        assert!(!legacy_img.exists());
        assert_eq!(std::fs::read(&demo_file).unwrap(), b"DO NOT DELETE");
        assert_eq!(std::fs::read(&nested_doc).unwrap(), b"KEEP ME");
        assert!(!next_dir.join(MANAGED_SUBDIR_NAME).join("demo.txt").exists());
        assert_eq!(
            std::fs::read(next_dir.join(MANAGED_SUBDIR_NAME).join("Faces/200100.png")).unwrap(),
            b"LEGACY_PNG"
        );

        // Clearing legacy mixed dir directly must also preserve demo.txt / keep.md
        let legacy_mgr2 = ImageCacheManager::with_custom_dir(&app_dir, Some(user_dir.to_str().unwrap()));
        let legacy_img2 = legacy_mgr2.local_path("Items/18.png");
        std::fs::create_dir_all(legacy_img2.parent().unwrap()).unwrap();
        std::fs::write(&legacy_img2, b"RARE_PRISM").unwrap();
        legacy_mgr2.clear_cache().unwrap();
        assert!(!legacy_img2.exists());
        assert_eq!(std::fs::read(&demo_file).unwrap(), b"DO NOT DELETE");
        assert_eq!(std::fs::read(&nested_doc).unwrap(), b"KEEP ME");

        // Resetting back to default dir keeps user files untouched
        legacy_mgr.migrate_cache_dir(legacy_mgr.default_dir(), None).unwrap();
        assert_eq!(std::fs::read(&demo_file).unwrap(), b"DO NOT DELETE");
        assert_eq!(std::fs::read(&nested_doc).unwrap(), b"KEEP ME");

        let _ = std::fs::remove_dir_all(&root);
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

        // Concurrent lock guard: while importing flag is set, clear/migrate/second import must all reject cleanly
        mgr.importing.store(true, Ordering::SeqCst);
        assert!(mgr.is_busy_mutating());
        assert!(mgr.clear_cache().is_err());
        assert!(mgr.migrate_cache_dir(root.join("other"), None).is_err());
        assert!(mgr.import_zip_archive(&zip2_path, None).is_err());
        mgr.importing.store(false, Ordering::SeqCst);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn test_detect_portable_sibling_cache_dir() {
        let root = std::env::temp_dir().join(format!(
            "fgo_portable_cache_test_{}_{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        let empty_dir = root.join("empty");
        std::fs::create_dir_all(&empty_dir).unwrap();
        assert!(detect_portable_sibling_cache_dir(&empty_dir).is_none());

        // Layout A: <exe_dir>/fgo_img_cache/Faces (preferred clean portable layout)
        let dir_a = root.join("layout_a");
        std::fs::create_dir_all(dir_a.join(MANAGED_SUBDIR_NAME).join("Faces")).unwrap();
        assert_eq!(
            detect_portable_sibling_cache_dir(&dir_a),
            Some(dir_a.join(MANAGED_SUBDIR_NAME))
        );

        // Layout B: <exe_dir>/Faces directly next to exe
        let dir_b = root.join("layout_b");
        std::fs::create_dir_all(dir_b.join("Faces")).unwrap();
        assert_eq!(detect_portable_sibling_cache_dir(&dir_b), Some(dir_b));

        let _ = std::fs::remove_dir_all(&root);
    }
}
