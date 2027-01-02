use anyhow::{anyhow, Result};
use chrono::Local;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tokio::io::AsyncWriteExt;

pub const GITHUB_OWNER: &str = "kmc130908";
pub const GITHUB_REPO: &str = "fgo-master-toolkit";
pub const RELEASES_PAGE_URL: &str = "https://github.com/kmc130908/fgo-master-toolkit/releases";
pub const CURRENT_VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub current_version: String,
    pub latest_version: String,
    pub has_update: bool,
    pub release_name: String,
    pub release_notes: String,
    pub release_url: String,
    pub published_at: String,
    pub asset_name: Option<String>,
    pub asset_url: Option<String>,
    pub asset_size: Option<u64>,
    pub checked_at: String,
    #[serde(default)]
    pub status_note: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateDownloadProgress {
    pub running: bool,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub file_name: String,
    pub saved_path: Option<String>,
    pub finished: bool,
    pub cancelled: bool,
    pub error: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GithubReleaseAsset {
    name: String,
    browser_download_url: String,
    size: u64,
}

#[derive(Debug, Deserialize)]
struct GithubLatestRelease {
    tag_name: String,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    body: Option<String>,
    html_url: String,
    #[serde(default)]
    published_at: Option<String>,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    #[serde(default)]
    assets: Vec<GithubReleaseAsset>,
}

/// Parse a SemVer string like "v0.7.3" or "0.10.2-beta.1" into (major, minor, patch).
pub fn parse_semver(raw: &str) -> Option<(u64, u64, u64)> {
    let clean = raw
        .trim()
        .trim_start_matches('v')
        .trim_start_matches('V')
        .split(['-', '+'])
        .next()?
        .trim();
    let mut parts = clean.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    let patch = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    Some((major, minor, patch))
}

pub fn is_newer_version(current: &str, latest: &str) -> bool {
    match (parse_semver(current), parse_semver(latest)) {
        (Some(c), Some(l)) => l > c,
        _ => false,
    }
}

fn sanitize_filename(name: &str) -> Option<String> {
    let trimmed = name.trim();
    if trimmed.is_empty()
        || trimmed.contains("..")
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains(':')
    {
        return None;
    }
    let base = Path::new(trimmed).file_name()?.to_str()?;
    if base != trimmed {
        return None;
    }
    Some(base.to_string())
}

fn is_allowed_download_url(url: &str) -> bool {
    url.starts_with(&format!(
        "https://github.com/{}/{}/releases/download/",
        GITHUB_OWNER, GITHUB_REPO
    )) || url.starts_with("https://objects.githubusercontent.com/")
}

fn resolve_download_dir(fallback_app_data: &Path) -> PathBuf {
    if let Ok(profile) = std::env::var("USERPROFILE") {
        let dl = PathBuf::from(profile).join("Downloads");
        if dl.is_dir() {
            return dl;
        }
    }
    fallback_app_data.join("updates")
}

/// Query GitHub Releases latest API with an 8-second timeout (friendly to CN networks).
pub async fn check_github_update() -> Result<UpdateCheckResult> {
    let url = format!(
        "https://api.github.com/repos/{}/{}/releases/latest",
        GITHUB_OWNER, GITHUB_REPO
    );
    let client = reqwest::Client::builder()
        .user_agent(format!("FGOMasterToolkit/{}", CURRENT_VERSION))
        .timeout(Duration::from_secs(8))
        .build()?;

    let resp = client
        .get(&url)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| anyhow!("连接 GitHub 超时或网络不可达，可稍后重试或手动打开 Releases 页面 ({})", e))?;

    let checked_at = Local::now().format("%Y-%m-%d %H:%M:%S").to_string();

    if resp.status().as_u16() == 404 {
        return Ok(UpdateCheckResult {
            current_version: CURRENT_VERSION.to_string(),
            latest_version: CURRENT_VERSION.to_string(),
            has_update: false,
            release_name: String::new(),
            release_notes: String::new(),
            release_url: RELEASES_PAGE_URL.to_string(),
            published_at: String::new(),
            asset_name: None,
            asset_url: None,
            asset_size: None,
            checked_at,
            status_note: "GitHub 仓库尚未发布正式 Release".to_string(),
        });
    }

    if resp.status().as_u16() == 403 || resp.status().as_u16() == 429 {
        return Err(anyhow!(
            "GitHub API 访问频率受限，请稍后再试或直接打开 Releases 页面查看"
        ));
    }

    if !resp.status().is_success() {
        return Err(anyhow!(
            "检查更新失败（HTTP {}），请稍后再试",
            resp.status().as_u16()
        ));
    }

    let rel: GithubLatestRelease = resp.json().await?;
    let latest_clean = rel
        .tag_name
        .trim()
        .trim_start_matches('v')
        .trim_start_matches('V')
        .to_string();
    let has_update = !rel.draft && !rel.prerelease && is_newer_version(CURRENT_VERSION, &latest_clean);

    // Prefer Windows .exe release asset, fallback to .zip
    let chosen_asset = rel
        .assets
        .iter()
        .find(|a| a.name.to_lowercase().ends_with(".exe"))
        .or_else(|| {
            rel.assets
                .iter()
                .find(|a| a.name.to_lowercase().ends_with(".zip"))
        });

    Ok(UpdateCheckResult {
        current_version: CURRENT_VERSION.to_string(),
        latest_version: latest_clean,
        has_update,
        release_name: rel.name.unwrap_or_else(|| rel.tag_name.clone()),
        release_notes: rel.body.unwrap_or_default(),
        release_url: if rel.html_url.is_empty() {
            RELEASES_PAGE_URL.to_string()
        } else {
            rel.html_url
        },
        published_at: rel.published_at.unwrap_or_default(),
        asset_name: chosen_asset.map(|a| a.name.clone()),
        asset_url: chosen_asset.map(|a| a.browser_download_url.clone()),
        asset_size: chosen_asset.map(|a| a.size),
        checked_at,
        status_note: if has_update {
            "发现新版本".to_string()
        } else {
            "已是最新版本".to_string()
        },
    })
}

pub struct UpdateDownloader {
    cancel_flag: Arc<AtomicBool>,
    progress: Arc<Mutex<UpdateDownloadProgress>>,
    fallback_dir: PathBuf,
}

impl UpdateDownloader {
    pub fn new(app_data_dir: &Path) -> Self {
        Self {
            cancel_flag: Arc::new(AtomicBool::new(false)),
            progress: Arc::new(Mutex::new(UpdateDownloadProgress::default())),
            fallback_dir: app_data_dir.to_path_buf(),
        }
    }

    pub fn progress(&self) -> UpdateDownloadProgress {
        self.progress.lock().unwrap().clone()
    }

    pub fn cancel(&self) {
        self.cancel_flag.store(true, Ordering::SeqCst);
    }

    pub fn start_download(
        self: &Arc<Self>,
        asset_url: String,
        asset_name: String,
        expected_size: Option<u64>,
        app: AppHandle,
    ) -> Result<UpdateDownloadProgress> {
        if !is_allowed_download_url(&asset_url) {
            return Err(anyhow!("下载链接不受信任，仅允许从官方 GitHub Releases 下载"));
        }
        let clean_name = sanitize_filename(&asset_name)
            .ok_or_else(|| anyhow!("无效的文件名: {}", asset_name))?;
        {
            let cur = self.progress.lock().unwrap();
            if cur.running {
                return Ok(cur.clone());
            }
        }

        self.cancel_flag.store(false, Ordering::SeqCst);
        let init = UpdateDownloadProgress {
            running: true,
            downloaded_bytes: 0,
            total_bytes: expected_size.unwrap_or(0),
            file_name: clean_name.clone(),
            saved_path: None,
            finished: false,
            cancelled: false,
            error: None,
        };
        *self.progress.lock().unwrap() = init.clone();
        let _ = app.emit("update-download-progress", &init);

        let dl_mgr = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            let dest_dir = resolve_download_dir(&dl_mgr.fallback_dir);
            let _ = tokio::fs::create_dir_all(&dest_dir).await;
            let dest_path = dest_dir.join(&clean_name);
            let part_path = dest_dir.join(format!("{}.part", clean_name));

            let outcome: Result<PathBuf> = async {
                let client = reqwest::Client::builder()
                    .user_agent(format!("FGOMasterToolkit/{}", CURRENT_VERSION))
                    .connect_timeout(Duration::from_secs(12))
                    .build()?;
                let mut resp = client
                    .get(&asset_url)
                    .send()
                    .await
                    .map_err(|e| anyhow!("连接下载服务器失败: {}", e))?;
                if !resp.status().is_success() {
                    return Err(anyhow!("下载失败（HTTP {}）", resp.status().as_u16()));
                }
                let total = resp.content_length().or(expected_size).unwrap_or(0);
                {
                    let mut p = dl_mgr.progress.lock().unwrap();
                    p.total_bytes = total;
                }

                let mut file = tokio::fs::File::create(&part_path).await?;
                let mut downloaded: u64 = 0;
                let mut last_emit = Instant::now();

                while let Some(chunk) = resp.chunk().await? {
                    if dl_mgr.cancel_flag.load(Ordering::SeqCst) {
                        drop(file);
                        let _ = tokio::fs::remove_file(&part_path).await;
                        return Err(anyhow!("__CANCELLED__"));
                    }
                    file.write_all(&chunk).await?;
                    downloaded += chunk.len() as u64;
                    if last_emit.elapsed() >= Duration::from_millis(120) {
                        last_emit = Instant::now();
                        let snap = {
                            let mut p = dl_mgr.progress.lock().unwrap();
                            p.downloaded_bytes = downloaded;
                            p.clone()
                        };
                        let _ = app.emit("update-download-progress", &snap);
                    }
                }
                file.flush().await?;
                drop(file);

                if dest_path.exists() {
                    let _ = tokio::fs::remove_file(&dest_path).await;
                }
                tokio::fs::rename(&part_path, &dest_path).await?;
                Ok(dest_path)
            }
            .await;

            if outcome.is_err() {
                let _ = tokio::fs::remove_file(&part_path).await;
            }

            let final_snap = {
                let mut p = dl_mgr.progress.lock().unwrap();
                p.running = false;
                match outcome {
                    Ok(saved) => {
                        if p.total_bytes > 0 {
                            p.downloaded_bytes = p.total_bytes.max(p.downloaded_bytes);
                        }
                        p.finished = true;
                        p.cancelled = false;
                        p.saved_path = Some(saved.to_string_lossy().to_string());
                        p.error = None;
                    }
                    Err(e) if e.to_string() == "__CANCELLED__" => {
                        p.cancelled = true;
                        p.finished = false;
                        p.error = None;
                    }
                    Err(e) => {
                        p.finished = false;
                        p.cancelled = false;
                        p.error = Some(e.to_string());
                    }
                }
                p.clone()
            };
            let _ = app.emit("update-download-progress", &final_snap);
        });

        Ok(init)
    }
}

const ALLOWED_GITHUB_REPO_URL: &str = "https://github.com/kmc130908/fgo-master-toolkit";

fn is_allowed_github_page_url(url: &str) -> bool {
    let Some(rest) = url.strip_prefix(ALLOWED_GITHUB_REPO_URL) else {
        return false;
    };
    if !rest.is_empty() && !rest.starts_with('/') {
        return false;
    }
    !url.chars().any(|c| {
        c.is_whitespace()
            || c.is_control()
            || matches!(c, '&' | '|' | '<' | '>' | '^' | '%' | '"' | '\'' | '`')
    })
}

pub fn open_github_url(url: &str) -> Result<()> {
    let trimmed = url.trim();
    if trimmed != url || !is_allowed_github_page_url(trimmed) {
        return Err(anyhow!("仅允许打开官方 GitHub 仓库链接"));
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        std::process::Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", trimmed])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()?;
    }
    Ok(())
}

pub fn reveal_in_explorer(file_path: &str) -> Result<()> {
    let p = Path::new(file_path);
    if !p.exists() {
        return Err(anyhow!("文件不存在: {}", file_path));
    }
    #[cfg(windows)]
    {
        std::process::Command::new("explorer.exe")
            .arg(format!("/select,{}", file_path))
            .spawn()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_semver_comparison_and_url_validation() {
        assert_eq!(parse_semver("v0.7.3"), Some((0, 7, 3)));
        assert_eq!(parse_semver("0.10.0-rc.1"), Some((0, 10, 0)));
        assert!(is_newer_version("0.7.3", "v0.7.4"));
        assert!(is_newer_version("0.7.3", "v0.10.0"));
        assert!(is_newer_version("0.7.3", "1.0.0"));
        assert!(!is_newer_version("0.7.3", "v0.7.3"));
        assert!(!is_newer_version("0.7.3", "v0.7.2"));

        assert!(is_allowed_download_url(
            "https://github.com/kmc130908/fgo-master-toolkit/releases/download/v0.7.4/FGO_v0.7.4.exe"
        ));
        assert!(!is_allowed_download_url("https://evil.example.com/a.exe"));
        assert!(sanitize_filename("FGO御主工具箱_v0.7.4.exe").is_some());
        assert!(sanitize_filename("../evil.exe").is_none());
    }

    #[test]
    fn test_open_github_url_validation_rejects_injection_and_evil_suffixes() {
        assert!(is_allowed_github_page_url(
            "https://github.com/kmc130908/fgo-master-toolkit"
        ));
        assert!(is_allowed_github_page_url(
            "https://github.com/kmc130908/fgo-master-toolkit/releases"
        ));
        assert!(is_allowed_github_page_url(
            "https://github.com/kmc130908/fgo-master-toolkit/releases/tag/v0.9.0"
        ));

        // Command injection / metacharacters / evil repo suffix / whitespace / quotes
        assert!(!is_allowed_github_page_url(
            "https://github.com/kmc130908/fgo-master-toolkit&calc"
        ));
        assert!(!is_allowed_github_page_url(
            "https://github.com/kmc130908/fgo-master-toolkit-evil"
        ));
        assert!(!is_allowed_github_page_url(
            "https://github.com/kmc130908/fgo-master-toolkit/releases/tag/v1&calc"
        ));
        assert!(!is_allowed_github_page_url(
            "https://github.com/kmc130908/fgo-master-toolkit/releases | calc"
        ));
        assert!(!is_allowed_github_page_url(
            "https://github.com/kmc130908/fgo-master-toolkit/releases\"calc\""
        ));
        assert!(!is_allowed_github_page_url(
            "https://github.com/kmc130908/fgo-master-toolkit/releases'calc'"
        ));
        assert!(!is_allowed_github_page_url(
            "https://github.com/kmc130908/fgo-master-toolkit/releases`calc`"
        ));
        assert!(!is_allowed_github_page_url(
            "https://github.com/kmc130908/fgo-master-toolkit/releases\ncalc"
        ));
        assert!(!is_allowed_github_page_url(
            "https://github.com/kmc130908/fgo-master-toolkit/releases\t"
        ));
        assert!(!is_allowed_github_page_url(
            "https://github.com/kmc130908/fgo-master-toolkit/releases%20"
        ));
        assert!(open_github_url("https://github.com/kmc130908/fgo-master-toolkit&calc").is_err());
        assert!(open_github_url("https://github.com/kmc130908/fgo-master-toolkit-evil").is_err());
        assert!(open_github_url("https://github.com/kmc130908/fgo-master-toolkit/releases ").is_err());
    }
}
