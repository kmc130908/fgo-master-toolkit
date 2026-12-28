use crate::db::Database;
use crate::models::{ParsedAccount, WatcherStatus};
use crate::parser::parse_ac_response;
use md5::{Digest, Md5};
use notify::{Config, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};
use tauri::{AppHandle, Emitter};

struct ActiveWatcher {
    _watcher: RecommendedWatcher,
    dir: PathBuf,
    cancelled: Arc<AtomicBool>,
}

pub struct FolderWatcher {
    inner: Mutex<Option<ActiveWatcher>>,
    last_error: Mutex<Option<String>>,
    /// Serializes stop/switch against worker DB commit + UI emit so once `stop()` returns,
    /// no previously spawned task can write to DB or emit notifications.
    commit_lock: Arc<Mutex<()>>,
}

struct WatcherSharedState {
    in_flight: HashSet<PathBuf>,
    last_success_hashes: HashMap<PathBuf, [u8; 16]>,
    latest_imported_mtime: Option<SystemTime>,
}

fn md5_bytes(data: &[u8]) -> [u8; 16] {
    let mut h = Md5::new();
    h.update(data);
    h.finalize().into()
}

/// Attempt to read and parse a watched file once it finishes flushing, retrying briefly on partial/locked writes.
fn process_watched_file<F>(
    path: PathBuf,
    db: Arc<Database>,
    state: Arc<Mutex<WatcherSharedState>>,
    cancelled: Arc<AtomicBool>,
    commit_lock: Arc<Mutex<()>>,
    on_imported: Arc<F>,
) where
    F: Fn(&ParsedAccount) + Send + Sync + 'static,
{
    let mut prev_len: Option<u64> = None;
    let mut stable_reads = 0u32;

    for attempt in 0..8 {
        if cancelled.load(Ordering::SeqCst) {
            break;
        }
        std::thread::sleep(Duration::from_millis(if attempt == 0 { 160 } else { 220 }));
        if cancelled.load(Ordering::SeqCst) {
            break;
        }

        let Ok(meta) = std::fs::metadata(&path) else {
            break;
        };
        if !meta.is_file() {
            break;
        }
        let cur_len = meta.len();
        if cur_len == 0 {
            prev_len = Some(0);
            stable_reads = 0;
            continue;
        }
        if prev_len == Some(cur_len) {
            stable_reads += 1;
        } else {
            prev_len = Some(cur_len);
            stable_reads = 0;
            // File is still growing; wait for next tick before parsing
            if attempt < 6 {
                continue;
            }
        }

        let Ok(content) = std::fs::read_to_string(&path) else {
            continue;
        };
        let hash = md5_bytes(content.as_bytes());

        // Skip if identical content already imported successfully for this path
        {
            let guard = state.lock().unwrap();
            if guard.last_success_hashes.get(&path) == Some(&hash) {
                break;
            }
        }

        let label = path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("watched_file")
            .to_string();

        match parse_ac_response(&content, "watch", &label) {
            Ok(parsed) => {
                let mtime = meta.modified().ok();
                // Hold commit_lock across cancellation check, DB write, and UI notification so stop()/switch()
                // strictly fences all stale background tasks.
                let _commit_guard = commit_lock.lock().unwrap();
                if cancelled.load(Ordering::SeqCst) {
                    break;
                }
                let mut guard = state.lock().unwrap();
                // Do not let an older slow retry overwrite a newer valid import
                if let (Some(cur_mt), Some(latest_mt)) = (mtime, guard.latest_imported_mtime) {
                    if cur_mt < latest_mt {
                        break;
                    }
                }
                if db.save_account(&parsed).is_ok() {
                    let _ = db.save_sanitized_raw_packet_for_account(&content, &parsed);
                    guard.last_success_hashes.insert(path.clone(), hash);
                    if let Some(mt) = mtime {
                        guard.latest_imported_mtime = Some(mt);
                    }
                    drop(guard);
                    on_imported(&parsed);
                }
                break;
            }
            Err(_) => {
                // If file size has stabilized twice and still invalid, likely an unrelated JSON file -> stop retrying
                if stable_reads >= 2 {
                    break;
                }
            }
        }
    }

    let mut guard = state.lock().unwrap();
    guard.in_flight.remove(&path);
}

impl FolderWatcher {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(None),
            last_error: Mutex::new(None),
            commit_lock: Arc::new(Mutex::new(())),
        }
    }

    pub fn is_watching_dir(&self, dir: &Path) -> bool {
        let guard = self.inner.lock().unwrap();
        guard.as_ref().map(|a| a.dir == dir).unwrap_or(false)
    }

    pub fn status(&self) -> WatcherStatus {
        let guard = self.inner.lock().unwrap();
        let err = self.last_error.lock().unwrap().clone();
        match guard.as_ref() {
            Some(active) => WatcherStatus {
                running: true,
                active_dir: Some(active.dir.to_string_lossy().to_string()),
                last_error: err,
            },
            None => WatcherStatus {
                running: false,
                active_dir: None,
                last_error: err,
            },
        }
    }

    pub fn stop(&self) {
        let mut guard = self.inner.lock().unwrap();
        let _commit_guard = self.commit_lock.lock().unwrap();
        if let Some(old) = guard.take() {
            old.cancelled.store(true, Ordering::SeqCst);
        }
        *self.last_error.lock().unwrap() = None;
    }

    pub fn start(&self, dir: PathBuf, db: Arc<Database>, app: AppHandle) -> anyhow::Result<()> {
        let on_imported = Arc::new(move |parsed: &ParsedAccount| {
            let _ = app.emit("account-updated", parsed);
        });
        self.start_with_callback(dir, db, on_imported)
    }

    pub fn start_with_callback<F>(
        &self,
        dir: PathBuf,
        db: Arc<Database>,
        on_imported: Arc<F>,
    ) -> anyhow::Result<()>
    where
        F: Fn(&ParsedAccount) + Send + Sync + 'static,
    {
        // Validate & initialize new watcher BEFORE touching the currently active watcher!
        if !dir.exists() || !dir.is_dir() {
            let msg = format!("监控目录不存在: {}", dir.display());
            *self.last_error.lock().unwrap() = Some(msg.clone());
            return Err(anyhow::anyhow!(msg));
        }

        let cancelled = Arc::new(AtomicBool::new(false));
        let shared = Arc::new(Mutex::new(WatcherSharedState {
            in_flight: HashSet::new(),
            last_success_hashes: HashMap::new(),
            latest_imported_mtime: None,
        }));

        let cancelled_cb = cancelled.clone();
        let commit_lock_cb = self.commit_lock.clone();
        let mut watcher = RecommendedWatcher::new(
            move |res: notify::Result<notify::Event>| {
                if cancelled_cb.load(Ordering::SeqCst) {
                    return;
                }
                let Ok(event) = res else { return };
                match event.kind {
                    EventKind::Create(_) | EventKind::Modify(_) => {}
                    _ => return,
                }
                for path in event.paths {
                    let fname = path
                        .file_name()
                        .and_then(|s| s.to_str())
                        .unwrap_or("")
                        .to_lowercase();
                    if !fname.contains("ac.php") && !fname.ends_with(".json") {
                        continue;
                    }
                    {
                        let mut guard = shared.lock().unwrap();
                        if !guard.in_flight.insert(path.clone()) {
                            continue;
                        }
                    }
                    let db_c = db.clone();
                    let st_c = shared.clone();
                    let cancel_c = cancelled_cb.clone();
                    let lock_c = commit_lock_cb.clone();
                    let cb_c = on_imported.clone();
                    std::thread::spawn(move || {
                        process_watched_file(path, db_c, st_c, cancel_c, lock_c, cb_c);
                    });
                }
            },
            Config::default(),
        )?;

        if let Err(e) = watcher.watch(&dir, RecursiveMode::NonRecursive) {
            let msg = format!("无法监听目录 {}: {}", dir.display(), e);
            *self.last_error.lock().unwrap() = Some(msg.clone());
            return Err(anyhow::anyhow!(msg));
        }

        // Swap atomically under inner + commit_lock so the old watcher is cleanly cancelled only after new one is ready.
        let mut guard = self.inner.lock().unwrap();
        let _commit_guard = self.commit_lock.lock().unwrap();
        if let Some(old) = guard.take() {
            old.cancelled.store(true, Ordering::SeqCst);
        }
        *guard = Some(ActiveWatcher {
            _watcher: watcher,
            dir,
            cancelled,
        });
        *self.last_error.lock().unwrap() = None;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;

    fn valid_sample(lv: u32) -> String {
        format!(
            r#"{{"cache":{{"replaced":{{"userGame":[{{"name":"测","lv":{}}}],"userSvt":[{{"id":"1","svtId":100100,"lv":90}}],"userSvtCollection":[{{"svtId":100100,"friendship":100,"friendshipRank":1}}],"userItem":[]}}}}}}"#,
            lv
        )
    }

    #[test]
    fn test_watcher_unrelated_and_chunked_writes() {
        let tmp_dir = std::env::temp_dir().join(format!("fgo_watch_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).unwrap();
        let db = Arc::new(Database::open(&tmp_dir.join("w.db")).unwrap());
        let watcher = FolderWatcher::new();
        watcher
            .start_with_callback(
                tmp_dir.clone(),
                db.clone(),
                Arc::new(|_: &ParsedAccount| {}),
            )
            .unwrap();

        // Scenario 1: Unrelated JSON, then valid file 150ms later
        std::fs::write(tmp_dir.join("noise.json"), r#"{"hello":1}"#).unwrap();
        std::thread::sleep(Duration::from_millis(150));
        std::fs::write(tmp_dir.join("req1_ac.php"), valid_sample(101)).unwrap();
        std::thread::sleep(Duration::from_millis(900));
        assert_eq!(db.list_import_history().unwrap().len(), 1);
        assert_eq!(db.load_account().unwrap().unwrap().user_info.lv, 101);

        // Scenario 2: Partial write, then complete write 400ms later
        let chunked = tmp_dir.join("req2_ac.php");
        let full = valid_sample(102);
        std::fs::write(&chunked, &full[..20]).unwrap();
        std::thread::sleep(Duration::from_millis(400));
        std::fs::write(&chunked, &full).unwrap();
        std::thread::sleep(Duration::from_millis(1000));
        assert_eq!(db.list_import_history().unwrap().len(), 2);
        assert_eq!(db.load_account().unwrap().unwrap().user_info.lv, 102);

        watcher.stop();
        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_watcher_stop_fences_stale_tasks_and_invalid_switch_preserves_old() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "fgo_watch_r01_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).unwrap();
        let db = Arc::new(Database::open(&tmp_dir.join("r01.db")).unwrap());
        let watcher = FolderWatcher::new();

        let callback_count = Arc::new(AtomicUsize::new(0));
        let cb_c = callback_count.clone();
        watcher
            .start_with_callback(
                tmp_dir.clone(),
                db.clone(),
                Arc::new(move |_: &ParsedAccount| {
                    cb_c.fetch_add(1, Ordering::SeqCst);
                }),
            )
            .unwrap();

        // 1. Chunked 650ms write -> 111
        let f111 = tmp_dir.join("sample_111_ac.php");
        let s111 = valid_sample(111);
        std::fs::write(&f111, &s111[..18]).unwrap();
        std::thread::sleep(Duration::from_millis(650));
        std::fs::write(&f111, &s111).unwrap();
        std::thread::sleep(Duration::from_millis(1000));
        assert_eq!(db.load_account().unwrap().unwrap().user_info.lv, 111);
        assert_eq!(db.list_import_history().unwrap().len(), 1);

        // 2. Write complete 112, stop() after 105ms, then manually save 113
        std::fs::write(tmp_dir.join("sample_112_ac.php"), valid_sample(112)).unwrap();
        std::thread::sleep(Duration::from_millis(105));
        watcher.stop();
        let count_at_stop = callback_count.load(Ordering::SeqCst);

        let manual113 = parse_ac_response(&valid_sample(113), "manual", "manual_113").unwrap();
        db.save_account(&manual113).unwrap();
        assert_eq!(db.load_account().unwrap().unwrap().user_info.lv, 113);

        // Wait 1.1s: stale task for 112 must NOT overwrite 113 or fire callback!
        std::thread::sleep(Duration::from_millis(1100));
        assert_eq!(
            db.load_account().unwrap().unwrap().user_info.lv,
            113,
            "Stale watcher task overwrote newer manual import!"
        );
        assert_eq!(
            callback_count.load(Ordering::SeqCst),
            count_at_stop,
            "Callback fired after stop()!"
        );

        // 3. Restart on valid dir, try switching to nonexistent dir -> fails, original watcher must stay alive and import 114
        watcher
            .start_with_callback(
                tmp_dir.clone(),
                db.clone(),
                Arc::new(|_: &ParsedAccount| {}),
            )
            .unwrap();
        let bad_dir = tmp_dir.join("does_not_exist_dir");
        assert!(watcher
            .start_with_callback(bad_dir, db.clone(), Arc::new(|_: &ParsedAccount| {}))
            .is_err());

        std::fs::write(tmp_dir.join("sample_114_ac.php"), valid_sample(114)).unwrap();
        std::thread::sleep(Duration::from_millis(1100));
        assert_eq!(
            db.load_account().unwrap().unwrap().user_info.lv,
            114,
            "Failed directory switch killed original active watcher!"
        );

        watcher.stop();
        let _ = std::fs::remove_dir_all(&tmp_dir);
    }
}
