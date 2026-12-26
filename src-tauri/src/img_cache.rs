use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter};

static TMP_SEQ: AtomicU64 = AtomicU64::new(1);

fn is_valid_non_empty_file(path: &Path) -> bool {
    std::fs::metadata(path)
        .map(|m| m.is_file() && m.len() > 0)
        .unwrap_or(false)
}

const ATLAS_JP_STATIC: &str = "https://static.atlasacademy.io/JP";
const ATLAS_CN_STATIC: &str = "https://static.atlasacademy.io/CN";

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageCacheStats {
    pub cached_files: u64,
    pub total_bytes: u64,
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
    cache_dir: PathBuf,
    client: reqwest::Client,
    cancel_flag: Arc<AtomicBool>,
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

fn walk_dir_stats(dir: &Path, files: &mut u64, bytes: &mut u64) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_dir() {
            walk_dir_stats(&p, files, bytes);
        } else if let Ok(meta) = entry.metadata() {
            if meta.is_file() {
                *files += 1;
                *bytes += meta.len();
            }
        }
    }
}

impl ImageCacheManager {
    pub fn new(app_data_dir: &Path) -> Self {
        let cache_dir = app_data_dir.join("img_cache");
        let _ = std::fs::create_dir_all(&cache_dir);
        let client = reqwest::Client::builder()
            .user_agent("FGOMasterToolkit/0.7")
            .timeout(std::time::Duration::from_secs(25))
            .pool_max_idle_per_host(16)
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            cache_dir,
            client,
            cancel_flag: Arc::new(AtomicBool::new(false)),
            progress: Arc::new(Mutex::new(OfflineDownloadProgress::default())),
        }
    }

    pub fn local_path(&self, rel_path: &str) -> PathBuf {
        self.cache_dir.join(rel_path)
    }

    pub fn stats(&self) -> ImageCacheStats {
        let mut files = 0u64;
        let mut bytes = 0u64;
        walk_dir_stats(&self.cache_dir, &mut files, &mut bytes);
        ImageCacheStats {
            cached_files: files,
            total_bytes: bytes,
        }
    }

    pub fn progress(&self) -> OfflineDownloadProgress {
        self.progress.lock().unwrap().clone()
    }

    pub fn cancel_download(&self) {
        self.cancel_flag.store(true, Ordering::SeqCst);
    }

    pub fn clear_cache(&self) -> Result<()> {
        self.cancel_download();
        if self.cache_dir.exists() {
            std::fs::remove_dir_all(&self.cache_dir)?;
        }
        std::fs::create_dir_all(&self.cache_dir)?;
        Ok(())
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
}
