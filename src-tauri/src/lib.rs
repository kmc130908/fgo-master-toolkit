mod adb;
mod db;
mod img_cache;
mod master;
mod models;
mod parser;
mod proxy;
mod tray;
mod updater;
mod watcher;

use adb::{AdbProxyTracker, ManagedAdbProxyEntry};
use db::Database;
use img_cache::{ImageCacheManager, ImageCacheStats, OfflineDownloadProgress};
use models::{
    AccountSnapshotSummary, AdbCertInstallResult, AdbDeviceHealth, AdbDiscovery,
    AdbSetProxyResult, AppSettings, AppSettingsPatch, CustomTeam, ImportHistoryItem, MasterData,
    ParsedAccount, ProxyStatus, ServantDetail, WatcherStatus,
};
use proxy::ProxyManager;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, State};
use updater::{UpdateCheckResult, UpdateDownloadProgress, UpdateDownloader};
use watcher::FolderWatcher;

const KV_PROXY_RESTORE_WARNINGS: &str = "last_proxy_restore_warnings";
const KV_MANAGED_ADB_PROXIES: &str = "managed_adb_proxies";
const KV_LAST_UPDATE_CHECK_TS: &str = "last_update_check_ts";
const KV_LAST_UPDATE_CHECK_RESULT: &str = "last_update_check_result";

pub(crate) struct AppState {
    pub(crate) db: Arc<Database>,
    watcher: FolderWatcher,
    pub(crate) proxy: ProxyManager,
    img_cache: Arc<ImageCacheManager>,
    updater: Arc<UpdateDownloader>,
    app_data_dir: PathBuf,
    pub(crate) master_cache: Mutex<Option<MasterData>>,
    /// Safe cross-process tracker of ADB devices whose http_proxy was modified by this app (R02).
    pub(crate) adb_tracker: AdbProxyTracker,
    /// Deferred maximize & show flags so main window never flashes blank at default size before React paints.
    pub(crate) should_maximize_on_show: AtomicBool,
    pub(crate) window_shown: AtomicBool,
    /// True ONLY when performing a real app exit (distinguishes quit from Lightweight Mode window destruction).
    pub(crate) is_exiting: AtomicBool,
    /// True when the main WebView2 window has been destroyed for Lightweight Mode while Rust stays alive in tray.
    pub(crate) in_lightweight_mode: AtomicBool,
    /// Ensures exit-time proxy/ADB cleanup runs once across CloseRequested / tray Quit / RunEvent::Exit.
    exit_cleanup_done: AtomicBool,
    /// Generation counter for the background `adb reverse` keepalive task so restarting proxy replaces old loops.
    tunnel_keepalive_gen: AtomicU64,
}

fn persist_managed_adb_proxies(db: &Database, tracker: &AdbProxyTracker) {
    let entries = tracker.entries();
    if entries.is_empty() {
        let _ = db.delete_kv(KV_MANAGED_ADB_PROXIES);
    } else if let Ok(json) = serde_json::to_string(&entries) {
        let _ = db.save_kv(KV_MANAGED_ADB_PROXIES, &json);
    }
}

fn load_managed_adb_proxies(db: &Database) -> Vec<ManagedAdbProxyEntry> {
    db.load_kv(KV_MANAGED_ADB_PROXIES)
        .ok()
        .flatten()
        .and_then(|s| serde_json::from_str::<Vec<ManagedAdbProxyEntry>>(&s).ok())
        .unwrap_or_default()
}

/// Restore all ADB devices whose proxy was modified by this app (including entries persisted across restarts).
/// Verifies current device proxy before overwriting, keeps failed devices persisted for retry,
/// and never wipes unresolved warnings when no restore attempt ran (R02).
pub(crate) fn cleanup_all_adb_proxies(state: &AppState) -> Vec<String> {
    let custom_adb = state
        .db
        .load_settings()
        .ok()
        .map(|s| s.custom_adb_path.trim().to_string())
        .filter(|s| !s.is_empty());
    let custom_ref = custom_adb.as_deref();
    let entries_snapshot = state.adb_tracker.entries();
    let (attempted, warnings) = state.adb_tracker.restore_all_verified_with(
        |serial| adb::get_device_proxy(serial, custom_ref),
        |serial, orig| adb::restore_device_proxy(serial, orig, custom_ref),
    );
    for entry in entries_snapshot {
        if let Some(port) = entry
            .applied_proxy
            .strip_prefix("127.0.0.1:")
            .and_then(|p| p.parse::<u16>().ok())
        {
            adb::remove_adb_reverse(&entry.serial, port, custom_ref);
        }
    }
    persist_managed_adb_proxies(&state.db, &state.adb_tracker);
    if attempted > 0 {
        if warnings.is_empty() {
            let _ = state.db.delete_kv(KV_PROXY_RESTORE_WARNINGS);
        } else if let Ok(json) = serde_json::to_string(&warnings) {
            let _ = state.db.save_kv(KV_PROXY_RESTORE_WARNINGS, &json);
        }
        warnings
    } else {
        load_persisted_restore_warnings(&state.db)
    }
}

/// Idempotent exit cleanup for proxy listener and managed ADB device proxies.
pub(crate) fn shutdown_on_exit(state: &AppState) {
    state.proxy.stop();
    if !state.exit_cleanup_done.swap(true, Ordering::SeqCst) {
        let _ = cleanup_all_adb_proxies(state);
    }
}

/// Unified window reveal helper for BOTH frontend first-paint and 1.5s fallback (R01).
/// Runs synchronously on the main UI thread so Tao 0.38's `set_maximized` + `set_visible(true)` + `set_focus()`
/// execute in strict order without racing, always calls `show()` explicitly, and only marks `window_shown`
/// once `is_visible()` confirms the window is visible!
#[cfg(desktop)]
pub(crate) fn reveal_main_window(window: &tauri::WebviewWindow) {
    let win = window.clone();
    let _ = window.run_on_main_thread(move || {
        let state = win.state::<AppState>();
        if state.window_shown.load(Ordering::SeqCst) && win.is_visible().unwrap_or(false) {
            return;
        }
        let should_max = state.should_maximize_on_show.load(Ordering::SeqCst);
        if should_max && !win.is_maximized().unwrap_or(false) {
            let _ = win.maximize();
        }
        let show_ok = win.show().is_ok();
        if should_max && !win.is_maximized().unwrap_or(false) {
            let _ = win.maximize();
        }
        let visible = win.is_visible().unwrap_or(show_ok);
        if visible {
            state.should_maximize_on_show.store(false, Ordering::SeqCst);
            state.window_shown.store(true, Ordering::SeqCst);
            let _ = win.set_focus();
        }
    });
}

#[cfg(not(desktop))]
pub(crate) fn reveal_main_window(_window: &tauri::WebviewWindow) {}

fn load_persisted_restore_warnings(db: &Database) -> Vec<String> {
    db.load_kv(KV_PROXY_RESTORE_WARNINGS)
        .ok()
        .flatten()
        .and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok())
        .unwrap_or_default()
}

#[tauri::command]
fn get_account(state: State<AppState>) -> Result<Option<ParsedAccount>, String> {
    let acc_opt = state.db.load_account().map_err(|e| e.to_string())?;
    if let Some(acc) = acc_opt {
        if acc.schema_version < models::CURRENT_ACCOUNT_SCHEMA_VERSION
            && !acc.account_key.is_empty()
        {
            if let Some(hydrated) = state
                .db
                .hydrate_account_from_own_raw_atomic(&acc.account_key)
                .map_err(|e| e.to_string())?
            {
                return Ok(Some(hydrated));
            }
        }
        return Ok(Some(acc));
    }
    Ok(None)
}

#[tauri::command]
async fn get_class_boards(
    region: Option<String>,
    force_refresh: Option<bool>,
    state: State<'_, AppState>,
) -> Result<models::ClassBoardBundle, String> {
    let norm = if region
        .as_deref()
        .map(|s| s.eq_ignore_ascii_case("jp"))
        .unwrap_or(false)
    {
        "jp"
    } else {
        "cn"
    };
    let kv_key = format!("class_boards_cache_v2_{}", norm);
    let cached: Option<models::ClassBoardBundle> = state
        .db
        .load_kv(&kv_key)
        .ok()
        .flatten()
        .and_then(|s| serde_json::from_str::<models::ClassBoardBundle>(&s).ok())
        .filter(|b| !b.boards.is_empty());

    if !force_refresh.unwrap_or(false) {
        if let Some(bundle) = cached {
            return Ok(bundle);
        }
    }

    match master::fetch_class_boards(norm).await {
        Ok(bundle) => {
            if let Ok(json) = serde_json::to_string(&bundle) {
                let _ = state.db.save_kv(&kv_key, &json);
            }
            Ok(bundle)
        }
            Err(err) => {
                if let Some(bundle) = cached {
                    Ok(bundle)
                } else {
                    Err(format!("获取星图数据失败: {}", err))
                }
            }
        }
}

#[tauri::command]
async fn get_gacha_banners(
    region: Option<String>,
    force_refresh: Option<bool>,
    state: State<'_, AppState>,
) -> Result<models::GachaBannerBundle, String> {
    let norm = if region
        .as_deref()
        .map(|s| s.eq_ignore_ascii_case("jp"))
        .unwrap_or(false)
    {
        "jp"
    } else {
        "cn"
    };
    let kv_key = format!("gacha_banners_cache_v3_{}", norm);
    let cached: Option<models::GachaBannerBundle> = state
        .db
        .load_kv(&kv_key)
        .ok()
        .flatten()
        .and_then(|s| serde_json::from_str::<models::GachaBannerBundle>(&s).ok())
        .filter(|b| !b.banners.is_empty());

    let cache_needs_jp_retranslate = norm == "jp"
        && cached
            .as_ref()
            .map(|b| {
                b.banners
                    .iter()
                    .any(|x| !x.name.is_empty() && x.raw_name.is_empty())
            })
            .unwrap_or(false);

    if !force_refresh.unwrap_or(false) && !cache_needs_jp_retranslate {
        if let Some(bundle) = cached {
            return Ok(bundle);
        }
    }

    match master::fetch_gacha_banners(norm).await {
        Ok(bundle) => {
            if let Ok(json) = serde_json::to_string(&bundle) {
                let _ = state.db.save_kv(&kv_key, &json);
            }
            Ok(bundle)
        }
        Err(err) => {
            if let Some(bundle) = cached {
                Ok(bundle)
            } else {
                Err(format!("获取卡池表失败: {}", err))
            }
        }
    }
}

#[tauri::command]
fn get_gacha_analysis(state: State<AppState>) -> Result<models::GachaAnalysisPayload, String> {
    let Some((account_key, data_version, raw_packet_opt, live_draws)) = state
        .db
        .load_active_account_gacha_state()
        .map_err(|e| e.to_string())?
    else {
        return Ok(models::GachaAnalysisPayload {
            account_key: String::new(),
            data_version: 0,
            snapshot: models::GachaSnapshotData::default(),
            live_draws: Vec::new(),
        });
    };

    // Monotonic data_version cache key (R06): guarantees zero stale hits even on same-second / same-length reimports
    let cache_key = format!("gacha_snapshot_cache_v3:{}", account_key);
    let stamp = format!("v{}:{}", data_version, raw_packet_opt.as_ref().map(|s| s.len()).unwrap_or(0));

    let cached_snapshot: Option<models::GachaSnapshotData> = if data_version > 0 {
        state
            .db
            .load_kv(&cache_key)
            .ok()
            .flatten()
            .and_then(|raw_kv| serde_json::from_str::<serde_json::Value>(&raw_kv).ok())
            .and_then(|val| {
                if val.get("stamp").and_then(|s| s.as_str()) == Some(stamp.as_str()) {
                    serde_json::from_value::<models::GachaSnapshotData>(
                        val.get("snapshot")?.clone(),
                    )
                    .ok()
                } else {
                    None
                }
            })
    } else {
        None
    };

    let snapshot = if let Some(s) = cached_snapshot {
        s
    } else {
        let computed = match raw_packet_opt.as_deref() {
            Some(raw) => parser::extract_gacha_snapshot_from_raw(raw),
            None => models::GachaSnapshotData::default(),
        };
        if data_version > 0 {
            if let Ok(wrapped) = serde_json::to_string(&serde_json::json!({
                "stamp": stamp,
                "snapshot": &computed,
            })) {
                let _ = state.db.save_kv(&cache_key, &wrapped);
            }
        }
        computed
    };

    Ok(models::GachaAnalysisPayload {
        account_key,
        data_version,
        snapshot,
        live_draws,
    })
}

#[tauri::command]
fn export_gacha_draws_json(state: State<AppState>) -> Result<String, String> {
    let payload = get_gacha_analysis(state)?;
    serde_json::to_string_pretty(&payload).map_err(|e| format!("序列化抽卡数据失败: {}", e))
}

#[tauri::command]
fn import_gacha_draws_json(
    json_text: String,
    expected_account_key: Option<String>,
    state: State<AppState>,
) -> Result<usize, String> {
    let acc = state
        .db
        .load_account()
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "请先同步或选择一个账号".to_string())?;
    if let Some(exp) = expected_account_key.as_deref() {
        let exp_trim = exp.trim();
        if !exp_trim.is_empty() && exp_trim != acc.account_key {
            return Err("当前活动账号已切换，请确认目标账号后重新导入".to_string());
        }
    }
    let draws: Vec<models::GachaDrawRecord> =
        if let Ok(payload) = serde_json::from_str::<models::GachaAnalysisPayload>(&json_text) {
            let src_key = payload.account_key.trim();
            if !src_key.is_empty() && src_key != acc.account_key {
                return Err(format!(
                    "该抽卡备份属于另一账号（{}），与当前账号（{}）不匹配，已拒绝导入以防串号",
                    src_key, acc.account_key
                ));
            }
            payload.live_draws
        } else if let Ok(list) = serde_json::from_str::<Vec<models::GachaDrawRecord>>(&json_text) {
            list
        } else {
            return Err("无法识别的抽卡备份 JSON 格式".to_string());
        };
    state
        .db
        .insert_gacha_draws(&acc.account_key, &draws)
        .map_err(|e| format!("导入抽卡记录失败: {}", e))
}

#[tauri::command]
fn list_accounts(state: State<AppState>) -> Result<Vec<models::AccountSummary>, String> {
    state.db.list_accounts().map_err(|e| e.to_string())
}

#[tauri::command]
fn switch_account(
    account_key: String,
    state: State<AppState>,
    app: AppHandle,
) -> Result<ParsedAccount, String> {
    let mut acc = state
        .db
        .switch_account(&account_key)
        .map_err(|e| format!("切换账号失败: {}", e))?;
    if acc.schema_version < models::CURRENT_ACCOUNT_SCHEMA_VERSION {
        if let Some(hydrated) = state
            .db
            .hydrate_account_from_own_raw_atomic(&acc.account_key)
            .map_err(|e| format!("账号回填失败: {}", e))?
        {
            acc = hydrated;
        }
    }
    let _ = app.emit("account-updated", &acc);
    Ok(acc)
}

#[tauri::command]
fn rename_account(
    account_key: String,
    alias: String,
    state: State<AppState>,
) -> Result<Vec<models::AccountSummary>, String> {
    state
        .db
        .rename_account(&account_key, &alias)
        .map_err(|e| format!("重命名账号失败: {}", e))
}

#[tauri::command]
fn delete_account(
    account_key: String,
    state: State<AppState>,
    app: AppHandle,
) -> Result<Option<ParsedAccount>, String> {
    let next = state
        .db
        .delete_account(&account_key)
        .map_err(|e| format!("删除账号失败: {}", e))?;
    if let Some(ref acc) = next {
        let _ = app.emit("account-updated", acc);
    } else {
        let _ = app.emit("account-cleared", ());
    }
    Ok(next)
}

#[tauri::command]
fn import_packet_file(
    path: String,
    state: State<AppState>,
    app: AppHandle,
) -> Result<ParsedAccount, String> {
    let raw = std::fs::read_to_string(&path).map_err(|e| format!("读取文件失败: {}", e))?;
    let label = PathBuf::from(&path)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("manual_file")
        .to_string();
    let parsed = parser::parse_ac_response(&raw, "manual", &label).map_err(|e| e.to_string())?;
    let saved = state
        .db
        .save_account_with_raw(&parsed, Some(&raw))
        .map_err(|e| format!("保存账号与原始抓包失败: {}", e))?;
    let _ = app.emit("account-updated", &saved);
    Ok(saved)
}

#[tauri::command]
fn import_packet_text(
    raw: String,
    label: Option<String>,
    state: State<AppState>,
    app: AppHandle,
) -> Result<ParsedAccount, String> {
    let lbl = label.unwrap_or_else(|| "pasted_packet".to_string());
    let parsed = parser::parse_ac_response(&raw, "manual", &lbl).map_err(|e| e.to_string())?;
    let saved = state
        .db
        .save_account_with_raw(&parsed, Some(&raw))
        .map_err(|e| format!("保存账号与原始抓包失败: {}", e))?;
    let _ = app.emit("account-updated", &saved);
    Ok(saved)
}

#[tauri::command]
fn get_raw_packet_meta(state: State<AppState>) -> Result<Option<models::RawPacketMeta>, String> {
    state.db.load_raw_packet_meta().map_err(|e| e.to_string())
}

#[tauri::command]
fn export_latest_raw_packet(
    target_path: String,
    pretty: Option<bool>,
    state: State<AppState>,
) -> Result<String, String> {
    let raw_json = state
        .db
        .load_raw_packet()
        .map_err(|e| e.to_string())?
        .ok_or_else(|| {
            "暂无可导出的原始抓包数据：请先执行一次抓包同步或导入抓包文件。".to_string()
        })?;
    let output = if pretty.unwrap_or(false) {
        let val: serde_json::Value =
            serde_json::from_str(&raw_json).map_err(|e| format!("解析缓存抓包失败: {}", e))?;
        serde_json::to_string_pretty(&val).map_err(|e| format!("格式化 JSON 失败: {}", e))?
    } else {
        raw_json
    };
    if let Some(parent) = PathBuf::from(&target_path).parent() {
        if !parent.as_os_str().is_empty() {
            let _ = std::fs::create_dir_all(parent);
        }
    }
    std::fs::write(&target_path, output.as_bytes())
        .map_err(|e| format!("写入抓包文件失败: {}", e))?;
    Ok(target_path)
}

#[tauri::command]
fn get_latest_raw_packet_text(state: State<AppState>) -> Result<String, String> {
    state
        .db
        .load_raw_packet()
        .map_err(|e| e.to_string())?
        .ok_or_else(|| {
            "暂无可复制的原始抓包数据：请先执行一次抓包同步或导入抓包文件。".to_string()
        })
}

#[tauri::command]
fn save_image_file(target_path: String, data: Vec<u8>) -> Result<String, String> {
    const MAX_IMAGE_BYTES: usize = 32 * 1024 * 1024;
    if data.is_empty() {
        return Err("图片数据为空".to_string());
    }
    if data.len() > MAX_IMAGE_BYTES {
        return Err("图片体积超过 32 MB 限制".to_string());
    }
    let path = PathBuf::from(&target_path);
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if !matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "webp") {
        return Err("仅允许保存 png / jpg / jpeg / webp 格式图片".to_string());
    }
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            let _ = std::fs::create_dir_all(parent);
        }
    }
    std::fs::write(&path, &data).map_err(|e| format!("保存图片失败: {}", e))?;
    Ok(target_path)
}

#[tauri::command]
fn get_import_history(state: State<AppState>) -> Result<Vec<ImportHistoryItem>, String> {
    state.db.list_import_history().map_err(|e| e.to_string())
}

#[tauri::command]
fn list_account_snapshots(state: State<AppState>) -> Result<Vec<AccountSnapshotSummary>, String> {
    state.db.list_account_snapshots().map_err(|e| e.to_string())
}

#[tauri::command]
fn restore_account_snapshot(
    snapshot_id: i64,
    state: State<AppState>,
    app: AppHandle,
) -> Result<ParsedAccount, String> {
    let acc = state
        .db
        .restore_account_snapshot(snapshot_id)
        .map_err(|e| format!("恢复快照失败: {}", e))?;
    let _ = app.emit("account-updated", &acc);
    Ok(acc)
}

#[tauri::command]
async fn get_master_data(
    force_refresh: bool,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<MasterData, String> {
    let details_rev = state
        .db
        .get_servant_details_revision()
        .ok()
        .flatten()
        .unwrap_or_default();
    let has_details = !details_rev.is_empty()
        && state
            .db
            .has_servant_details_for_revision(&details_rev)
            .unwrap_or(false);
    let mut existing_local: Option<MasterData> = None;
    let mut needs_material_refresh = false;
    if !force_refresh && has_details {
        if let Some(cached) = state.master_cache.lock().unwrap().clone() {
            if cached.revision == details_rev {
                existing_local = Some(cached);
            }
        }
        if existing_local.is_none() {
            if let Ok(Some(disk)) =
                master::load_cached_master_for_revision(&state.app_data_dir, &details_rev)
            {
                if !disk.revision.is_empty() && disk.revision == details_rev {
                    existing_local = Some(disk);
                }
            }
        }
        if let Some(ref local) = existing_local {
            let has_materials = state
                .db
                .has_servant_material_data(&details_rev)
                .unwrap_or(true);
            if !has_materials {
                needs_material_refresh = true;
            } else if !master::should_upgrade_from_embedded_seed(local) {
                *state.master_cache.lock().unwrap() = Some(local.clone());
                return Ok(local.clone());
            }
        }
    }

    // Offline-first initial seed hydration / newer-exe auto-upgrade: runs inside spawn_blocking so
    // gzip decompression + 477-row SQLite transaction never block a Tokio async worker thread.
    if !force_refresh {
        let app_c = app.clone();
        let require_seed_materials = needs_material_refresh;
        let seeded = tauri::async_runtime::spawn_blocking(move || -> Result<MasterData, String> {
            let st = app_c.state::<AppState>();
            let (seed_data, seed_details) =
                master::load_embedded_master_seed().map_err(|e| format!("{:#}", e))?;
            if require_seed_materials && !master::details_have_material_data(&seed_details) {
                return Err("embedded master seed lacks material data".to_string());
            }
            master::commit_master_update(&st.db, &st.app_data_dir, &seed_data, &seed_details)
                .map_err(|e| format!("{:#}", e))?;
            drop(seed_details);
            *st.master_cache.lock().unwrap() = Some(seed_data.clone());
            st.db.shrink_memory();
            tray::trim_process_working_set();
            Ok(seed_data)
        })
        .await
        .ok()
        .and_then(|r| r.ok());
        if let Some(seed_data) = seeded {
            return Ok(seed_data);
        }
        if !needs_material_refresh {
            if let Some(local) = existing_local {
                *state.master_cache.lock().unwrap() = Some(local.clone());
                return Ok(local);
            }
        }
    }

    let (data, details) = match master::fetch_and_build_cn_master(&state.app_data_dir).await {
        Ok(res) => res,
        Err(e) => {
            if !force_refresh {
                if let Some(local) = existing_local {
                    *state.master_cache.lock().unwrap() = Some(local.clone());
                    return Ok(local);
                }
            }
            return Err(format!("{:#}", e));
        }
    };
    // Stage versioned details -> write summary JSON -> switch active revision ONLY when both succeed (R06)
    master::commit_master_update(&state.db, &state.app_data_dir, &data, &details)
        .map_err(|e| format!("更新国服图鉴缓存失败（已保留原版本）: {:#}", e))?;
    drop(details);
    *state.master_cache.lock().unwrap() = Some(data.clone());
    state.db.shrink_memory();
    tray::trim_process_working_set();
    Ok(data)
}

#[tauri::command]
async fn import_offline_image_pack(
    zip_path: String,
    app: AppHandle,
) -> Result<img_cache::ImagePackImportResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let trimmed = zip_path.trim();
        if trimmed.is_empty() {
            return Err("未选择离线图片压缩包文件".to_string());
        }
        state
            .img_cache
            .import_zip_archive(std::path::Path::new(trimmed), Some(&app))
    })
    .await
    .map_err(|e| format!("导入离线图片包任务异常: {}", e))?
}

#[tauri::command]
fn get_servant_detail(
    svt_id: u32,
    revision: Option<String>,
    state: State<AppState>,
) -> Result<Option<ServantDetail>, String> {
    state
        .db
        .get_servant_detail(svt_id, revision.as_deref())
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn get_image_cache_stats(state: State<AppState>) -> ImageCacheStats {
    state.img_cache.stats()
}

#[tauri::command]
fn get_offline_download_progress(state: State<AppState>) -> OfflineDownloadProgress {
    state.img_cache.progress()
}

#[tauri::command]
fn cancel_offline_download(state: State<AppState>) -> OfflineDownloadProgress {
    state.img_cache.cancel_download();
    state.img_cache.progress()
}

#[tauri::command]
async fn clear_image_cache(state: State<'_, AppState>) -> Result<ImageCacheStats, String> {
    let img_cache = Arc::clone(&state.img_cache);
    tokio::task::spawn_blocking(move || {
        img_cache.clear_cache()?;
        Ok::<ImageCacheStats, anyhow::Error>(img_cache.stats())
    })
    .await
    .map_err(|e| format!("清空缓存任务异常: {}", e))?
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn change_image_cache_dir(
    new_dir: String,
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<ImageCacheStats, String> {
    let trimmed = new_dir.trim().to_string();
    if trimmed.is_empty() {
        return Err("请选择有效的文件夹路径".to_string());
    }
    let img_cache = Arc::clone(&state.img_cache);
    let db = Arc::clone(&state.db);
    let target = PathBuf::from(&trimmed);
    let app_clone = app.clone();
    let stats = tokio::task::spawn_blocking(move || {
        let st = img_cache.migrate_cache_dir(target, Some(&app_clone))?;
        let persist_val = if st.is_default_dir {
            String::new()
        } else {
            st.cache_dir.clone()
        };
        db.update_settings_atomic(|s| {
            s.image_cache_dir = persist_val;
        })?;
        Ok::<ImageCacheStats, anyhow::Error>(st)
    })
    .await
    .map_err(|e| format!("迁移任务异常: {}", e))?
    .map_err(|e| e.to_string())?;
    Ok(stats)
}

#[tauri::command]
async fn reset_image_cache_dir(
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<ImageCacheStats, String> {
    let img_cache = Arc::clone(&state.img_cache);
    let db = Arc::clone(&state.db);
    let default_target = img_cache.default_dir();
    let app_clone = app.clone();
    let stats = tokio::task::spawn_blocking(move || {
        let st = img_cache.migrate_cache_dir(default_target, Some(&app_clone))?;
        db.update_settings_atomic(|s| {
            s.image_cache_dir = String::new();
        })?;
        Ok::<ImageCacheStats, anyhow::Error>(st)
    })
    .await
    .map_err(|e| format!("恢复默认目录异常: {}", e))?
    .map_err(|e| e.to_string())?;
    Ok(stats)
}

#[tauri::command]
fn open_image_cache_dir(state: State<AppState>) -> Result<(), String> {
    let dir = state.img_cache.current_dir();
    let _ = std::fs::create_dir_all(&dir);
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer.exe")
            .arg(&dir)
            .spawn()
            .map_err(|e| format!("打开文件夹失败: {}", e))?;
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = dir;
    }
    Ok(())
}

#[tauri::command]
async fn start_offline_download(
    scope: String,
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<OfflineDownloadProgress, String> {
    // Atomically acquire exclusive preparation lock BEFORE any async network awaits (R12)
    let op_guard = state
        .img_cache
        .try_begin_op(img_cache::CacheOpKind::PreparingDownload)?;
    let master = state
        .master_cache
        .lock()
        .unwrap()
        .clone()
        .or_else(|| {
            let rev = state
                .db
                .get_servant_details_revision()
                .ok()
                .flatten()
                .unwrap_or_default();
            master::load_cached_master_for_revision(&state.app_data_dir, &rev)
                .ok()
                .flatten()
        })
        .ok_or_else(|| "请先同步国服基础库后再下载离线图片资源".to_string())?;

    let mut urls: Vec<String> = Vec::new();
    let want_faces = matches!(scope.as_str(), "faces" | "all");
    let want_portraits_max = matches!(scope.as_str(), "portraits_max" | "all");
    let want_portraits_all = matches!(scope.as_str(), "portraits_all" | "all");
    let want_ce_graphs = matches!(scope.as_str(), "ce_graphs" | "all");

    if want_faces {
        for s in &master.servants {
            if !s.face.is_empty() {
                urls.push(s.face.clone());
            }
            if !s.bond_equip_face.is_empty() {
                urls.push(s.bond_equip_face.clone());
            }
        }
        for eq in &master.equips {
            if !eq.face.is_empty() {
                urls.push(eq.face.clone());
            }
        }
        for it in &master.items {
            if !it.icon.is_empty() {
                urls.push(it.icon.clone());
            }
        }
        for cc in &master.command_codes {
            if !cc.face.is_empty() {
                urls.push(cc.face.clone());
            }
        }
        // Ensure Class Board definitions are cached for offline star chart access (R16),
        // then include all Class Board square/item icons in the download manifest.
        let mut class_board_warnings: Vec<String> = Vec::new();
        for (region_code, cb_key) in [
            ("cn", "class_boards_cache_v2_cn"),
            ("jp", "class_boards_cache_v2_jp"),
        ] {
            let mut bundle_opt = state
                .db
                .load_kv(cb_key)
                .ok()
                .flatten()
                .and_then(|raw| serde_json::from_str::<models::ClassBoardBundle>(&raw).ok())
                .filter(|b| !b.boards.is_empty());

            // For full offline download ("all") or "faces", always ensure CN Class Board definition exists
            if bundle_opt.is_none() && (region_code == "cn" || scope == "all") {
                match master::fetch_class_boards(region_code).await {
                    Ok(fetched) => {
                        if let Ok(json) = serde_json::to_string(&fetched) {
                            let _ = state.db.save_kv(cb_key, &json);
                        }
                        bundle_opt = Some(fetched);
                    }
                    Err(err) => {
                        if region_code == "cn" {
                            class_board_warnings.push(format!("{}星图定义预拉取失败: {}", region_code.to_uppercase(), err));
                        }
                    }
                }
            }
            if let Some(bundle) = bundle_opt {
                for b in &bundle.boards {
                    for sq in &b.squares {
                        if !sq.icon.is_empty() {
                            urls.push(sq.icon.clone());
                        }
                        for it in &sq.items {
                            if !it.icon.is_empty() {
                                urls.push(it.icon.clone());
                            }
                        }
                    }
                }
            }
        }
        if !class_board_warnings.is_empty() {
            eprintln!(
                "[offline-download] 部分星图定义预拉取未完成: {}",
                class_board_warnings.join("；")
            );
        }
    }

    if want_ce_graphs {
        for eq in &master.equips {
            if !eq.chara_graph.is_empty() {
                urls.push(eq.chara_graph.clone());
            }
        }
        for cc in &master.command_codes {
            if !cc.chara_graph.is_empty() {
                urls.push(cc.chara_graph.clone());
            }
        }
    }

    if want_portraits_max || want_portraits_all || want_faces {
        if let Ok(details) = state.db.list_all_servant_details() {
            for d in details {
                if want_faces {
                    for sk in &d.skills {
                        if !sk.icon.is_empty() {
                            urls.push(sk.icon.clone());
                        }
                    }
                    for p in &d.class_passives {
                        if !p.icon.is_empty() {
                            urls.push(p.icon.clone());
                        }
                    }
                    for ap in &d.append_passives {
                        if !ap.icon.is_empty() {
                            urls.push(ap.icon.clone());
                        }
                    }
                }
                if want_portraits_all {
                    for g in &d.chara_graphs {
                        if !g.url.is_empty() {
                            urls.push(g.url.clone());
                        }
                    }
                } else if want_portraits_max {
                    if let Some(g) = d
                        .chara_graphs
                        .iter()
                        .find(|x| x.stage == "4")
                        .or_else(|| d.chara_graphs.last())
                    {
                        if !g.url.is_empty() {
                            urls.push(g.url.clone());
                        }
                    }
                }
            }
        }
    }

    Ok(state
        .img_cache
        .start_batch_download_with_guard(op_guard, scope, urls, app))
}

#[tauri::command]
fn get_settings(state: State<AppState>) -> Result<AppSettings, String> {
    state.db.load_settings().map_err(|e| e.to_string())
}

#[tauri::command]
fn get_watcher_status(state: State<AppState>) -> WatcherStatus {
    state.watcher.status()
}

#[tauri::command]
fn retry_watch_dir(state: State<AppState>, app: AppHandle) -> Result<WatcherStatus, String> {
    let settings = state.db.load_settings().map_err(|e| e.to_string())?;
    if !settings.watch_enabled || settings.watch_dir.trim().is_empty() {
        return Err("目录监控未开启或目录为空".to_string());
    }
    let pb = PathBuf::from(settings.watch_dir.trim());
    if !state.watcher.is_watching_dir(&pb) {
        state
            .watcher
            .start(pb, state.db.clone(), app)
            .map_err(|e| e.to_string())?;
    }
    Ok(state.watcher.status())
}

#[tauri::command]
fn patch_settings(
    patch: AppSettingsPatch,
    state: State<AppState>,
    app: AppHandle,
) -> Result<AppSettings, String> {
    let prev = state.db.load_settings().unwrap_or_default();
    let touches_watch = patch.watch_enabled.is_some() || patch.watch_dir.is_some();

    if touches_watch {
        let next_enabled = patch.watch_enabled.unwrap_or(prev.watch_enabled);
        let next_dir = patch
            .watch_dir
            .as_deref()
            .unwrap_or(&prev.watch_dir)
            .trim()
            .to_string();
        if next_enabled && !next_dir.is_empty() {
            let pb = PathBuf::from(&next_dir);
            // Retry starting whenever not currently watching target dir (covers startup failure recovery, R09),
            // while never restarting an already-healthy watcher on the same dir!
            if !state.watcher.is_watching_dir(&pb) {
                state
                    .watcher
                    .start(pb, state.db.clone(), app.clone())
                    .map_err(|e| e.to_string())?;
            }
        } else {
            state.watcher.stop();
        }
    }

    let next_theme = patch.theme.clone();
    let updated = state
        .db
        .update_settings_atomic(|s| {
            if let Some(d) = patch.watch_dir {
                s.watch_dir = d;
            }
            if let Some(en) = patch.watch_enabled {
                s.watch_enabled = en;
            }
            if let Some(port) = patch.proxy_port {
                s.proxy_port = port;
            }
            if let Some(th) = patch.theme {
                s.theme = th;
            }
            if let Some(b) = patch.last_quest_bond {
                s.last_quest_bond = Some(b);
            }
            if let Some(lbl) = patch.last_quest_label {
                s.last_quest_label = lbl;
            }
            if let Some(qid) = patch.last_quest_id {
                s.last_quest_id = qid;
            }
            if let Some(cat) = patch.last_quest_category {
                s.last_quest_category = cat;
            }
            if let Some(adb_p) = patch.custom_adb_path {
                s.custom_adb_path = adb_p.trim().to_string();
                adb::invalidate_adb_path_cache();
            }
        })
        .map_err(|e| e.to_string())?;
    if let Some(th) = next_theme {
        tray::apply_native_app_theme(&app, &th);
    }
    Ok(updated)
}

#[tauri::command]
fn update_settings(
    settings: AppSettings,
    state: State<AppState>,
    app: AppHandle,
) -> Result<AppSettings, String> {
    let prev = state.db.load_settings().unwrap_or_default();
    let prev_dir = prev.watch_dir.trim();
    let next_dir = settings.watch_dir.trim();
    let watch_changed = prev.watch_enabled != settings.watch_enabled || prev_dir != next_dir;
    let needs_watch_retry = settings.watch_enabled
        && !next_dir.is_empty()
        && !state.watcher.is_watching_dir(&PathBuf::from(next_dir));

    if watch_changed || needs_watch_retry {
        if settings.watch_enabled && !next_dir.is_empty() {
            let pb = PathBuf::from(next_dir);
            if !state.watcher.is_watching_dir(&pb) {
                state
                    .watcher
                    .start(pb, state.db.clone(), app.clone())
                    .map_err(|e| e.to_string())?;
            }
        } else {
            state.watcher.stop();
        }
    }
    state
        .db
        .save_settings(&settings)
        .map_err(|e| e.to_string())?;
    if prev.theme != settings.theme {
        tray::apply_native_app_theme(&app, &settings.theme);
    }
    Ok(settings)
}

#[tauri::command]
fn save_quest_selection(
    bond: u64,
    label: String,
    quest_id: Option<u32>,
    quest_category: Option<String>,
    state: State<AppState>,
) -> Result<(), String> {
    state
        .db
        .update_settings_atomic(|s| {
            s.last_quest_bond = Some(bond);
            s.last_quest_label = label;
            s.last_quest_id = quest_id;
            s.last_quest_category = quest_category.unwrap_or_default();
        })
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn show_main_window(window: tauri::WebviewWindow) {
    reveal_main_window(&window);
}

#[tauri::command]
fn scan_watch_dir_now(
    override_dir: Option<String>,
    state: State<AppState>,
    app: AppHandle,
) -> Result<ParsedAccount, String> {
    let settings = state.db.load_settings().map_err(|e| e.to_string())?;
    let target_dir = override_dir
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(settings.watch_dir);
    if target_dir.trim().is_empty() {
        return Err("请先配置 MuMu / Reqable 监控目录".to_string());
    }
    let dir = PathBuf::from(&target_dir);
    if !dir.exists() {
        return Err(format!("目录不存在: {}", dir.display()));
    }
    let mut candidates: Vec<(std::time::SystemTime, PathBuf)> = Vec::new();
    for entry in std::fs::read_dir(&dir).map_err(|e| e.to_string())? {
        let Ok(entry) = entry else { continue };
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let fname = path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_lowercase();
        if fname.contains("ac.php") || fname.ends_with(".json") {
            if let Ok(meta) = entry.metadata() {
                if let Ok(modified) = meta.modified() {
                    candidates.push((modified, path));
                }
            }
        }
    }
    candidates.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, path) in candidates {
        if let Ok(raw) = std::fs::read_to_string(&path) {
            let label = path
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("watched")
                .to_string();
            if let Ok(parsed) = parser::parse_ac_response(&raw, "watch", &label) {
                let saved = state
                    .db
                    .save_account_with_raw(&parsed, Some(&raw))
                    .map_err(|e| format!("保存账号与原始抓包失败: {}", e))?;
                let _ = app.emit("account-updated", &saved);
                return Ok(saved);
            }
        }
    }
    Err("目录中未找到有效的 FGO 登录抓包文件（ac.php）".to_string())
}

#[tauri::command]
fn get_proxy_status(state: State<AppState>) -> Result<ProxyStatus, String> {
    let _ = state.proxy.ensure_ca(&state.app_data_dir);
    let mut st = state.proxy.status();
    st.managed_devices = state.adb_tracker.managed_serials();
    st.restore_warnings = load_persisted_restore_warnings(&state.db);
    Ok(st)
}

#[cfg(desktop)]
fn spawn_adb_reverse_keepalive(app: AppHandle, gen_id: u64) {
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(8)).await;
            let (should_continue, port, targets, custom_adb) = {
                let state = app.state::<AppState>();
                if state.tunnel_keepalive_gen.load(Ordering::SeqCst) != gen_id
                    || !state.proxy.is_running()
                {
                    (false, 0, Vec::new(), None)
                } else {
                    let port = state.proxy.current_port();
                    let expected = format!("127.0.0.1:{}", port);
                    let targets: Vec<String> = state
                        .adb_tracker
                        .entries()
                        .into_iter()
                        .filter(|e| {
                            e.applied_proxy == expected && adb::is_local_emulator_serial(&e.serial)
                        })
                        .map(|e| e.serial)
                        .collect();
                    let custom_adb = state
                        .db
                        .load_settings()
                        .ok()
                        .map(|s| s.custom_adb_path.trim().to_string())
                        .filter(|s| !s.is_empty());
                    (true, port, targets, custom_adb)
                }
            };
            if !should_continue {
                break;
            }
            if port == 0 || targets.is_empty() {
                continue;
            }
            let healed = tokio::task::spawn_blocking(move || {
                let mut restored = Vec::new();
                for serial in targets {
                    if let Ok(false) = adb::is_adb_reverse_active(&serial, port, custom_adb.as_deref()) {
                        if adb::setup_adb_reverse(&serial, port, custom_adb.as_deref()).is_ok() {
                            restored.push(serial);
                        }
                    }
                }
                restored
            })
            .await
            .unwrap_or_default();

            if !healed.is_empty() {
                let state = app.state::<AppState>();
                for serial in healed {
                    state.proxy.log_external(
                        format!(
                            "检测到模拟器 {} 的本机隧道意外中断，已自动恢复 adb reverse (127.0.0.1:{})",
                            serial, port
                        ),
                        &app,
                    );
                }
            }
        }
    });
}

#[tauri::command]
fn start_proxy(
    port: u16,
    state: State<AppState>,
    app: AppHandle,
) -> Result<ProxyStatus, String> {
    let mut st = state
        .proxy
        .start(port, state.app_data_dir.clone(), state.db.clone(), app.clone())
        .map_err(|e| e.to_string())?;
    let gen_id = state.tunnel_keepalive_gen.fetch_add(1, Ordering::SeqCst) + 1;
    #[cfg(desktop)]
    spawn_adb_reverse_keepalive(app.clone(), gen_id);
    #[cfg(not(desktop))]
    let _ = gen_id;
    st.managed_devices = state.adb_tracker.managed_serials();
    tray::refresh_tray_tooltip(&app);
    Ok(st)
}

#[tauri::command]
async fn stop_proxy(app: AppHandle) -> Result<ProxyStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        state.tunnel_keepalive_gen.fetch_add(1, Ordering::SeqCst);
        state.proxy.stop();
        let warnings = cleanup_all_adb_proxies(&state);
        let mut st = state.proxy.status();
        st.restore_warnings = warnings;
        st.managed_devices = state.adb_tracker.managed_serials();
        tray::refresh_tray_tooltip(&app);
        Ok(st)
    })
    .await
    .map_err(|e| format!("后台任务执行失败: {}", e))?
}

#[tauri::command]
fn dismiss_proxy_restore_warnings(state: State<AppState>) -> Result<(), String> {
    state
        .db
        .delete_kv(KV_PROXY_RESTORE_WARNINGS)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn export_ca_cert(dest_path: String, state: State<AppState>) -> Result<String, String> {
    let cert_path = state
        .proxy
        .ensure_ca(&state.app_data_dir)
        .map_err(|e| e.to_string())?;
    std::fs::copy(&cert_path, &dest_path).map_err(|e| format!("导出证书失败: {}", e))?;
    Ok(dest_path)
}

fn resolve_custom_adb(state: &AppState, explicit: Option<String>) -> Option<String> {
    if let Some(p) = explicit {
        let trimmed = p.trim().to_string();
        if !trimmed.is_empty() {
            return Some(trimmed);
        }
    }
    state
        .db
        .load_settings()
        .ok()
        .map(|s| s.custom_adb_path.trim().to_string())
        .filter(|s| !s.is_empty())
}

#[tauri::command]
async fn adb_discover(custom_adb: Option<String>, app: AppHandle) -> Result<AdbDiscovery, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let eff_adb = resolve_custom_adb(&state, custom_adb);
        adb::discover_devices(eff_adb.as_deref())
    })
    .await
    .map_err(|e| format!("ADB 设备扫描任务异常: {}", e))
}

#[tauri::command]
async fn adb_set_proxy(
    serial: String,
    proxy_addr: String,
    custom_adb: Option<String>,
    app: AppHandle,
) -> Result<AdbSetProxyResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let custom_adb = resolve_custom_adb(&state, custom_adb);
        if !state.proxy.is_running() {
            return Err("本地代理尚未启动，已中止写入模拟器代理以防断网".to_string());
        }

        // 1. Auto-verify & auto-inject CA system cert BEFORE touching device http_proxy,
        //    so a rebooted Android 14/15 emulator or read-only LDPlayer never loses internet!
        let cert_path = state
            .proxy
            .ensure_ca(&state.app_data_dir)
            .map_err(|e| e.to_string())?;
        let mut cert_auto_installed = false;
        let mut cert_method: Option<String> = None;
        match adb::is_system_cert_installed(&serial, &cert_path, custom_adb.as_deref()) {
            Ok(true) => {}
            Ok(false) => {
                let outcome = adb::install_system_cert(&serial, &cert_path, custom_adb.as_deref())
                    .map_err(|e| {
                        format!("自动注入系统证书失败（已中止代理设置，不会导致断网）：{}", e)
                    })?;
                cert_auto_installed = true;
                cert_method = Some(outcome.method.clone());
                state.proxy.log_external(&outcome.message, &app);
            }
            Err(e) => {
                return Err(format!("检测模拟器证书状态失败（已中止代理设置）：{}", e));
            }
        }

        // 2. Establish transport channel & verify REAL end-to-end reachability BEFORE writing http_proxy!
        //    Prefer `adb reverse tcp:<port>` + `127.0.0.1:<port>` for local emulators, with active probe.
        let (lan_host, parsed_port) = match proxy_addr.rsplit_once(':') {
            Some((h, p)) => (
                h.trim().to_string(),
                p.trim()
                    .parse::<u16>()
                    .unwrap_or_else(|_| state.proxy.current_port()),
            ),
            None => (proxy_addr.trim().to_string(), state.proxy.current_port()),
        };
        let port = if parsed_port > 0 {
            parsed_port
        } else {
            state.proxy.current_port()
        };

        let mut effective_proxy_addr = String::new();
        let mut used_reverse = false;
        let mut probe_verified = false;
        let mut failure_reasons: Vec<String> = Vec::new();

        if adb::is_local_emulator_serial(&serial) && port > 0 {
            for attempt in 0..2 {
                match adb::setup_adb_reverse(&serial, port, custom_adb.as_deref()) {
                    Ok(()) => {
                        match adb::verify_device_proxy_reachable(
                            &serial,
                            "127.0.0.1",
                            port,
                            true,
                            custom_adb.as_deref(),
                        ) {
                            Ok(active_probe) => {
                                effective_proxy_addr = format!("127.0.0.1:{}", port);
                                used_reverse = true;
                                probe_verified = active_probe;
                                break;
                            }
                            Err(e) => {
                                if attempt == 1 {
                                    failure_reasons.push(format!("本机隧道探活失败：{}", e));
                                } else {
                                    std::thread::sleep(std::time::Duration::from_millis(250));
                                }
                            }
                        }
                    }
                    Err(e) => {
                        if attempt == 1 {
                            failure_reasons.push(format!("建立 adb reverse 隧道失败：{}", e));
                        }
                    }
                }
            }
        }

        if effective_proxy_addr.is_empty() && !lan_host.is_empty() && port > 0 {
            match adb::verify_device_proxy_reachable(
                &serial,
                &lan_host,
                port,
                false,
                custom_adb.as_deref(),
            ) {
                Ok(active_probe) => {
                    effective_proxy_addr = format!("{}:{}", lan_host, port);
                    used_reverse = false;
                    probe_verified = active_probe;
                }
                Err(e) => {
                    failure_reasons
                        .push(format!("局域网通道（{}:{}）不可达：{}", lan_host, port, e));
                }
            }
        }

        if effective_proxy_addr.is_empty() {
            return Err(format!(
                "连通性自检未通过，已中止写入模拟器代理（游戏保持直连不会断网）。原因：{}",
                failure_reasons.join("；")
            ));
        }

        let _res = state
            .adb_tracker
            .enable_proxy_with(
                &serial,
                &effective_proxy_addr,
                |s| adb::get_device_proxy(s, custom_adb.as_deref()),
                |s, p| adb::set_device_proxy(s, p, custom_adb.as_deref()),
            )
            .map_err(|e| e.to_string())?;
        persist_managed_adb_proxies(&state.db, &state.adb_tracker);
        state.proxy.clear_tls_failed(&app);
        // Clear stale previous-session restore warnings once user actively reconnects cleanly
        let _ = state.db.delete_kv(KV_PROXY_RESTORE_WARNINGS);

        let running_fgo_packages = adb::detect_running_fgo_packages(&serial, custom_adb.as_deref());

        let mut notes: Vec<String> = Vec::new();
        if cert_auto_installed {
            if cert_method.as_deref() == Some("sys_tmpfs")
                || cert_method.as_deref() == Some("apex_tmpfs")
            {
                notes.push("已通过内存挂载自动注入系统证书".to_string());
            } else {
                notes.push("已自动注入系统证书".to_string());
            }
        }
        if used_reverse {
            notes.push(if probe_verified {
                format!("本机隧道 {} 实测畅通", effective_proxy_addr)
            } else {
                format!("已启用本机隧道 {}", effective_proxy_addr)
            });
        } else {
            notes.push(if probe_verified {
                format!("代理 {} 实测畅通", effective_proxy_addr)
            } else {
                format!("代理地址 {}", effective_proxy_addr)
            });
        }

        let summary = notes.join("，");
        state
            .proxy
            .log_external(format!("模拟器 {} 已就绪：{}", serial, summary), &app);

        Ok(AdbSetProxyResult {
            summary,
            cert_auto_installed,
            cert_method,
            used_reverse,
            proxy_addr: effective_proxy_addr,
            probe_verified,
            running_fgo_packages,
        })
    })
    .await
    .map_err(|e| format!("配置模拟器代理任务异常: {}", e))?
}

#[tauri::command]
async fn adb_clear_proxy(
    serial: String,
    custom_adb: Option<String>,
    app: AppHandle,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let custom_adb = resolve_custom_adb(&state, custom_adb);
        let res = state
            .adb_tracker
            .restore_device_verified_with(
                &serial,
                |s| adb::get_device_proxy(s, custom_adb.as_deref()),
                |s, orig| adb::restore_device_proxy(s, orig, custom_adb.as_deref()),
            )
            .map_err(|e| e.to_string())?;
        let port = state.proxy.status().port;
        if port > 0 {
            adb::remove_adb_reverse(&serial, port, custom_adb.as_deref());
        }
        persist_managed_adb_proxies(&state.db, &state.adb_tracker);
        match res {
            Some(msg) => Ok(msg),
            None => Ok(format!("设备 {} 未由本工具接管代理，保持原状未作修改", serial)),
        }
    })
    .await
    .map_err(|e| format!("清理代理任务异常: {}", e))?
}

#[tauri::command]
async fn adb_force_clear_proxy(
    serial: String,
    custom_adb: Option<String>,
    app: AppHandle,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let custom_adb = resolve_custom_adb(&state, custom_adb);
        let msg =
            adb::clear_device_proxy(&serial, custom_adb.as_deref()).map_err(|e| e.to_string())?;
        let port = state.proxy.status().port;
        if port > 0 {
            adb::remove_adb_reverse(&serial, port, custom_adb.as_deref());
        }
        state.adb_tracker.remove_serial(&serial);
        persist_managed_adb_proxies(&state.db, &state.adb_tracker);
        if state.adb_tracker.managed_serials().is_empty() {
            let _ = state.db.delete_kv(KV_PROXY_RESTORE_WARNINGS);
        }
        Ok(msg)
    })
    .await
    .map_err(|e| format!("强制清除代理任务异常: {}", e))?
}

#[tauri::command]
async fn adb_install_system_cert(
    serial: String,
    custom_adb: Option<String>,
    app: AppHandle,
) -> Result<AdbCertInstallResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let custom_adb = resolve_custom_adb(&state, custom_adb);
        let cert_path = state
            .proxy
            .ensure_ca(&state.app_data_dir)
            .map_err(|e| e.to_string())?;
        let outcome = adb::install_system_cert(&serial, &cert_path, custom_adb.as_deref())
            .map_err(|e| e.to_string())?;

        // If proxy is already running for this local emulator (e.g. adbd restarted during cert install),
        // immediately restore `adb reverse` so the emulator never loses internet!
        let mut tunnel_restored = false;
        let port = state.proxy.current_port();
        if state.proxy.is_running() && port > 0 && adb::is_local_emulator_serial(&serial) {
            let cur_proxy = adb::get_device_proxy(&serial, custom_adb.as_deref())
                .ok()
                .flatten()
                .unwrap_or_default();
            let expected_local = format!("127.0.0.1:{}", port);
            if cur_proxy == expected_local || outcome.restarted_adbd {
                if adb::setup_adb_reverse(&serial, port, custom_adb.as_deref()).is_ok() {
                    tunnel_restored = true;
                }
            }
        }

        state.proxy.clear_tls_failed(&app);
        let running_fgo_packages = adb::detect_running_fgo_packages(&serial, custom_adb.as_deref());
        let mut msg = outcome.message.clone();
        if tunnel_restored {
            msg.push_str("，并已自动恢复本机代理隧道");
        }
        if !running_fgo_packages.is_empty() {
            msg.push_str("（检测到 FGO 正在运行，请重启 FGO 使新证书生效）");
        }
        state.proxy.log_external(&msg, &app);

        Ok(AdbCertInstallResult {
            message: msg,
            method: outcome.method,
            tunnel_restored,
            running_fgo_packages,
        })
    })
    .await
    .map_err(|e| format!("证书注入任务异常: {}", e))?
}

#[tauri::command]
async fn adb_check_device_health(
    serial: String,
    custom_adb: Option<String>,
    app: AppHandle,
) -> Result<AdbDeviceHealth, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let custom_adb = resolve_custom_adb(&state, custom_adb);
        let cert_path = state
            .proxy
            .ensure_ca(&state.app_data_dir)
            .map_err(|e| e.to_string())?;
        let port = state.proxy.current_port();
        Ok(adb::inspect_device_health(
            &serial,
            &cert_path,
            port,
            custom_adb.as_deref(),
        ))
    })
    .await
    .map_err(|e| format!("设备体检任务异常: {}", e))?
}

#[tauri::command]
async fn adb_restart_fgo(
    serial: String,
    package_name: String,
    custom_adb: Option<String>,
    app: AppHandle,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let custom_adb = resolve_custom_adb(&state, custom_adb);
        let msg = adb::restart_fgo_app(&serial, &package_name, custom_adb.as_deref())
            .map_err(|e| e.to_string())?;
        state.proxy.clear_tls_failed(&app);
        state.proxy.log_external(&msg, &app);
        Ok(msg)
    })
    .await
    .map_err(|e| format!("重启 FGO 任务异常: {}", e))?
}

#[tauri::command]
fn list_custom_teams(state: State<AppState>) -> Result<Vec<CustomTeam>, String> {
    state.db.list_custom_teams().map_err(|e| e.to_string())
}

#[tauri::command]
fn save_custom_team(team: CustomTeam, state: State<AppState>) -> Result<CustomTeam, String> {
    state
        .db
        .save_custom_team(&team)
        .map_err(|e| e.to_string())?;
    Ok(team)
}

#[tauri::command]
fn delete_custom_team(id: String, state: State<AppState>) -> Result<(), String> {
    state
        .db
        .delete_custom_team(&id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn get_favorite_ces(state: State<AppState>) -> Result<Vec<u32>, String> {
    state.db.load_favorite_ces().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_favorite_ces(ids: Vec<u32>, state: State<AppState>) -> Result<Vec<u32>, String> {
    state
        .db
        .save_favorite_ces(&ids)
        .map_err(|e| e.to_string())?;
    Ok(ids)
}

#[tauri::command]
fn get_cached_app_update(state: State<AppState>) -> Option<UpdateCheckResult> {
    state
        .db
        .load_kv(KV_LAST_UPDATE_CHECK_RESULT)
        .ok()
        .flatten()
        .and_then(|s| serde_json::from_str::<UpdateCheckResult>(&s).ok())
        .map(|mut r| {
            // Re-evaluate against current running binary version in case user just upgraded
            r.current_version = updater::CURRENT_VERSION.to_string();
            r.has_update = updater::is_newer_version(&r.current_version, &r.latest_version);
            r
        })
}

#[tauri::command]
async fn check_app_update(
    silent: bool,
    state: State<'_, AppState>,
) -> Result<Option<UpdateCheckResult>, String> {
    let now_ts = chrono::Utc::now().timestamp();
    if silent {
        let last_ts = state
            .db
            .load_kv(KV_LAST_UPDATE_CHECK_TS)
            .ok()
            .flatten()
            .and_then(|s| s.parse::<i64>().ok())
            .unwrap_or(0);
        if now_ts - last_ts < 24 * 3600 {
            if let Some(cached) = state
                .db
                .load_kv(KV_LAST_UPDATE_CHECK_RESULT)
                .ok()
                .flatten()
                .and_then(|s| serde_json::from_str::<UpdateCheckResult>(&s).ok())
            {
                if cached.current_version == updater::CURRENT_VERSION {
                    return Ok(Some(cached));
                }
            }
        }
    }

    match updater::check_github_update().await {
        Ok(res) => {
            let _ = state.db.save_kv(KV_LAST_UPDATE_CHECK_TS, &now_ts.to_string());
            if let Ok(json) = serde_json::to_string(&res) {
                let _ = state.db.save_kv(KV_LAST_UPDATE_CHECK_RESULT, &json);
            }
            Ok(Some(res))
        }
        Err(e) => {
            if silent {
                Ok(None)
            } else {
                Err(e.to_string())
            }
        }
    }
}

#[tauri::command]
fn start_app_update_download(
    asset_url: String,
    asset_name: String,
    expected_size: Option<u64>,
    state: State<AppState>,
    app: AppHandle,
) -> Result<UpdateDownloadProgress, String> {
    state
        .updater
        .start_download(asset_url, asset_name, expected_size, app)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn get_app_update_download_progress(state: State<AppState>) -> UpdateDownloadProgress {
    state.updater.progress()
}

#[tauri::command]
fn cancel_app_update_download(state: State<AppState>) -> UpdateDownloadProgress {
    state.updater.cancel();
    state.updater.progress()
}

#[tauri::command]
fn open_github_release_url(url: String) -> Result<(), String> {
    updater::open_github_url(&url).map_err(|e| e.to_string())
}

#[tauri::command]
fn reveal_downloaded_file(path: String) -> Result<(), String> {
    updater::reveal_in_explorer(&path).map_err(|e| e.to_string())
}

#[tauri::command]
fn enter_lightweight_mode(app: AppHandle, _state: State<AppState>) -> Result<(), String> {
    tray::enter_lightweight_mode_inner(&app)
}

#[tauri::command]
fn get_close_behavior(state: State<AppState>) -> String {
    tray::load_close_behavior(&state.db)
}

#[tauri::command]
fn set_close_behavior(behavior: String, state: State<AppState>) -> Result<String, String> {
    tray::save_close_behavior(&state.db, &behavior)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default();

    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            let _ = tray::show_or_recreate_main_window(app);
        }));
    }

    builder = builder
        .plugin(tauri_plugin_dialog::init())
        .register_asynchronous_uri_scheme_protocol("fgoimg", |ctx, request, responder| {
            let app_handle = ctx.app_handle().clone();
            let raw_path = request.uri().path().to_string();
            tauri::async_runtime::spawn(async move {
                let Some(rel_path) = img_cache::sanitize_rel_path(&raw_path) else {
                    let resp = tauri::http::Response::builder()
                        .status(400)
                        .body(Vec::new())
                        .unwrap();
                    responder.respond(resp);
                    return;
                };
                let cache = {
                    let st = app_handle.state::<AppState>();
                    Arc::clone(&st.img_cache)
                };
                match cache.get_or_fetch(&rel_path).await {
                    Ok((bytes, ctype)) => {
                        let resp = tauri::http::Response::builder()
                            .status(200)
                            .header("Content-Type", ctype)
                            .header("Cache-Control", "public, max-age=31536000")
                            .header("Access-Control-Allow-Origin", "*")
                            .body(bytes)
                            .unwrap();
                        responder.respond(resp);
                    }
                    Err(_) => {
                        let resp = tauri::http::Response::builder()
                            .status(404)
                            .header("Access-Control-Allow-Origin", "*")
                            .body(Vec::new())
                            .unwrap();
                        responder.respond(resp);
                    }
                }
            });
        })
        .setup(|app| {
            let app_data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| PathBuf::from(".fgo-bond-tool-data"));
            std::fs::create_dir_all(&app_data_dir)?;
            let db_path = app_data_dir.join("fgo_bond_tool.db");
            let db = Arc::new(Database::open(&db_path)?);
            let watcher = FolderWatcher::new();
            let proxy = ProxyManager::new(app_data_dir.clone());
            let initial_settings = db.load_settings().ok();
            let custom_img_dir = initial_settings
                .as_ref()
                .map(|s| s.image_cache_dir.trim())
                .filter(|s| !s.is_empty());
            let img_cache = Arc::new(ImageCacheManager::with_custom_dir(
                &app_data_dir,
                custom_img_dir,
            ));
            let updater = Arc::new(UpdateDownloader::new(&app_data_dir));

            // Auto-start folder watcher & pre-apply remembered window size while still hidden (prevents startup size flash!)
            #[allow(unused_mut)]
            let mut should_max = false;
            if let Some(settings) = initial_settings {
                #[cfg(desktop)]
                if settings.watch_enabled && !settings.watch_dir.trim().is_empty() {
                    let _ = watcher.start(
                        PathBuf::from(&settings.watch_dir),
                        db.clone(),
                        app.handle().clone(),
                    );
                }
                #[cfg(desktop)]
                {
                    should_max = settings.window_maximized;
                    if let Some(main_win) = app.get_webview_window("main") {
                        if let (Some(w), Some(h)) = (settings.window_width, settings.window_height) {
                            if w >= 860.0 && h >= 560.0 && w <= 3840.0 && h <= 2160.0 {
                                let _ = main_win.set_size(tauri::LogicalSize::new(w, h));
                                let _ = main_win.center();
                            }
                        }
                    }
                }
            }

            let persisted_proxies = load_managed_adb_proxies(&db);
            let has_orphan_proxies = !persisted_proxies.is_empty();
            app.manage(AppState {
                db,
                watcher,
                proxy,
                img_cache,
                updater,
                app_data_dir,
                master_cache: Mutex::new(None),
                adb_tracker: AdbProxyTracker::from_entries(persisted_proxies),
                should_maximize_on_show: AtomicBool::new(should_max),
                window_shown: AtomicBool::new(false),
                is_exiting: AtomicBool::new(false),
                in_lightweight_mode: AtomicBool::new(false),
                exit_cleanup_done: AtomicBool::new(false),
                tunnel_keepalive_gen: AtomicU64::new(0),
            });

            // Since proxy is never running at startup, any persisted managed ADB proxies are guaranteed
            // orphans from an unclean shutdown or emulator-closed-first scenario. Auto-connect local
            // emulator ports first (in case an older adb daemon didn't auto-discover restarted MuMu),
            // then restore both exact serials and renamed-serial matches (e.g. emulator-5554 -> 127.0.0.1:16384).
            #[cfg(desktop)]
            if has_orphan_proxies {
                let cleanup_handle = app.handle().clone();
                std::thread::spawn(move || {
                    let state = cleanup_handle.state::<AppState>();
                    if state.proxy.status().running {
                        return;
                    }
                    let custom_adb = resolve_custom_adb(&state, None);
                    adb::ensure_local_emulators_connected(custom_adb.as_deref());
                    let mut warnings = cleanup_all_adb_proxies(&state);

                    // Cross-restart serial alias fallback: if an orphan entry couldn't be reached under its
                    // previous serial (e.g. emulator-5554), check newly discovered online devices whose
                    // current_proxy matches the exact applied_proxy we recorded.
                    let remaining = state.adb_tracker.entries();
                    if !remaining.is_empty() && !state.proxy.status().running {
                        let discovered = adb::discover_devices(custom_adb.as_deref()).devices;
                        let mut resolved_any = false;
                        for dev in discovered {
                            if dev.current_proxy.is_empty() {
                                continue;
                            }
                            if let Some(matched) = remaining
                                .iter()
                                .find(|e| e.applied_proxy == dev.current_proxy)
                            {
                                if adb::restore_device_proxy(
                                    &dev.serial,
                                    matched.original_proxy.as_deref(),
                                    custom_adb.as_deref(),
                                )
                                .is_ok()
                                {
                                    state.adb_tracker.remove_serial(&matched.serial);
                                    resolved_any = true;
                                }
                            }
                        }
                        if resolved_any {
                            persist_managed_adb_proxies(&state.db, &state.adb_tracker);
                            if state.adb_tracker.entries().is_empty() {
                                let _ = state.db.delete_kv(KV_PROXY_RESTORE_WARNINGS);
                                warnings.clear();
                            }
                        }
                    }

                    let mut st = state.proxy.status();
                    st.restore_warnings = warnings;
                    st.managed_devices = state.adb_tracker.managed_serials();
                    let _ = cleanup_handle.emit("proxy-status-changed", &st);
                });
            }

            #[cfg(not(desktop))]
            let _ = has_orphan_proxies;

            let startup_theme = app.state::<AppState>().db.load_settings().map(|s| s.theme).unwrap_or_else(|_| "dark".to_string());
            tray::apply_native_app_theme(app.handle(), &startup_theme);
            tray::setup_tray(app)?;

            // Safety fallback: ensure window always becomes visible within 1.5s even if frontend fails to notify (R01)
            #[cfg(desktop)]
            {
                let app_handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
                    if let Some(main_win) = app_handle.get_webview_window("main") {
                        reveal_main_window(&main_win);
                    }
                });
            }
            Ok(())
        });

    #[cfg(desktop)]
    {
        builder = builder.on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.label() != "main" {
                    return;
                }
                let state = window.state::<AppState>();
                if let Some(webview_win) = window.app_handle().get_webview_window("main") {
                    tray::save_main_window_geometry(&webview_win, &state.db);
                }
                if state.is_exiting.load(Ordering::SeqCst) {
                    return;
                }
                let behavior = tray::load_close_behavior(&state.db);
                match behavior.as_str() {
                    tray::CLOSE_BEHAVIOR_TRAY => {
                        api.prevent_close();
                        let _ = window.hide();
                    }
                    tray::CLOSE_BEHAVIOR_LIGHTWEIGHT => {
                        state.in_lightweight_mode.store(true, Ordering::SeqCst);
                        state.window_shown.store(false, Ordering::SeqCst);
                        tray::refresh_tray_tooltip(window.app_handle());
                        tray::release_background_memory(&state);
                        tray::schedule_post_destroy_memory_trim(window.app_handle().clone());
                    }
                    _ => {
                        state.is_exiting.store(true, Ordering::SeqCst);
                        shutdown_on_exit(&state);
                    }
                }
            }
        });
    }

    builder
        .invoke_handler(tauri::generate_handler![
            get_account,
            list_accounts,
            switch_account,
            rename_account,
            delete_account,
            import_packet_file,
            import_packet_text,
            get_raw_packet_meta,
            export_latest_raw_packet,
            get_latest_raw_packet_text,
            save_image_file,
            get_import_history,
            list_account_snapshots,
            restore_account_snapshot,
            get_master_data,
            get_class_boards,
            get_gacha_banners,
            get_gacha_analysis,
            export_gacha_draws_json,
            import_gacha_draws_json,
            import_offline_image_pack,
            get_servant_detail,
            get_image_cache_stats,
            get_offline_download_progress,
            start_offline_download,
            cancel_offline_download,
            clear_image_cache,
            change_image_cache_dir,
            reset_image_cache_dir,
            open_image_cache_dir,
            get_settings,
            patch_settings,
            update_settings,
            get_watcher_status,
            retry_watch_dir,
            save_quest_selection,
            show_main_window,
            scan_watch_dir_now,
            get_proxy_status,
            start_proxy,
            stop_proxy,
            dismiss_proxy_restore_warnings,
            export_ca_cert,
            adb_discover,
            adb_set_proxy,
            adb_clear_proxy,
            adb_force_clear_proxy,
            adb_install_system_cert,
            adb_check_device_health,
            adb_restart_fgo,
            list_custom_teams,
            save_custom_team,
            delete_custom_team,
            get_favorite_ces,
            set_favorite_ces,
            get_cached_app_update,
            check_app_update,
            start_app_update_download,
            get_app_update_download_progress,
            cancel_app_update_download,
            open_github_release_url,
            reveal_downloaded_file,
            enter_lightweight_mode,
            get_close_behavior,
            set_close_behavior,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app_handle, event| match event {
            #[cfg(desktop)]
            tauri::RunEvent::ExitRequested { api, .. } => {
                let state = app_handle.state::<AppState>();
                if !state.is_exiting.load(Ordering::SeqCst) {
                    api.prevent_exit();
                }
            }
            tauri::RunEvent::Exit => {
                let state = app_handle.state::<AppState>();
                shutdown_on_exit(&state);
            }
            _ => {}
        });
}
