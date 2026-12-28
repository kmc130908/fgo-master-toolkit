use crate::models::{
    AccountSnapshotSummary, AppSettings, CustomTeam, ImportHistoryItem, ParsedAccount,
    RawPacketMeta, ServantDetail,
};
use crate::parser;
use anyhow::Result;
use rusqlite::{params, Connection};
use std::path::PathBuf;
use std::sync::Mutex;

pub struct Database {
    conn: Mutex<Connection>,
}

impl Database {
    pub fn open(path: &PathBuf) -> Result<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let conn = Connection::open(path)?;
        conn.execute_batch(
            "
            CREATE TABLE IF NOT EXISTS kv_store (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS custom_teams (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                payload TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS import_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                source_type TEXT NOT NULL,
                source_label TEXT NOT NULL,
                servant_count INTEGER NOT NULL,
                imported_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS account_snapshots (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                payload TEXT NOT NULL,
                imported_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS servant_details (
                svt_id INTEGER PRIMARY KEY,
                payload TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS servant_details_versioned (
                revision TEXT NOT NULL,
                svt_id INTEGER NOT NULL,
                payload TEXT NOT NULL,
                PRIMARY KEY (revision, svt_id)
            );
            ",
        )?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    /// Atomically save latest account snapshot, backup snapshot (retaining latest 3), and import history in one transaction.
    pub fn save_account(&self, account: &ParsedAccount) -> Result<()> {
        let json = serde_json::to_string(account)?;
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        tx.execute(
            "INSERT OR REPLACE INTO kv_store (key, value) VALUES ('latest_account', ?1)",
            params![json],
        )?;
        tx.execute(
            "INSERT INTO account_snapshots (payload, imported_at) VALUES (?1, ?2)",
            params![json, account.imported_at],
        )?;
        tx.execute(
            "DELETE FROM account_snapshots WHERE id NOT IN (SELECT id FROM account_snapshots ORDER BY id DESC LIMIT 3)",
            [],
        )?;
        tx.execute(
            "INSERT INTO import_history (source_type, source_label, servant_count, imported_at) VALUES (?1, ?2, ?3, ?4)",
            params![
                account.source_type,
                account.source_label,
                account.owned_servants.len() as i64,
                account.imported_at
            ],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn load_account(&self) -> Result<Option<ParsedAccount>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare("SELECT value FROM kv_store WHERE key = 'latest_account'")?;
        let mut rows = stmt.query([])?;
        if let Some(row) = rows.next()? {
            let val: String = row.get(0)?;
            let parsed: ParsedAccount = serde_json::from_str(&val)?;
            Ok(Some(parsed))
        } else {
            Ok(None)
        }
    }

    fn load_settings_locked(conn: &Connection) -> Result<AppSettings> {
        let mut stmt = conn.prepare("SELECT value FROM kv_store WHERE key = 'app_settings'")?;
        let mut rows = stmt.query([])?;
        if let Some(row) = rows.next()? {
            let val: String = row.get(0)?;
            Ok(serde_json::from_str(&val).unwrap_or_default())
        } else {
            let mut s = AppSettings::default();
            if let Ok(home) = std::env::var("USERPROFILE") {
                let candidates = [
                    format!("{}\\OneDrive\\文档\\MuMu共享文件夹\\Download\\Reqable", home),
                    format!("{}\\Documents\\MuMu共享文件夹\\Download\\Reqable", home),
                ];
                for c in candidates {
                    if std::path::Path::new(&c).exists() {
                        s.watch_dir = c;
                        break;
                    }
                }
            }
            Ok(s)
        }
    }

    pub fn load_settings(&self) -> Result<AppSettings> {
        let conn = self.conn.lock().unwrap();
        Self::load_settings_locked(&conn)
    }

    pub fn save_settings(&self, settings: &AppSettings) -> Result<()> {
        let json = serde_json::to_string(settings)?;
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT OR REPLACE INTO kv_store (key, value) VALUES ('app_settings', ?1)",
            params![json],
        )?;
        Ok(())
    }

    /// Atomically load, mutate specific fields, and persist AppSettings in a single SQLite transaction.
    /// Prevents stale UI copies from overwriting concurrently saved quest/theme/window settings (R10).
    pub fn update_settings_atomic<F>(&self, mutator: F) -> Result<AppSettings>
    where
        F: FnOnce(&mut AppSettings),
    {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        let mut settings = Self::load_settings_locked(&tx)?;
        mutator(&mut settings);
        let json = serde_json::to_string(&settings)?;
        tx.execute(
            "INSERT OR REPLACE INTO kv_store (key, value) VALUES ('app_settings', ?1)",
            params![json],
        )?;
        tx.commit()?;
        Ok(settings)
    }

    pub fn list_custom_teams(&self) -> Result<Vec<CustomTeam>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt =
            conn.prepare("SELECT payload FROM custom_teams ORDER BY updated_at DESC")?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        let mut teams = Vec::new();
        for r in rows {
            if let Ok(t) = serde_json::from_str::<CustomTeam>(&r?) {
                teams.push(t);
            }
        }
        Ok(teams)
    }

    pub fn save_custom_team(&self, team: &CustomTeam) -> Result<()> {
        let json = serde_json::to_string(team)?;
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT OR REPLACE INTO custom_teams (id, name, payload, updated_at) VALUES (?1, ?2, ?3, ?4)",
            params![team.id, team.name, json, team.updated_at],
        )?;
        Ok(())
    }

    pub fn delete_custom_team(&self, id: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM custom_teams WHERE id = ?1", params![id])?;
        Ok(())
    }

    pub fn load_favorite_ces(&self) -> Result<Vec<u32>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare("SELECT value FROM kv_store WHERE key = 'favorite_ce_ids'")?;
        let mut rows = stmt.query([])?;
        if let Some(row) = rows.next()? {
            let val: String = row.get(0)?;
            Ok(serde_json::from_str(&val).unwrap_or_default())
        } else {
            Ok(vec![])
        }
    }

    pub fn save_favorite_ces(&self, ids: &[u32]) -> Result<()> {
        let json = serde_json::to_string(ids)?;
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT OR REPLACE INTO kv_store (key, value) VALUES ('favorite_ce_ids', ?1)",
            params![json],
        )?;
        Ok(())
    }

    pub fn list_import_history(&self) -> Result<Vec<ImportHistoryItem>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, source_type, source_label, servant_count, imported_at FROM import_history ORDER BY id DESC LIMIT 20",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(ImportHistoryItem {
                id: row.get(0)?,
                source_type: row.get(1)?,
                source_label: row.get(2)?,
                servant_count: row.get::<_, i64>(3)? as u32,
                imported_at: row.get(4)?,
            })
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn list_account_snapshots(&self) -> Result<Vec<AccountSnapshotSummary>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, payload, imported_at FROM account_snapshots ORDER BY id DESC LIMIT 3",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })?;
        let mut out = Vec::new();
        for r in rows {
            let (id, payload, imported_at) = r?;
            if let Ok(acc) = serde_json::from_str::<ParsedAccount>(&payload) {
                out.push(AccountSnapshotSummary {
                    id,
                    master_name: acc.user_info.name,
                    master_lv: acc.user_info.lv,
                    servant_count: acc.owned_servants.len() as u32,
                    source_type: acc.source_type,
                    source_label: acc.source_label,
                    imported_at,
                });
            }
        }
        Ok(out)
    }

    pub fn restore_account_snapshot(&self, snapshot_id: i64) -> Result<ParsedAccount> {
        let mut conn = self.conn.lock().unwrap();
        let payload: String = conn.query_row(
            "SELECT payload FROM account_snapshots WHERE id = ?1",
            params![snapshot_id],
            |r| r.get(0),
        )?;
        let acc: ParsedAccount = serde_json::from_str(&payload)?;
        let now = chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string();
        let tx = conn.transaction()?;
        tx.execute(
            "INSERT OR REPLACE INTO kv_store (key, value) VALUES ('latest_account', ?1)",
            params![payload],
        )?;
        tx.execute(
            "INSERT INTO import_history (source_type, source_label, servant_count, imported_at) VALUES ('restore', ?1, ?2, ?3)",
            params![
                format!("恢复快照 #{} ({})", snapshot_id, acc.imported_at),
                acc.owned_servants.len() as i64,
                now
            ],
        )?;
        tx.commit()?;
        Ok(acc)
    }

    pub fn save_kv(&self, key: &str, value: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT OR REPLACE INTO kv_store (key, value) VALUES (?1, ?2)",
            params![key, value],
        )?;
        Ok(())
    }

    pub fn load_kv(&self, key: &str) -> Result<Option<String>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare("SELECT value FROM kv_store WHERE key = ?1")?;
        let mut rows = stmt.query(params![key])?;
        if let Some(row) = rows.next()? {
            Ok(Some(row.get(0)?))
        } else {
            Ok(None)
        }
    }

    pub fn delete_kv(&self, key: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM kv_store WHERE key = ?1", params![key])?;
        Ok(())
    }

    /// Persist sanitized raw `ac.php` JSON along with lightweight summary metadata in one transaction.
    pub fn save_raw_packet(&self, raw_json: &str, meta: &RawPacketMeta) -> Result<()> {
        let meta_json = serde_json::to_string(meta)?;
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        tx.execute(
            "INSERT OR REPLACE INTO kv_store (key, value) VALUES ('latest_raw_packet', ?1)",
            params![raw_json],
        )?;
        tx.execute(
            "INSERT OR REPLACE INTO kv_store (key, value) VALUES ('latest_raw_packet_meta', ?1)",
            params![meta_json],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn load_raw_packet(&self) -> Result<Option<String>> {
        self.load_kv("latest_raw_packet")
    }

    pub fn load_raw_packet_meta(&self) -> Result<Option<RawPacketMeta>> {
        if let Some(s) = self.load_kv("latest_raw_packet_meta")? {
            if let Ok(meta) = serde_json::from_str::<RawPacketMeta>(&s) {
                return Ok(Some(meta));
            }
        }
        Ok(None)
    }

    /// Sanitize and persist a full `ac.php` response alongside a freshly imported account.
    pub fn save_sanitized_raw_packet_for_account(
        &self,
        raw_text: &str,
        parsed: &ParsedAccount,
    ) -> Result<()> {
        let sanitized = parser::sanitize_raw_ac_packet(raw_text)?;
        let json = serde_json::to_string(&sanitized)?;
        let meta = RawPacketMeta {
            updated_at: parsed.imported_at.clone(),
            source_type: parsed.source_type.clone(),
            source_label: parsed.source_label.clone(),
            master_name: parsed.user_info.name.clone(),
            master_lv: parsed.user_info.lv,
            servant_count: parsed.owned_servants.len() as u32,
            incremental_updates: 0,
            size_bytes: json.len(),
        };
        self.save_raw_packet(&json, &meta)
    }

    /// Merge an incremental `ac.php` delta into the cached raw packet so exported JSON stays up-to-date.
    pub fn merge_and_save_incremental_raw_packet(
        &self,
        inc_text: &str,
        merged_account: &ParsedAccount,
    ) -> Result<bool> {
        let Some(prev_raw_str) = self.load_raw_packet()? else {
            return Ok(false);
        };
        let prev_val: serde_json::Value = serde_json::from_str(&prev_raw_str)?;
        let Some(next_val) = parser::merge_raw_ac_incremental(&prev_val, inc_text)? else {
            return Ok(false);
        };
        let next_json = serde_json::to_string(&next_val)?;
        let prev_inc = self
            .load_raw_packet_meta()?
            .map(|m| m.incremental_updates)
            .unwrap_or(0);
        let meta = RawPacketMeta {
            updated_at: merged_account.imported_at.clone(),
            source_type: merged_account.source_type.clone(),
            source_label: merged_account.source_label.clone(),
            master_name: merged_account.user_info.name.clone(),
            master_lv: merged_account.user_info.lv,
            servant_count: merged_account.owned_servants.len() as u32,
            incremental_updates: prev_inc.saturating_add(1),
            size_bytes: next_json.len(),
        };
        self.save_raw_packet(&next_json, &meta)?;
        Ok(true)
    }

    /// Stage servant details under a specific revision WITHOUT changing active revision or deleting old details (R06).
    pub fn stage_servant_details(&self, revision: &str, details: &[ServantDetail]) -> Result<()> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        tx.execute(
            "DELETE FROM servant_details_versioned WHERE revision = ?1",
            params![revision],
        )?;
        {
            let mut stmt = tx.prepare(
                "INSERT OR REPLACE INTO servant_details_versioned (revision, svt_id, payload) VALUES (?1, ?2, ?3)",
            )?;
            for d in details {
                let json = serde_json::to_string(d)?;
                stmt.execute(params![revision, d.id as i64, json])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    /// Atomically switch active revision AFTER both SQLite details and summary JSON succeeded, pruning old revisions.
    pub fn activate_master_revision(&self, revision: &str) -> Result<()> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        tx.execute(
            "INSERT OR REPLACE INTO kv_store (key, value) VALUES ('servant_details_revision', ?1)",
            params![revision],
        )?;
        tx.execute(
            "DELETE FROM servant_details_versioned WHERE revision != ?1",
            params![revision],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// Clean up staged rows for a revision whose JSON write failed, keeping the previous active revision intact.
    pub fn discard_staged_revision(&self, revision: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "DELETE FROM servant_details_versioned WHERE revision = ?1",
            params![revision],
        )?;
        Ok(())
    }

    pub fn get_servant_details_revision(&self) -> Result<Option<String>> {
        self.load_kv("servant_details_revision")
    }

    pub fn get_servant_detail(
        &self,
        svt_id: u32,
        expected_revision: Option<&str>,
    ) -> Result<Option<ServantDetail>> {
        let conn = self.conn.lock().unwrap();
        let target_rev = match expected_revision.map(|s| s.trim()).filter(|s| !s.is_empty()) {
            Some(r) => Some(r.to_string()),
            None => {
                let mut stmt = conn.prepare(
                    "SELECT value FROM kv_store WHERE key = 'servant_details_revision'",
                )?;
                let mut rows = stmt.query([])?;
                if let Some(row) = rows.next()? {
                    Some(row.get::<_, String>(0)?)
                } else {
                    None
                }
            }
        };

        if let Some(rev) = target_rev {
            let mut stmt = conn.prepare(
                "SELECT payload FROM servant_details_versioned WHERE revision = ?1 AND svt_id = ?2",
            )?;
            let mut rows = stmt.query(params![rev, svt_id as i64])?;
            if let Some(row) = rows.next()? {
                let val: String = row.get(0)?;
                let parsed: ServantDetail = serde_json::from_str(&val)?;
                return Ok(Some(parsed));
            }
            // If an explicit revision was requested and not found in versioned table, do NOT leak another revision!
            if expected_revision
                .map(|s| !s.trim().is_empty())
                .unwrap_or(false)
            {
                return Ok(None);
            }
        }

        // Legacy fallback for pre-v0.7.3 databases before first refresh
        let mut stmt = conn.prepare("SELECT payload FROM servant_details WHERE svt_id = ?1")?;
        let mut rows = stmt.query(params![svt_id as i64])?;
        if let Some(row) = rows.next()? {
            let val: String = row.get(0)?;
            let parsed: ServantDetail = serde_json::from_str(&val)?;
            Ok(Some(parsed))
        } else {
            Ok(None)
        }
    }

    pub fn has_servant_details_for_revision(&self, revision: &str) -> Result<bool> {
        let conn = self.conn.lock().unwrap();
        let cnt: i64 = conn.query_row(
            "SELECT COUNT(*) FROM servant_details_versioned WHERE revision = ?1",
            params![revision],
            |r| r.get(0),
        )?;
        Ok(cnt > 0)
    }

    pub fn list_all_servant_details(&self) -> Result<Vec<ServantDetail>> {
        let active_rev = self.get_servant_details_revision()?;
        let conn = self.conn.lock().unwrap();
        if let Some(rev) = active_rev {
            let mut stmt = conn.prepare(
                "SELECT payload FROM servant_details_versioned WHERE revision = ?1",
            )?;
            let rows = stmt.query_map(params![rev], |row| row.get::<_, String>(0))?;
            let mut out = Vec::new();
            for r in rows {
                if let Ok(d) = serde_json::from_str::<ServantDetail>(&r?) {
                    out.push(d);
                }
            }
            if !out.is_empty() {
                return Ok(out);
            }
        }
        let mut stmt = conn.prepare("SELECT payload FROM servant_details")?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        let mut out = Vec::new();
        for r in rows {
            if let Ok(d) = serde_json::from_str::<ServantDetail>(&r?) {
                out.push(d);
            }
        }
        Ok(out)
    }

    pub fn shrink_memory(&self) {
        if let Ok(conn) = self.conn.lock() {
            let _ = conn.execute_batch("PRAGMA shrink_memory;");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::parser::parse_ac_response;

    #[test]
    fn test_transactional_save_and_snapshot_retention() {
        let tmp_dir = std::env::temp_dir().join(format!("fgo_db_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        let db_path = tmp_dir.join("test.db");
        let db = Database::open(&db_path).expect("open db");

        let sample = r#"{
            "cache": {
                "replaced": {
                    "userGame": [{ "name": "测试御主", "lv": 120 }],
                    "userSvt": [{ "id": "1", "svtId": 100100, "lv": 90 }],
                    "userSvtCollection": [{ "svtId": 100100, "friendship": 10000, "friendshipRank": 5 }],
                    "userItem": [{ "itemId": 6501, "num": 12 }]
                }
            }
        }"#;
        let acc = parse_ac_response(sample, "manual", "s1.json").unwrap();
        for _ in 0..5 {
            db.save_account(&acc).expect("save");
        }
        let loaded = db.load_account().unwrap().unwrap();
        assert_eq!(loaded.user_info.lv, 120);
        assert_eq!(db.list_import_history().unwrap().len(), 5);

        // Verify snapshot table retains at most 3 backups
        let snap_cnt: i64 = db
            .conn
            .lock()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM account_snapshots", [], |r| r.get(0))
            .unwrap();
        assert_eq!(snap_cnt, 3);

        // Simulate failure on import_history insert via trigger -> verify kv_store rolls back
        db.conn
            .lock()
            .unwrap()
            .execute_batch(
                "CREATE TRIGGER fail_hist BEFORE INSERT ON import_history BEGIN SELECT RAISE(ABORT, 'boom'); END;",
            )
            .unwrap();
        let mut acc2 = acc.clone();
        acc2.user_info.lv = 999;
        assert!(db.save_account(&acc2).is_err());
        let after_fail = db.load_account().unwrap().unwrap();
        assert_eq!(after_fail.user_info.lv, 120, "Snapshot must roll back on history failure");

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_atomic_settings_merge_prevents_stale_overwrites() {
        let tmp_dir = std::env::temp_dir().join(format!("fgo_db_r10_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        let db = Database::open(&tmp_dir.join("s.db")).unwrap();

        // Initial quest A (1000)
        db.update_settings_atomic(|s| {
            s.last_quest_bond = Some(1000);
            s.last_quest_label = "关卡A".into();
        })
        .unwrap();

        // Concurrently user saves quest B (0)
        db.update_settings_atomic(|s| {
            s.last_quest_bond = Some(0);
            s.last_quest_label = "关卡B".into();
            s.last_quest_id = Some(4000801);
            s.last_quest_category = "free".into();
        })
        .unwrap();

        // Another panel updates ONLY proxy_port and theme and window size -> quest B (0) MUST survive!
        db.update_settings_atomic(|s| {
            s.proxy_port = 9999;
        })
        .unwrap();
        db.update_settings_atomic(|s| {
            s.theme = "light".into();
        })
        .unwrap();
        db.update_settings_atomic(|s| {
            s.window_maximized = true;
        })
        .unwrap();

        let final_s = db.load_settings().unwrap();
        assert_eq!(final_s.last_quest_bond, Some(0));
        assert_eq!(final_s.last_quest_label, "关卡B");
        assert_eq!(final_s.last_quest_id, Some(4000801));
        assert_eq!(final_s.proxy_port, 9999);
        assert_eq!(final_s.theme, "light");
        assert!(final_s.window_maximized);

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }
}
