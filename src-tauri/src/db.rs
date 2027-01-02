use crate::models::{
    AccountSnapshotSummary, AccountSummary, AppSettings, CustomTeam, GachaDrawRecord,
    ImportHistoryItem, ParsedAccount, RawPacketMeta, ServantDetail,
};
use crate::parser;
use anyhow::{anyhow, Result};
use rusqlite::{params, Connection, OptionalExtension};
use std::path::PathBuf;
use std::sync::Mutex;

pub fn derive_account_key(account: &ParsedAccount) -> String {
    let fc_digits: String = account
        .user_info
        .friend_code
        .chars()
        .filter(|c| c.is_ascii_digit())
        .collect();
    if !fc_digits.is_empty() && fc_digits != "0" {
        return format!("fc:{}", fc_digits);
    }
    let uid = account.user_info.user_id.trim();
    if !uid.is_empty() && uid != "0" {
        return format!("uid:{}", uid);
    }
    let name = account.user_info.name.trim();
    if !name.is_empty() {
        return format!("name:{}", name);
    }
    "default".to_string()
}

fn ensure_column_exists(
    conn: &Connection,
    table: &str,
    column: &str,
    column_def: &str,
) -> Result<()> {
    let pragma_sql = format!("PRAGMA table_info({})", table);
    let mut stmt = conn.prepare(&pragma_sql)?;
    let exists = stmt
        .query_map([], |row| row.get::<_, String>(1))?
        .filter_map(|r| r.ok())
        .any(|name| name == column);
    if !exists {
        let alter_sql = format!("ALTER TABLE {} ADD COLUMN {} {}", table, column, column_def);
        conn.execute(&alter_sql, [])?;
    }
    Ok(())
}

pub struct Database {
    conn: Mutex<Connection>,
}

impl Database {
    pub fn open(path: &PathBuf) -> Result<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let mut conn = Connection::open(path)?;
        conn.execute_batch(
            "
            CREATE TABLE IF NOT EXISTS kv_store (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS accounts (
                account_key TEXT PRIMARY KEY,
                alias TEXT NOT NULL DEFAULT '',
                master_name TEXT NOT NULL,
                master_lv INTEGER NOT NULL,
                friend_code TEXT NOT NULL DEFAULT '',
                servant_count INTEGER NOT NULL,
                payload TEXT NOT NULL,
                raw_packet TEXT,
                raw_packet_meta TEXT,
                imported_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS custom_teams (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                payload TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                account_key TEXT NOT NULL DEFAULT ''
            );
            CREATE TABLE IF NOT EXISTS import_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                source_type TEXT NOT NULL,
                source_label TEXT NOT NULL,
                servant_count INTEGER NOT NULL,
                imported_at TEXT NOT NULL,
                account_key TEXT NOT NULL DEFAULT ''
            );
            CREATE TABLE IF NOT EXISTS account_snapshots (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                payload TEXT NOT NULL,
                imported_at TEXT NOT NULL,
                account_key TEXT NOT NULL DEFAULT '',
                raw_packet TEXT,
                raw_packet_meta TEXT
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
            CREATE TABLE IF NOT EXISTS gacha_draws (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                account_key TEXT NOT NULL,
                draw_key TEXT NOT NULL,
                batch_id TEXT NOT NULL,
                gacha_id INTEGER NOT NULL,
                gacha_sub_id INTEGER NOT NULL DEFAULT 0,
                drawn_at INTEGER NOT NULL,
                seq_in_batch INTEGER NOT NULL,
                batch_size INTEGER NOT NULL,
                object_id INTEGER NOT NULL,
                is_servant INTEGER NOT NULL,
                is_new INTEGER NOT NULL DEFAULT 0,
                UNIQUE(account_key, draw_key)
            );
            CREATE INDEX IF NOT EXISTS idx_gacha_draws_acc
                ON gacha_draws(account_key, drawn_at DESC, seq_in_batch DESC);
            ",
        )?;

        ensure_column_exists(&conn, "account_snapshots", "account_key", "TEXT NOT NULL DEFAULT ''")?;
        ensure_column_exists(&conn, "account_snapshots", "raw_packet", "TEXT")?;
        ensure_column_exists(&conn, "account_snapshots", "raw_packet_meta", "TEXT")?;
        ensure_column_exists(&conn, "custom_teams", "account_key", "TEXT NOT NULL DEFAULT ''")?;
        ensure_column_exists(&conn, "import_history", "account_key", "TEXT NOT NULL DEFAULT ''")?;

        Self::migrate_legacy_single_account(&mut conn)?;

        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    fn migrate_legacy_single_account(conn: &mut Connection) -> Result<()> {
        let accounts_cnt: i64 =
            conn.query_row("SELECT COUNT(*) FROM accounts", [], |r| r.get(0))?;
        if accounts_cnt == 0 {
            let latest_acc: Option<String> = conn
                .query_row(
                    "SELECT value FROM kv_store WHERE key = 'latest_account'",
                    [],
                    |r| r.get(0),
                )
                .optional()?;
            if let Some(payload) = latest_acc {
                if let Ok(mut acc) = serde_json::from_str::<ParsedAccount>(&payload) {
                    let key = derive_account_key(&acc);
                    acc.account_key = key.clone();
                    let updated_payload = serde_json::to_string(&acc)?;
                    let raw_packet: Option<String> = conn
                        .query_row(
                            "SELECT value FROM kv_store WHERE key = 'latest_raw_packet'",
                            [],
                            |r| r.get(0),
                        )
                        .optional()?;
                    let raw_packet_meta: Option<String> = conn
                        .query_row(
                            "SELECT value FROM kv_store WHERE key = 'latest_raw_packet_meta'",
                            [],
                            |r| r.get(0),
                        )
                        .optional()?;
                    let now = chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string();

                    let tx = conn.transaction()?;
                    tx.execute(
                        "INSERT OR REPLACE INTO accounts
                         (account_key, alias, master_name, master_lv, friend_code, servant_count, payload, raw_packet, raw_packet_meta, imported_at, updated_at)
                         VALUES (?1, '', ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                        params![
                            key,
                            acc.user_info.name,
                            acc.user_info.lv as i64,
                            acc.user_info.friend_code,
                            acc.owned_servants.len() as i64,
                            updated_payload,
                            raw_packet,
                            raw_packet_meta,
                            acc.imported_at,
                            now,
                        ],
                    )?;
                    tx.execute(
                        "INSERT OR REPLACE INTO kv_store (key, value) VALUES ('active_account_key', ?1)",
                        params![key],
                    )?;
                    tx.execute(
                        "INSERT OR REPLACE INTO kv_store (key, value) VALUES ('latest_account', ?1)",
                        params![updated_payload],
                    )?;
                    tx.execute(
                        "UPDATE custom_teams SET account_key = ?1 WHERE account_key = ''",
                        params![key],
                    )?;
                    tx.execute(
                        "UPDATE import_history SET account_key = ?1 WHERE account_key = ''",
                        params![key],
                    )?;

                    // Backfill account_key on legacy snapshots (keep raw_packet = NULL so R02 never binds stale raw data)
                    let legacy_snaps: Vec<(i64, String)> = {
                        let mut stmt = tx.prepare(
                            "SELECT id, payload FROM account_snapshots WHERE account_key = ''",
                        )?;
                        let collected: Vec<(i64, String)> = stmt
                            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
                            .filter_map(|r| r.ok())
                            .collect();
                        collected
                    };
                    for (snap_id, snap_payload) in legacy_snaps {
                        let snap_key = serde_json::from_str::<ParsedAccount>(&snap_payload)
                            .map(|a| derive_account_key(&a))
                            .unwrap_or_else(|_| key.clone());
                        tx.execute(
                            "UPDATE account_snapshots SET account_key = ?1 WHERE id = ?2",
                            params![snap_key, snap_id],
                        )?;
                    }
                    tx.commit()?;
                }
            }
        } else {
            let active_key: Option<String> = conn
                .query_row(
                    "SELECT value FROM kv_store WHERE key = 'active_account_key'",
                    [],
                    |r| r.get(0),
                )
                .optional()?;
            let valid = active_key
                .as_deref()
                .map(|k| {
                    conn.query_row(
                        "SELECT COUNT(*) FROM accounts WHERE account_key = ?1",
                        params![k],
                        |r| r.get::<_, i64>(0),
                    )
                    .unwrap_or(0)
                        > 0
                })
                .unwrap_or(false);
            if !valid {
                if let Some(first_key) = conn
                    .query_row(
                        "SELECT account_key FROM accounts ORDER BY updated_at DESC LIMIT 1",
                        [],
                        |r| r.get::<_, String>(0),
                    )
                    .optional()?
                {
                    conn.execute(
                        "INSERT OR REPLACE INTO kv_store (key, value) VALUES ('active_account_key', ?1)",
                        params![first_key],
                    )?;
                }
            }
        }
        Ok(())
    }

    fn get_active_account_key_locked(conn: &Connection) -> Result<Option<String>> {
        let active: Option<String> = conn
            .query_row(
                "SELECT value FROM kv_store WHERE key = 'active_account_key'",
                [],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(k) = active.filter(|s| !s.is_empty()) {
            return Ok(Some(k));
        }
        conn.query_row(
            "SELECT account_key FROM accounts ORDER BY updated_at DESC LIMIT 1",
            [],
            |r| r.get(0),
        )
        .optional()
        .map_err(Into::into)
    }

    fn sync_kv_raw_packet(
        tx: &rusqlite::Transaction<'_>,
        raw_packet: Option<&str>,
        raw_packet_meta: Option<&str>,
    ) -> Result<()> {
        if let (Some(rp), Some(rm)) = (raw_packet, raw_packet_meta) {
            tx.execute(
                "INSERT OR REPLACE INTO kv_store (key, value) VALUES ('latest_raw_packet', ?1)",
                params![rp],
            )?;
            tx.execute(
                "INSERT OR REPLACE INTO kv_store (key, value) VALUES ('latest_raw_packet_meta', ?1)",
                params![rm],
            )?;
        } else {
            tx.execute(
                "DELETE FROM kv_store WHERE key IN ('latest_raw_packet', 'latest_raw_packet_meta')",
                [],
            )?;
        }
        Ok(())
    }

    fn normalize_fc(raw: &str) -> String {
        let d: String = raw.chars().filter(|c| c.is_ascii_digit()).collect();
        if d.is_empty() || d == "0" {
            String::new()
        } else {
            d
        }
    }

    fn normalize_uid(raw: &str) -> String {
        let t = raw.trim();
        if t.is_empty() || t == "0" {
            String::new()
        } else {
            t.to_string()
        }
    }

    /// Resolve a stable `account_key` inside an active SQLite transaction (R02):
    /// - Reuses an already-matched account's existing primary key even when `friend_code` is
    ///   populated for the first time on a previously `uid:...`-keyed account.
    /// - Rejects cross-account identity conflicts (e.g. incoming `friend_code` belongs to account A
    ///   while `user_id` belongs to account B).
    fn resolve_stable_account_key_locked(
        conn: &Connection,
        account: &mut ParsedAccount,
        prefer_existing_key: Option<&str>,
    ) -> Result<String> {
        let target_fc = Self::normalize_fc(&account.user_info.friend_code);
        let target_uid = Self::normalize_uid(&account.user_info.user_id);
        let pref = prefer_existing_key
            .map(|s| s.trim())
            .filter(|s| !s.is_empty());

        let mut stmt = conn.prepare("SELECT account_key, friend_code, payload FROM accounts")?;
        let rows: Vec<(String, String, String)> = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
            .filter_map(|r| r.ok())
            .collect();

        let mut matched_by_fc: Option<(String, String, String)> = None;
        let mut matched_by_uid: Option<(String, String, String)> = None;
        let mut preferred_row: Option<(String, String, String)> = None;

        for (acc_key, row_fc_raw, payload) in rows {
            let row_fc = Self::normalize_fc(&row_fc_raw);
            let row_uid = serde_json::from_str::<ParsedAccount>(&payload)
                .map(|a| Self::normalize_uid(&a.user_info.user_id))
                .unwrap_or_default();

            if pref == Some(acc_key.as_str()) {
                preferred_row = Some((acc_key.clone(), row_fc_raw.clone(), row_uid.clone()));
            }
            if !target_fc.is_empty() && !row_fc.is_empty() && row_fc == target_fc {
                matched_by_fc = Some((acc_key.clone(), row_fc_raw.clone(), row_uid.clone()));
            }
            if !target_uid.is_empty() && !row_uid.is_empty() && row_uid == target_uid {
                matched_by_uid = Some((acc_key, row_fc_raw, row_uid));
            }
        }

        if let (Some((fc_k, _, _)), Some((uid_k, _, _))) = (&matched_by_fc, &matched_by_uid) {
            if fc_k != uid_k {
                return Err(anyhow!(
                    "账号身份冲突：好友码 {}（{}）与 userId {}（{}）分属不同本地账号，已中止合并",
                    target_fc,
                    fc_k,
                    target_uid,
                    uid_k
                ));
            }
        }

        // Preserve known identity only after a verified match. The packet itself stays untouched.
        let mut retain_identity = |key: String, fc: String, uid: String| {
            if target_fc.is_empty() && !Self::normalize_fc(&fc).is_empty() {
                account.user_info.friend_code = fc;
            }
            if target_uid.is_empty() && !uid.is_empty() {
                account.user_info.user_id = uid;
            }
            Ok(key)
        };

        if let Some((pk, raw_fc, p_uid)) = preferred_row {
            let p_fc = Self::normalize_fc(&raw_fc);
            if !target_fc.is_empty() && !p_fc.is_empty() && p_fc != target_fc {
                return Err(anyhow!(
                    "账号身份冲突：目标账号 {} 好友码为 {}，与更新包 {} 不一致",
                    pk,
                    p_fc,
                    target_fc
                ));
            }
            if !target_uid.is_empty() && !p_uid.is_empty() && p_uid != target_uid {
                return Err(anyhow!(
                    "账号身份冲突：目标账号 {} userId 为 {}，与更新包 {} 不一致",
                    pk,
                    p_uid,
                    target_uid
                ));
            }
            if let Some((fc_k, _, _)) = &matched_by_fc {
                if fc_k != &pk {
                    return Err(anyhow!(
                        "账号身份冲突：好友码 {} 已归属于另一账号 {}",
                        target_fc,
                        fc_k
                    ));
                }
            }
            if let Some((uid_k, _, _)) = &matched_by_uid {
                if uid_k != &pk {
                    return Err(anyhow!(
                        "账号身份冲突：userId {} 已归属于另一账号 {}",
                        target_uid,
                        uid_k
                    ));
                }
            }
            return retain_identity(pk, raw_fc, p_uid);
        }

        if let Some((fc_k, raw_fc, row_uid)) = matched_by_fc {
            if !target_uid.is_empty() && !row_uid.is_empty() && row_uid != target_uid {
                return Err(anyhow!(
                    "账号身份冲突：好友码 {} 对应账号 {} 的 userId 为 {}，与新包 {} 冲突",
                    target_fc,
                    fc_k,
                    row_uid,
                    target_uid
                ));
            }
            return retain_identity(fc_k, raw_fc, row_uid);
        }

        if let Some((uid_k, raw_fc, row_uid)) = matched_by_uid {
            let row_fc = Self::normalize_fc(&raw_fc);
            if !target_fc.is_empty() && !row_fc.is_empty() && row_fc != target_fc {
                return Err(anyhow!(
                    "账号身份冲突：userId {} 对应账号 {} 的好友码为 {}，与新包 {} 冲突",
                    target_uid,
                    uid_k,
                    row_fc,
                    target_fc
                ));
            }
            return retain_identity(uid_k, raw_fc, row_uid);
        }

        Ok(pref
            .map(str::to_owned)
            .unwrap_or_else(|| derive_account_key(account)))
    }

    /// Atomically save parsed account, optional sanitized raw packet, per-account snapshot (latest 3),
    /// active account pointer, and import history in a SINGLE SQLite transaction (R02 + Multi-Account).
    pub fn save_account_with_raw(
        &self,
        account: &ParsedAccount,
        raw_text: Option<&str>,
    ) -> Result<ParsedAccount> {
        let raw_pair: Option<(String, String)> = match raw_text {
            Some(raw) => {
                let sanitized = parser::sanitize_raw_ac_packet(raw)?;
                let raw_json = serde_json::to_string(&sanitized)?;
                let meta = RawPacketMeta {
                    updated_at: account.imported_at.clone(),
                    source_type: account.source_type.clone(),
                    source_label: account.source_label.clone(),
                    master_name: account.user_info.name.clone(),
                    master_lv: account.user_info.lv,
                    servant_count: account.owned_servants.len() as u32,
                    incremental_updates: 0,
                    size_bytes: raw_json.len(),
                };
                let meta_json = serde_json::to_string(&meta)?;
                Some((raw_json, meta_json))
            }
            None => None,
        };

        let now = chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string();
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;

        let mut saved = account.clone();
        let account_key = Self::resolve_stable_account_key_locked(&tx, &mut saved, None)?;
        saved.account_key = account_key.clone();
        let json = serde_json::to_string(&saved)?;

        let existing_accounts_cnt: i64 =
            tx.query_row("SELECT COUNT(*) FROM accounts", [], |r| r.get(0))?;
        let existing_alias: String = tx
            .query_row(
                "SELECT alias FROM accounts WHERE account_key = ?1",
                params![account_key],
                |r| r.get(0),
            )
            .optional()?
            .unwrap_or_default();

        let rp_ref = raw_pair.as_ref().map(|(r, _)| r.as_str());
        let rm_ref = raw_pair.as_ref().map(|(_, m)| m.as_str());

        tx.execute(
            "INSERT OR REPLACE INTO accounts
             (account_key, alias, master_name, master_lv, friend_code, servant_count, payload, raw_packet, raw_packet_meta, imported_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![
                account_key,
                existing_alias,
                saved.user_info.name,
                saved.user_info.lv as i64,
                saved.user_info.friend_code,
                saved.owned_servants.len() as i64,
                json,
                rp_ref,
                rm_ref,
                saved.imported_at,
                now,
            ],
        )?;
        if existing_accounts_cnt == 0 {
            tx.execute(
                "UPDATE custom_teams SET account_key = ?1 WHERE account_key = ''",
                params![account_key],
            )?;
        }
        tx.execute(
            "INSERT OR REPLACE INTO kv_store (key, value) VALUES ('active_account_key', ?1)",
            params![account_key],
        )?;
        tx.execute(
            "INSERT OR REPLACE INTO kv_store (key, value) VALUES ('latest_account', ?1)",
            params![json],
        )?;
        Self::sync_kv_raw_packet(&tx, rp_ref, rm_ref)?;
        tx.execute(
            "INSERT INTO account_snapshots (account_key, payload, raw_packet, raw_packet_meta, imported_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![account_key, json, rp_ref, rm_ref, saved.imported_at],
        )?;
        tx.execute(
            "DELETE FROM account_snapshots WHERE account_key = ?1 AND id NOT IN (SELECT id FROM account_snapshots WHERE account_key = ?1 ORDER BY id DESC LIMIT 3)",
            params![account_key],
        )?;
        tx.execute(
            "INSERT INTO import_history (account_key, source_type, source_label, servant_count, imported_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                account_key,
                saved.source_type,
                saved.source_label,
                saved.owned_servants.len() as i64,
                saved.imported_at
            ],
        )?;
        Self::bump_account_data_version_locked(&tx, &account_key)?;
        tx.commit()?;
        Ok(saved)
    }

    /// Return the total number of stored local accounts (used for strict multi-account routing guards, R01).
    pub fn account_count(&self) -> Result<usize> {
        let conn = self.conn.lock().unwrap();
        let cnt: i64 = conn.query_row("SELECT COUNT(*) FROM accounts", [], |r| r.get(0))?;
        Ok(cnt.max(0) as usize)
    }

    fn bump_account_data_version_locked(conn: &Connection, account_key: &str) -> Result<u64> {
        if account_key.is_empty() {
            return Ok(0);
        }
        let key = format!("data_version:{}", account_key);
        let prev: u64 = conn
            .query_row(
                "SELECT value FROM kv_store WHERE key = ?1",
                params![key],
                |r| r.get::<_, String>(0),
            )
            .optional()?
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(0);
        let next = prev.saturating_add(1);
        conn.execute(
            "INSERT OR REPLACE INTO kv_store (key, value) VALUES (?1, ?2)",
            params![key, next.to_string()],
        )?;
        Ok(next)
    }

    fn load_account_data_version_locked(conn: &Connection, account_key: &str) -> Result<u64> {
        if account_key.is_empty() {
            return Ok(0);
        }
        let key = format!("data_version:{}", account_key);
        let ver: u64 = conn
            .query_row(
                "SELECT value FROM kv_store WHERE key = ?1",
                params![key],
                |r| r.get::<_, String>(0),
            )
            .optional()?
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(0);
        Ok(ver)
    }

    /// Look up a stored account matching `friend_code` (digits) or `user_id` across ALL accounts,
    /// returning `(account, is_currently_active)` for concurrent multi-account silent incremental sync.
    /// Rejects contradictory `(friend_code, user_id)` pairs that point to different stored accounts (R02).
    pub fn find_account_by_identity(
        &self,
        friend_code: Option<&str>,
        user_id: Option<&str>,
    ) -> Result<Option<(ParsedAccount, bool)>> {
        let target_fc = Self::normalize_fc(friend_code.unwrap_or(""));
        let target_uid = Self::normalize_uid(user_id.unwrap_or(""));
        if target_fc.is_empty() && target_uid.is_empty() {
            return Ok(None);
        }

        let conn = self.conn.lock().unwrap();
        let active_key = Self::get_active_account_key_locked(&conn)?;
        let mut stmt = conn.prepare("SELECT account_key, friend_code, payload FROM accounts")?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
            ))
        })?;

        let mut fc_hit: Option<(ParsedAccount, bool)> = None;
        let mut uid_hit: Option<(ParsedAccount, bool)> = None;

        for row in rows {
            let Ok((acc_key, row_fc_raw, payload)) = row else {
                continue;
            };
            let Ok(mut acc) = serde_json::from_str::<ParsedAccount>(&payload) else {
                continue;
            };
            acc.account_key = acc_key.clone();
            let row_fc = Self::normalize_fc(&row_fc_raw);
            let row_uid = Self::normalize_uid(&acc.user_info.user_id);
            let is_active = active_key.as_deref() == Some(acc_key.as_str());

            if !target_fc.is_empty() && !row_fc.is_empty() && row_fc == target_fc {
                if !target_uid.is_empty() && !row_uid.is_empty() && row_uid != target_uid {
                    return Err(anyhow!(
                        "账号身份冲突：好友码 {} 匹配账号 {} 但 userId 不一致",
                        target_fc,
                        acc_key
                    ));
                }
                fc_hit = Some((acc.clone(), is_active));
            }
            if !target_uid.is_empty() && !row_uid.is_empty() && row_uid == target_uid {
                if !target_fc.is_empty() && !row_fc.is_empty() && row_fc != target_fc {
                    return Err(anyhow!(
                        "账号身份冲突：userId {} 匹配账号 {} 但好友码不一致",
                        target_uid,
                        acc_key
                    ));
                }
                uid_hit = Some((acc, is_active));
            }
        }

        match (fc_hit, uid_hit) {
            (Some((a, act_a)), Some((b, _))) => {
                if a.account_key != b.account_key {
                    return Err(anyhow!(
                        "账号身份冲突：好友码与 userId 分别匹配不同账号（{} vs {}）",
                        a.account_key,
                        b.account_key
                    ));
                }
                Ok(Some((a, act_a)))
            }
            (Some(hit), None) | (None, Some(hit)) => Ok(Some(hit)),
            (None, None) => Ok(None),
        }
    }

    /// Atomically merge an incremental delta onto ANY stored account (active OR background)
    /// without switching `active_account_key` when updating a background account.
    /// Keeps the matched account's stable `account_key` even when `friend_code` is populated later (R02).
    /// Returns `(saved_account, is_active)`.
    pub fn save_incremental_account_silent_with_raw(
        &self,
        merged: &ParsedAccount,
        inc_text: &str,
    ) -> Result<(ParsedAccount, bool)> {
        let now = chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string();

        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;

        let mut saved = merged.clone();
        let account_key =
            Self::resolve_stable_account_key_locked(&tx, &mut saved, Some(&merged.account_key))?;
        saved.account_key = account_key.clone();

        let active_key = Self::get_active_account_key_locked(&tx)?;
        let is_active = active_key
            .as_deref()
            .map(|k| k == account_key.as_str())
            .unwrap_or(true);

        let existing_row: Option<(String, Option<String>, Option<String>)> = tx
            .query_row(
                "SELECT alias, raw_packet, raw_packet_meta FROM accounts WHERE account_key = ?1",
                params![account_key],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;

        let (existing_alias, prev_raw, prev_meta) =
            existing_row.unwrap_or_else(|| (String::new(), None, None));

        let (next_raw, next_meta) = if let Some(prev_raw_str) = prev_raw {
            let prev_val: serde_json::Value = serde_json::from_str(&prev_raw_str)?;
            if let Some(next_val) = parser::merge_raw_ac_incremental(&prev_val, inc_text)? {
                let next_json = serde_json::to_string(&next_val)?;
                let prev_inc = prev_meta
                    .as_deref()
                    .and_then(|s| serde_json::from_str::<RawPacketMeta>(s).ok())
                    .map(|m| m.incremental_updates)
                    .unwrap_or(0);
                let meta = RawPacketMeta {
                    updated_at: saved.imported_at.clone(),
                    source_type: saved.source_type.clone(),
                    source_label: saved.source_label.clone(),
                    master_name: saved.user_info.name.clone(),
                    master_lv: saved.user_info.lv,
                    servant_count: saved.owned_servants.len() as u32,
                    incremental_updates: prev_inc.saturating_add(1),
                    size_bytes: next_json.len(),
                };
                (Some(next_json), Some(serde_json::to_string(&meta)?))
            } else {
                (Some(prev_raw_str), prev_meta)
            }
        } else {
            (None, None)
        };
        if saved.schema_version < crate::models::CURRENT_ACCOUNT_SCHEMA_VERSION {
            if let Some(raw) = next_raw.as_deref() {
                parser::hydrate_account_from_raw_packet(&mut saved, raw);
            }
        }
        let json = serde_json::to_string(&saved)?;

        tx.execute(
            "INSERT OR REPLACE INTO accounts
             (account_key, alias, master_name, master_lv, friend_code, servant_count, payload, raw_packet, raw_packet_meta, imported_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![
                account_key,
                existing_alias,
                saved.user_info.name,
                saved.user_info.lv as i64,
                saved.user_info.friend_code,
                saved.owned_servants.len() as i64,
                json,
                next_raw.as_deref(),
                next_meta.as_deref(),
                saved.imported_at,
                now,
            ],
        )?;

        if is_active {
            tx.execute(
                "INSERT OR REPLACE INTO kv_store (key, value) VALUES ('active_account_key', ?1)",
                params![account_key],
            )?;
            tx.execute(
                "INSERT OR REPLACE INTO kv_store (key, value) VALUES ('latest_account', ?1)",
                params![json],
            )?;
            Self::sync_kv_raw_packet(&tx, next_raw.as_deref(), next_meta.as_deref())?;
        }

        tx.execute(
            "INSERT INTO account_snapshots (account_key, payload, raw_packet, raw_packet_meta, imported_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                account_key,
                json,
                next_raw.as_deref(),
                next_meta.as_deref(),
                saved.imported_at
            ],
        )?;
        tx.execute(
            "DELETE FROM account_snapshots WHERE account_key = ?1 AND id NOT IN (SELECT id FROM account_snapshots WHERE account_key = ?1 ORDER BY id DESC LIMIT 3)",
            params![account_key],
        )?;
        tx.execute(
            "INSERT INTO import_history (account_key, source_type, source_label, servant_count, imported_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                account_key,
                saved.source_type,
                saved.source_label,
                saved.owned_servants.len() as i64,
                saved.imported_at
            ],
        )?;

        Self::bump_account_data_version_locked(&tx, &account_key)?;
        tx.commit()?;
        Ok((saved, is_active))
    }

    /// Atomically merge an incremental delta onto the active account and its bound raw packet in ONE transaction (R02).
    #[allow(dead_code)]
    pub fn save_incremental_account_with_raw(
        &self,
        merged: &ParsedAccount,
        inc_text: &str,
    ) -> Result<ParsedAccount> {
        let now = chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string();

        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;

        let mut saved = merged.clone();
        let account_key =
            Self::resolve_stable_account_key_locked(&tx, &mut saved, Some(&merged.account_key))?;
        saved.account_key = account_key.clone();

        if let Some(active_key) = Self::get_active_account_key_locked(&tx)? {
            if active_key != account_key {
                return Err(anyhow!(
                    "增量同步账号不匹配（当前激活: {}, 增量包: {}）",
                    active_key,
                    account_key
                ));
            }
        }

        let existing_row: Option<(String, Option<String>, Option<String>)> = tx
            .query_row(
                "SELECT alias, raw_packet, raw_packet_meta FROM accounts WHERE account_key = ?1",
                params![account_key],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;

        let (existing_alias, prev_raw, prev_meta) =
            existing_row.unwrap_or_else(|| (String::new(), None, None));

        let (next_raw, next_meta) = if let Some(prev_raw_str) = prev_raw {
            let prev_val: serde_json::Value = serde_json::from_str(&prev_raw_str)?;
            if let Some(next_val) = parser::merge_raw_ac_incremental(&prev_val, inc_text)? {
                let next_json = serde_json::to_string(&next_val)?;
                let prev_inc = prev_meta
                    .as_deref()
                    .and_then(|s| serde_json::from_str::<RawPacketMeta>(s).ok())
                    .map(|m| m.incremental_updates)
                    .unwrap_or(0);
                let meta = RawPacketMeta {
                    updated_at: saved.imported_at.clone(),
                    source_type: saved.source_type.clone(),
                    source_label: saved.source_label.clone(),
                    master_name: saved.user_info.name.clone(),
                    master_lv: saved.user_info.lv,
                    servant_count: saved.owned_servants.len() as u32,
                    incremental_updates: prev_inc.saturating_add(1),
                    size_bytes: next_json.len(),
                };
                (Some(next_json), Some(serde_json::to_string(&meta)?))
            } else {
                (Some(prev_raw_str), prev_meta)
            }
        } else {
            // Restored legacy snapshot or account without raw packet: NEVER fabricate or borrow another account's raw packet!
            (None, None)
        };
        if saved.schema_version < crate::models::CURRENT_ACCOUNT_SCHEMA_VERSION {
            if let Some(raw) = next_raw.as_deref() {
                parser::hydrate_account_from_raw_packet(&mut saved, raw);
            }
        }
        let json = serde_json::to_string(&saved)?;

        tx.execute(
            "INSERT OR REPLACE INTO accounts
             (account_key, alias, master_name, master_lv, friend_code, servant_count, payload, raw_packet, raw_packet_meta, imported_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![
                account_key,
                existing_alias,
                saved.user_info.name,
                saved.user_info.lv as i64,
                saved.user_info.friend_code,
                saved.owned_servants.len() as i64,
                json,
                next_raw.as_deref(),
                next_meta.as_deref(),
                saved.imported_at,
                now,
            ],
        )?;
        tx.execute(
            "INSERT OR REPLACE INTO kv_store (key, value) VALUES ('active_account_key', ?1)",
            params![account_key],
        )?;
        tx.execute(
            "INSERT OR REPLACE INTO kv_store (key, value) VALUES ('latest_account', ?1)",
            params![json],
        )?;
        Self::sync_kv_raw_packet(&tx, next_raw.as_deref(), next_meta.as_deref())?;
        tx.execute(
            "INSERT INTO account_snapshots (account_key, payload, raw_packet, raw_packet_meta, imported_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                account_key,
                json,
                next_raw.as_deref(),
                next_meta.as_deref(),
                saved.imported_at
            ],
        )?;
        tx.execute(
            "DELETE FROM account_snapshots WHERE account_key = ?1 AND id NOT IN (SELECT id FROM account_snapshots WHERE account_key = ?1 ORDER BY id DESC LIMIT 3)",
            params![account_key],
        )?;
        tx.execute(
            "INSERT INTO import_history (account_key, source_type, source_label, servant_count, imported_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                account_key,
                saved.source_type,
                saved.source_label,
                saved.owned_servants.len() as i64,
                saved.imported_at
            ],
        )?;
        Self::bump_account_data_version_locked(&tx, &account_key)?;
        tx.commit()?;
        Ok(saved)
    }

    /// Atomically save latest account snapshot (without raw packet), backup snapshot (retaining latest 3 per account), and import history in one transaction.
    #[allow(dead_code)]
    pub fn save_account(&self, account: &ParsedAccount) -> Result<()> {
        self.save_account_with_raw(account, None).map(|_| ())
    }

    /// Atomically hydrate missing schema fields (`class_board_squares`, `grand_by_graph`) for the given
    /// `account_key` from ITS OWN `raw_packet` inside a single SQLite transaction (R03).
    /// Never overwrites newer concurrent incremental fields and never touches `raw_packet`.
    pub fn hydrate_account_from_own_raw_atomic(
        &self,
        account_key: &str,
    ) -> Result<Option<ParsedAccount>> {
        if account_key.is_empty() {
            return Ok(None);
        }
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        let row: Option<(String, Option<String>)> = tx
            .query_row(
                "SELECT payload, raw_packet FROM accounts WHERE account_key = ?1",
                params![account_key],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let Some((payload_json, raw_opt)) = row else {
            return Ok(None);
        };
        let mut acc: ParsedAccount = serde_json::from_str(&payload_json)?;
        if acc.account_key.is_empty() {
            acc.account_key = account_key.to_string();
        }
        if (acc.schema_version < crate::models::CURRENT_ACCOUNT_SCHEMA_VERSION
            || acc.class_board_squares.is_empty()
            || acc.grand_by_graph.is_empty())
            && raw_opt.is_some()
        {
            if let Some(raw) = raw_opt.as_deref() {
                if crate::parser::hydrate_account_from_raw_packet(&mut acc, raw) {
                    let next_json = serde_json::to_string(&acc)?;
                    let affected = tx.execute(
                        "UPDATE accounts SET payload = ?1 WHERE account_key = ?2",
                        params![next_json, account_key],
                    )?;
                    if affected == 0 {
                        return Err(anyhow!("账号在回填期间已被移除: {}", account_key));
                    }
                    if Self::get_active_account_key_locked(&tx)?.as_deref() == Some(account_key) {
                        tx.execute(
                            "INSERT OR REPLACE INTO kv_store (key, value) VALUES ('latest_account', ?1)",
                            params![next_json],
                        )?;
                    }
                }
            }
        }
        tx.commit()?;
        Ok(Some(acc))
    }

    /// Atomically load the active account's key, monotonic data_version, bound raw_packet, and live gacha draws
    /// under one SQLite lock so concurrent account switches can never mix account metadata and packets (R06).
    pub fn load_active_account_gacha_state(
        &self,
    ) -> Result<Option<(String, u64, Option<String>, Vec<GachaDrawRecord>)>> {
        let conn = self.conn.lock().unwrap();
        let Some(active_key) = Self::get_active_account_key_locked(&conn)? else {
            return Ok(None);
        };
        let raw_opt: Option<Option<String>> = conn
            .query_row(
                "SELECT raw_packet FROM accounts WHERE account_key = ?1",
                params![active_key],
                |r| r.get(0),
            )
            .optional()?;
        let Some(raw_packet) = raw_opt else {
            return Ok(None);
        };
        let data_version = Self::load_account_data_version_locked(&conn, &active_key)?;
        let mut stmt = conn.prepare(
            "SELECT draw_key, batch_id, gacha_id, gacha_sub_id, drawn_at, seq_in_batch, batch_size, object_id, is_servant, is_new
             FROM gacha_draws
             WHERE account_key = ?1
             ORDER BY drawn_at ASC, id ASC, seq_in_batch ASC",
        )?;
        let live_draws = stmt
            .query_map(params![active_key], |row| {
                Ok(GachaDrawRecord {
                    draw_key: row.get(0)?,
                    batch_id: row.get(1)?,
                    gacha_id: row.get::<_, u32>(2)?,
                    gacha_sub_id: row.get::<_, u32>(3)?,
                    drawn_at: row.get::<_, i64>(4)?.max(0) as u64,
                    seq_in_batch: row.get::<_, u32>(5)?,
                    batch_size: row.get::<_, u32>(6)?,
                    object_id: row.get::<_, u32>(7)?,
                    is_servant: row.get::<_, i32>(8)? != 0,
                    is_new: row.get::<_, i32>(9)? != 0,
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(Some((active_key, data_version, raw_packet, live_draws)))
    }

    pub fn load_account(&self) -> Result<Option<ParsedAccount>> {
        let conn = self.conn.lock().unwrap();
        if let Some(active_key) = Self::get_active_account_key_locked(&conn)? {
            let payload: Option<String> = conn
                .query_row(
                    "SELECT payload FROM accounts WHERE account_key = ?1",
                    params![active_key],
                    |r| r.get(0),
                )
                .optional()?;
            if let Some(val) = payload {
                let mut parsed: ParsedAccount = serde_json::from_str(&val)?;
                if parsed.account_key.is_empty() {
                    parsed.account_key = active_key;
                }
                return Ok(Some(parsed));
            }
        }
        let mut stmt = conn.prepare("SELECT value FROM kv_store WHERE key = 'latest_account'")?;
        let mut rows = stmt.query([])?;
        if let Some(row) = rows.next()? {
            let val: String = row.get(0)?;
            let mut parsed: ParsedAccount = serde_json::from_str(&val)?;
            if parsed.account_key.is_empty() {
                parsed.account_key = derive_account_key(&parsed);
            }
            Ok(Some(parsed))
        } else {
            Ok(None)
        }
    }

    pub fn list_accounts(&self) -> Result<Vec<AccountSummary>> {
        let conn = self.conn.lock().unwrap();
        let active_key = Self::get_active_account_key_locked(&conn)?.unwrap_or_default();
        let mut stmt = conn.prepare(
            "SELECT account_key, alias, master_name, master_lv, friend_code, servant_count, imported_at
             FROM accounts ORDER BY updated_at DESC",
        )?;
        let rows = stmt.query_map([], |row| {
            let key: String = row.get(0)?;
            Ok(AccountSummary {
                is_active: key == active_key,
                account_key: key,
                alias: row.get(1)?,
                master_name: row.get(2)?,
                master_lv: row.get::<_, i64>(3)? as u32,
                friend_code: row.get(4)?,
                servant_count: row.get::<_, i64>(5)? as u32,
                imported_at: row.get(6)?,
            })
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        out.sort_by(|a, b| b.is_active.cmp(&a.is_active));
        Ok(out)
    }

    pub fn switch_account(&self, account_key: &str) -> Result<ParsedAccount> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        let row: Option<(String, Option<String>, Option<String>)> = tx
            .query_row(
                "SELECT payload, raw_packet, raw_packet_meta FROM accounts WHERE account_key = ?1",
                params![account_key],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        let (payload, raw_packet, raw_packet_meta) =
            row.ok_or_else(|| anyhow!("未找到指定账号: {}", account_key))?;
        let mut acc: ParsedAccount = serde_json::from_str(&payload)?;
        acc.account_key = account_key.to_string();
        let normalized_payload = serde_json::to_string(&acc)?;

        tx.execute(
            "INSERT OR REPLACE INTO kv_store (key, value) VALUES ('active_account_key', ?1)",
            params![account_key],
        )?;
        tx.execute(
            "INSERT OR REPLACE INTO kv_store (key, value) VALUES ('latest_account', ?1)",
            params![normalized_payload],
        )?;
        Self::sync_kv_raw_packet(&tx, raw_packet.as_deref(), raw_packet_meta.as_deref())?;
        tx.commit()?;
        Ok(acc)
    }

    pub fn rename_account(&self, account_key: &str, alias: &str) -> Result<Vec<AccountSummary>> {
        let clean: String = alias.trim().chars().take(30).collect();
        {
            let conn = self.conn.lock().unwrap();
            let affected = conn.execute(
                "UPDATE accounts SET alias = ?1 WHERE account_key = ?2",
                params![clean, account_key],
            )?;
            if affected == 0 {
                return Err(anyhow!("未找到指定账号: {}", account_key));
            }
        }
        self.list_accounts()
    }

    pub fn delete_account(&self, account_key: &str) -> Result<Option<ParsedAccount>> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        let active_key = Self::get_active_account_key_locked(&tx)?;

        tx.execute("DELETE FROM accounts WHERE account_key = ?1", params![account_key])?;
        tx.execute(
            "DELETE FROM account_snapshots WHERE account_key = ?1",
            params![account_key],
        )?;
        tx.execute(
            "DELETE FROM custom_teams WHERE account_key = ?1",
            params![account_key],
        )?;
        tx.execute(
            "DELETE FROM import_history WHERE account_key = ?1",
            params![account_key],
        )?;
        tx.execute(
            "DELETE FROM gacha_draws WHERE account_key = ?1",
            params![account_key],
        )?;
        tx.execute(
            "DELETE FROM kv_store WHERE key IN (?1, ?2, ?3)",
            params![
                format!("data_version:{}", account_key),
                format!("gacha_snapshot_cache_v2:{}", account_key),
                format!("gacha_snapshot_cache_v3:{}", account_key),
            ],
        )?;

        let next_acc = if active_key.as_deref() == Some(account_key) {
            let next_row: Option<(String, String, Option<String>, Option<String>)> = tx
                .query_row(
                    "SELECT account_key, payload, raw_packet, raw_packet_meta
                     FROM accounts ORDER BY updated_at DESC LIMIT 1",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                )
                .optional()?;
            if let Some((next_key, payload, rp, rm)) = next_row {
                let mut acc: ParsedAccount = serde_json::from_str(&payload)?;
                acc.account_key = next_key.clone();
                let normalized = serde_json::to_string(&acc)?;
                tx.execute(
                    "INSERT OR REPLACE INTO kv_store (key, value) VALUES ('active_account_key', ?1)",
                    params![next_key],
                )?;
                tx.execute(
                    "INSERT OR REPLACE INTO kv_store (key, value) VALUES ('latest_account', ?1)",
                    params![normalized],
                )?;
                Self::sync_kv_raw_packet(&tx, rp.as_deref(), rm.as_deref())?;
                Some(acc)
            } else {
                tx.execute(
                    "DELETE FROM kv_store WHERE key IN ('active_account_key', 'latest_account', 'latest_raw_packet', 'latest_raw_packet_meta')",
                    [],
                )?;
                None
            }
        } else if let Some(cur_key) = active_key {
            let payload: Option<String> = tx
                .query_row(
                    "SELECT payload FROM accounts WHERE account_key = ?1",
                    params![cur_key],
                    |r| r.get(0),
                )
                .optional()?;
            match payload {
                Some(p) => {
                    let mut acc: ParsedAccount = serde_json::from_str(&p)?;
                    acc.account_key = cur_key;
                    Some(acc)
                }
                None => None,
            }
        } else {
            None
        };

        tx.commit()?;
        Ok(next_acc)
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
        let active_key = Self::get_active_account_key_locked(&conn)?.unwrap_or_default();
        let mut stmt = conn.prepare(
            "SELECT payload FROM custom_teams WHERE account_key = ?1 ORDER BY updated_at DESC",
        )?;
        let rows = stmt.query_map(params![active_key], |row| row.get::<_, String>(0))?;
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
        let active_key = Self::get_active_account_key_locked(&conn)?.unwrap_or_default();
        conn.execute(
            "INSERT OR REPLACE INTO custom_teams (id, name, payload, updated_at, account_key) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![team.id, team.name, json, team.updated_at, active_key],
        )?;
        Ok(())
    }

    pub fn delete_custom_team(&self, id: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        let active_key = Self::get_active_account_key_locked(&conn)?.unwrap_or_default();
        conn.execute(
            "DELETE FROM custom_teams WHERE id = ?1 AND (account_key = ?2 OR account_key = '')",
            params![id, active_key],
        )?;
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
        let active_key = Self::get_active_account_key_locked(&conn)?.unwrap_or_default();
        let mut stmt = conn.prepare(
            "SELECT id, source_type, source_label, servant_count, imported_at
             FROM import_history
             WHERE account_key = ?1 OR account_key = ''
             ORDER BY id DESC LIMIT 20",
        )?;
        let rows = stmt.query_map(params![active_key], |row| {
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
        let active_key = Self::get_active_account_key_locked(&conn)?;
        let mut out = Vec::new();
        let rows: Vec<(i64, String, String, String, bool)> = if let Some(ref key) = active_key {
            let mut stmt = conn.prepare(
                "SELECT id, account_key, payload, imported_at, raw_packet IS NOT NULL
                 FROM account_snapshots
                 WHERE account_key = ?1
                 ORDER BY id DESC LIMIT 3",
            )?;
            let collected = stmt
                .query_map(params![key], |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get::<_, i64>(4)? != 0,
                    ))
                })?
                .collect::<std::result::Result<Vec<_>, _>>()?;
            collected
        } else {
            let mut stmt = conn.prepare(
                "SELECT id, account_key, payload, imported_at, raw_packet IS NOT NULL
                 FROM account_snapshots
                 ORDER BY id DESC LIMIT 3",
            )?;
            let collected = stmt
                .query_map([], |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get::<_, i64>(4)? != 0,
                    ))
                })?
                .collect::<std::result::Result<Vec<_>, _>>()?;
            collected
        };
        for (id, snap_key, payload, imported_at, has_raw_packet) in rows {
            if let Ok(acc) = serde_json::from_str::<ParsedAccount>(&payload) {
                let eff_key = if snap_key.is_empty() {
                    derive_account_key(&acc)
                } else {
                    snap_key
                };
                out.push(AccountSnapshotSummary {
                    id,
                    account_key: eff_key,
                    master_name: acc.user_info.name,
                    master_lv: acc.user_info.lv,
                    servant_count: acc.owned_servants.len() as u32,
                    source_type: acc.source_type,
                    source_label: acc.source_label,
                    imported_at,
                    has_raw_packet,
                });
            }
        }
        Ok(out)
    }

    pub fn restore_account_snapshot(&self, snapshot_id: i64) -> Result<ParsedAccount> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        let (snap_key, payload, raw_packet, raw_packet_meta): (
            String,
            String,
            Option<String>,
            Option<String>,
        ) = tx.query_row(
            "SELECT account_key, payload, raw_packet, raw_packet_meta FROM account_snapshots WHERE id = ?1",
            params![snapshot_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )?;
        let mut acc: ParsedAccount = serde_json::from_str(&payload)?;
        let eff_key = Self::resolve_stable_account_key_locked(&tx, &mut acc, Some(&snap_key))?;
        if !snap_key.is_empty() && eff_key != snap_key {
            return Err(anyhow!("快照身份与本地账号绑定不一致，已中止恢复"));
        }
        if let Some(raw) = raw_packet.as_deref() {
            parser::hydrate_account_from_raw_packet(&mut acc, raw);
        }
        acc.account_key = eff_key.clone();
        let normalized_payload = serde_json::to_string(&acc)?;
        let now = chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string();

        let existing_alias: String = tx
            .query_row(
                "SELECT alias FROM accounts WHERE account_key = ?1",
                params![eff_key],
                |r| r.get(0),
            )
            .optional()?
            .unwrap_or_default();

        tx.execute(
            "INSERT OR REPLACE INTO accounts
             (account_key, alias, master_name, master_lv, friend_code, servant_count, payload, raw_packet, raw_packet_meta, imported_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![
                eff_key,
                existing_alias,
                acc.user_info.name,
                acc.user_info.lv as i64,
                acc.user_info.friend_code,
                acc.owned_servants.len() as i64,
                normalized_payload,
                raw_packet.as_deref(),
                raw_packet_meta.as_deref(),
                acc.imported_at,
                now,
            ],
        )?;
        tx.execute(
            "INSERT OR REPLACE INTO kv_store (key, value) VALUES ('active_account_key', ?1)",
            params![eff_key],
        )?;
        tx.execute(
            "INSERT OR REPLACE INTO kv_store (key, value) VALUES ('latest_account', ?1)",
            params![normalized_payload],
        )?;
        Self::sync_kv_raw_packet(&tx, raw_packet.as_deref(), raw_packet_meta.as_deref())?;
        tx.execute(
            "INSERT INTO import_history (account_key, source_type, source_label, servant_count, imported_at) VALUES (?1, 'restore', ?2, ?3, ?4)",
            params![
                eff_key,
                format!("恢复快照 #{} ({})", snapshot_id, acc.imported_at),
                acc.owned_servants.len() as i64,
                now
            ],
        )?;
        Self::bump_account_data_version_locked(&tx, &eff_key)?;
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

    /// Persist sanitized raw `ac.php` JSON along with lightweight summary metadata in one transaction (bound to active account).
    #[allow(dead_code)]
    pub fn save_raw_packet(&self, raw_json: &str, meta: &RawPacketMeta) -> Result<()> {
        let meta_json = serde_json::to_string(meta)?;
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        if let Some(active_key) = Self::get_active_account_key_locked(&tx)? {
            tx.execute(
                "UPDATE accounts SET raw_packet = ?1, raw_packet_meta = ?2 WHERE account_key = ?3",
                params![raw_json, meta_json, active_key],
            )?;
        }
        Self::sync_kv_raw_packet(&tx, Some(raw_json), Some(&meta_json))?;
        tx.commit()?;
        Ok(())
    }

    pub fn load_raw_packet(&self) -> Result<Option<String>> {
        let conn = self.conn.lock().unwrap();
        if let Some(active_key) = Self::get_active_account_key_locked(&conn)? {
            let rp: Option<Option<String>> = conn
                .query_row(
                    "SELECT raw_packet FROM accounts WHERE account_key = ?1",
                    params![active_key],
                    |r| r.get(0),
                )
                .optional()?;
            if let Some(val) = rp {
                return Ok(val);
            }
        }
        drop(conn);
        self.load_kv("latest_raw_packet")
    }

    pub fn load_raw_packet_meta(&self) -> Result<Option<RawPacketMeta>> {
        let conn = self.conn.lock().unwrap();
        if let Some(active_key) = Self::get_active_account_key_locked(&conn)? {
            let rm: Option<Option<String>> = conn
                .query_row(
                    "SELECT raw_packet_meta FROM accounts WHERE account_key = ?1",
                    params![active_key],
                    |r| r.get(0),
                )
                .optional()?;
            if let Some(val) = rm {
                return Ok(val.and_then(|s| serde_json::from_str::<RawPacketMeta>(&s).ok()));
            }
        }
        drop(conn);
        if let Some(s) = self.load_kv("latest_raw_packet_meta")? {
            if let Ok(meta) = serde_json::from_str::<RawPacketMeta>(&s) {
                return Ok(Some(meta));
            }
        }
        Ok(None)
    }

    /// Sanitize and persist a full `ac.php` response alongside a freshly imported account.
    #[allow(dead_code)]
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
    #[allow(dead_code)]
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

    /// Fast SQLite probe checking whether stored servant details for `revision` contain populated
    /// upgrade material data (`skill_materials` / `ascension_materials`).
    /// Used to detect legacy pre-v0.9.0 caches whose SQLite rows predate material fields.
    pub fn has_servant_material_data(&self, revision: &str) -> Result<bool> {
        let conn = self.conn.lock().unwrap();
        if !revision.is_empty() {
            // Fast path: check canonical Artoria (100100) by PK first (<0.1ms)
            let sample_100100: Option<String> = conn
                .query_row(
                    "SELECT payload FROM servant_details_versioned WHERE revision = ?1 AND svt_id = 100100",
                    params![revision],
                    |r| r.get(0),
                )
                .optional()?;
            if let Some(payload) = sample_100100 {
                if let Ok(detail) = serde_json::from_str::<ServantDetail>(&payload) {
                    if !detail.skill_materials.is_empty() || !detail.ascension_materials.is_empty() {
                        return Ok(true);
                    }
                }
            }
            // Fallback scan within this revision (handles subsets without 100100)
            let found_compact: Option<i64> = conn
                .query_row(
                    "SELECT 1 FROM servant_details_versioned WHERE revision = ?1 AND (instr(payload, '\"skillMaterials\":[{') > 0 OR instr(payload, '\"ascensionMaterials\":[{') > 0) LIMIT 1",
                    params![revision],
                    |r| r.get(0),
                )
                .optional()?;
            if found_compact.is_some() {
                return Ok(true);
            }
            // If this revision exists in versioned table, do NOT leak stale legacy `servant_details`
            let has_rev_rows: Option<i64> = conn
                .query_row(
                    "SELECT 1 FROM servant_details_versioned WHERE revision = ?1 LIMIT 1",
                    params![revision],
                    |r| r.get(0),
                )
                .optional()?;
            if has_rev_rows.is_some() {
                return Ok(false);
            }
        }
        // Fallback for legacy unversioned `servant_details` table
        let found_legacy: Option<i64> = conn
            .query_row(
                "SELECT 1 FROM servant_details WHERE instr(payload, '\"skillMaterials\":[{') > 0 OR instr(payload, '\"ascensionMaterials\":[{') > 0 LIMIT 1",
                [],
                |r| r.get(0),
            )
            .optional()?;
        Ok(found_legacy.is_some())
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

    pub fn insert_gacha_draws(
        &self,
        account_key: &str,
        draws: &[GachaDrawRecord],
    ) -> Result<usize> {
        if account_key.is_empty() || draws.is_empty() {
            return Ok(0);
        }
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        let mut inserted = 0usize;
        {
            let mut stmt = tx.prepare(
                "INSERT OR IGNORE INTO gacha_draws
                 (account_key, draw_key, batch_id, gacha_id, gacha_sub_id, drawn_at, seq_in_batch, batch_size, object_id, is_servant, is_new)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            )?;
            for d in draws {
                let n = stmt.execute(params![
                    account_key,
                    d.draw_key,
                    d.batch_id,
                    d.gacha_id,
                    d.gacha_sub_id,
                    d.drawn_at as i64,
                    d.seq_in_batch,
                    d.batch_size,
                    d.object_id,
                    if d.is_servant { 1 } else { 0 },
                    if d.is_new { 1 } else { 0 },
                ])?;
                inserted += n;
            }
        }
        if inserted > 0 {
            Self::bump_account_data_version_locked(&tx, account_key)?;
        }
        tx.commit()?;
        Ok(inserted)
    }

    #[allow(dead_code)]
    pub fn load_gacha_draws(&self, account_key: &str) -> Result<Vec<GachaDrawRecord>> {
        if account_key.is_empty() {
            return Ok(Vec::new());
        }
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT draw_key, batch_id, gacha_id, gacha_sub_id, drawn_at, seq_in_batch, batch_size, object_id, is_servant, is_new
             FROM gacha_draws
             WHERE account_key = ?1
             ORDER BY drawn_at ASC, id ASC, seq_in_batch ASC",
        )?;
        let rows = stmt
            .query_map(params![account_key], |row| {
                Ok(GachaDrawRecord {
                    draw_key: row.get(0)?,
                    batch_id: row.get(1)?,
                    gacha_id: row.get::<_, u32>(2)?,
                    gacha_sub_id: row.get::<_, u32>(3)?,
                    drawn_at: row.get::<_, i64>(4)?.max(0) as u64,
                    seq_in_batch: row.get::<_, u32>(5)?,
                    batch_size: row.get::<_, u32>(6)?,
                    object_id: row.get::<_, u32>(7)?,
                    is_servant: row.get::<_, i32>(8)? != 0,
                    is_new: row.get::<_, i32>(9)? != 0,
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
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

    #[test]
    fn test_r02_and_multi_account_snapshot_raw_binding_isolation_and_lifecycle() {
        let tmp_dir = std::env::temp_dir().join(format!("fgo_db_r02_multi_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        let db = Database::open(&tmp_dir.join("multi.db")).unwrap();

        let raw_a = r#"{
            "cache": {
                "replaced": {
                    "userGame": [{ "userId": 1001, "name": "大号御主", "lv": 170, "friendCode": "100100100100", "qp": 500000 }],
                    "userSvt": [{ "id": "1", "svtId": 100100, "lv": 90 }],
                    "userSvtCollection": [{ "svtId": 100100, "friendship": 10000, "friendshipRank": 5 }],
                    "userItem": [{ "itemId": 6501, "num": 12 }]
                }
            }
        }"#;
        let raw_b = r#"{
            "cache": {
                "replaced": {
                    "userGame": [{ "userId": 2002, "name": "小号御主", "lv": 120, "friendCode": "200200200200", "qp": 90000 }],
                    "userSvt": [{ "id": "9", "svtId": 200100, "lv": 80 }],
                    "userSvtCollection": [{ "svtId": 200100, "friendship": 3000, "friendshipRank": 2 }],
                    "userItem": [{ "itemId": 6501, "num": 3 }]
                }
            }
        }"#;

        let acc_a = parse_ac_response(raw_a, "proxy", "a.json").unwrap();
        let saved_a = db.save_account_with_raw(&acc_a, Some(raw_a)).unwrap();
        assert_eq!(saved_a.account_key, "fc:100100100100");
        let snap_a_id = db.list_account_snapshots().unwrap()[0].id;
        assert!(db.list_account_snapshots().unwrap()[0].has_raw_packet);

        // Save custom team for A and global favorite CE
        db.save_custom_team(&CustomTeam {
            id: "team_a".into(),
            name: "大号周回".into(),
            note: "".into(),
            base_bond: 3164,
            activity_bonus: 0.0,
            quest_label: "".into(),
            quest_id: None,
            quest_category: "".into(),
            event_quest_scope: "".into(),
            selected_event_id: None,
            slots: vec![],
            updated_at: "2026-12-29 10:00:00".into(),
        })
        .unwrap();
        db.save_favorite_ces(&[9400001, 9400002]).unwrap();

        // Import Account B -> becomes active; A's team is isolated, favorite CEs remain shared
        let acc_b = parse_ac_response(raw_b, "proxy", "b.json").unwrap();
        let saved_b = db.save_account_with_raw(&acc_b, Some(raw_b)).unwrap();
        assert_eq!(saved_b.account_key, "fc:200200200200");
        assert_eq!(db.list_accounts().unwrap().len(), 2);
        assert!(db.list_custom_teams().unwrap().is_empty());
        assert_eq!(db.load_favorite_ces().unwrap(), vec![9400001, 9400002]);
        assert_eq!(
            db.load_raw_packet_meta().unwrap().unwrap().master_name,
            "小号御主"
        );

        // R02: Restore Account A's snapshot -> MUST atomically restore A's raw packet (NOT B's!)
        let restored_a = db.restore_account_snapshot(snap_a_id).unwrap();
        assert_eq!(restored_a.user_info.name, "大号御主");
        assert_eq!(
            db.load_raw_packet_meta().unwrap().unwrap().master_name,
            "大号御主"
        );
        assert_eq!(db.list_custom_teams().unwrap().len(), 1);
        assert_eq!(db.list_custom_teams().unwrap()[0].id, "team_a");

        // Apply incremental QP delta onto restored A -> exported raw packet stays A with updated QP
        let qp_delta = r#"{
            "cache": {
                "updated": {
                    "userGame": [{ "userId": 1001, "qp": 777777 }]
                }
            }
        }"#;
        let merged_a =
            crate::parser::merge_ac_incremental(&restored_a, qp_delta, "proxy:inc")
                .unwrap()
                .unwrap();
        db.save_incremental_account_with_raw(&merged_a, qp_delta)
            .unwrap();
        let exported_raw = db.load_raw_packet().unwrap().unwrap();
        let reparsed = parse_ac_response(&exported_raw, "manual", "exp.json").unwrap();
        assert_eq!(reparsed.user_info.name, "大号御主");
        assert_eq!(reparsed.user_info.qp, 777777);
        assert_eq!(reparsed.owned_servants[0].svt_id, 100100);

        // R02: Legacy snapshot without raw packet MUST clear raw export when restored
        db.save_account(&acc_a).unwrap(); // saves snapshot with raw_packet = NULL
        let snaps = db.list_account_snapshots().unwrap();
        let no_raw_snap = snaps.iter().find(|s| !s.has_raw_packet).unwrap();
        db.restore_account_snapshot(no_raw_snap.id).unwrap();
        assert!(
            db.load_raw_packet().unwrap().is_none(),
            "Restoring a snapshot without raw packet must clear stale raw packet"
        );
        assert!(db.load_raw_packet_meta().unwrap().is_none());

        // Rename & switch & delete lifecycle
        let renamed = db.rename_account("fc:200200200200", "日替小号").unwrap();
        assert_eq!(
            renamed
                .iter()
                .find(|a| a.account_key == "fc:200200200200")
                .unwrap()
                .alias,
            "日替小号"
        );
        let switched_b = db.switch_account("fc:200200200200").unwrap();
        assert_eq!(switched_b.user_info.name, "小号御主");
        assert_eq!(
            db.load_raw_packet_meta().unwrap().unwrap().master_name,
            "小号御主"
        );

        // Delete active B -> automatically falls back to A
        let fallback = db.delete_account("fc:200200200200").unwrap().unwrap();
        assert_eq!(fallback.account_key, "fc:100100100100");
        assert_eq!(db.list_accounts().unwrap().len(), 1);

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_legacy_single_account_db_migrates_seamlessly_to_multi_account() {
        let tmp_dir = std::env::temp_dir().join(format!("fgo_db_mig_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).unwrap();
        let db_path = tmp_dir.join("legacy.db");

        // Simulate pre-v0.8.4 schema (no accounts table, no account_key columns)
        let raw_a = r#"{
            "cache": {
                "replaced": {
                    "userGame": [{ "userId": 1001, "name": "老版本御主", "lv": 160, "friendCode": "123456789012" }],
                    "userSvt": [{ "id": "1", "svtId": 100100, "lv": 90 }],
                    "userSvtCollection": [{ "svtId": 100100, "friendship": 10000, "friendshipRank": 5 }],
                    "userItem": []
                }
            }
        }"#;
        let acc = parse_ac_response(raw_a, "manual", "old.json").unwrap();
        let acc_json = serde_json::to_string(&acc).unwrap();
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(
                "CREATE TABLE kv_store (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                 CREATE TABLE custom_teams (id TEXT PRIMARY KEY, name TEXT NOT NULL, payload TEXT NOT NULL, updated_at TEXT NOT NULL);
                 CREATE TABLE import_history (id INTEGER PRIMARY KEY AUTOINCREMENT, source_type TEXT NOT NULL, source_label TEXT NOT NULL, servant_count INTEGER NOT NULL, imported_at TEXT NOT NULL);
                 CREATE TABLE account_snapshots (id INTEGER PRIMARY KEY AUTOINCREMENT, payload TEXT NOT NULL, imported_at TEXT NOT NULL);",
            )
            .unwrap();
            conn.execute(
                "INSERT INTO kv_store (key, value) VALUES ('latest_account', ?1)",
                params![acc_json],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO account_snapshots (payload, imported_at) VALUES (?1, '2026-12-01 00:00:00')",
                params![acc_json],
            )
            .unwrap();
            let team_json = serde_json::to_string(&CustomTeam {
                id: "old_team".into(),
                name: "老方案".into(),
                note: "".into(),
                base_bond: 1000,
                activity_bonus: 0.0,
                quest_label: "".into(),
                quest_id: None,
                quest_category: "".into(),
                event_quest_scope: "".into(),
                selected_event_id: None,
                slots: vec![],
                updated_at: "2026-12-01 00:00:00".into(),
            })
            .unwrap();
            conn.execute(
                "INSERT INTO custom_teams (id, name, payload, updated_at) VALUES ('old_team', '老方案', ?1, '2026-12-01 00:00:00')",
                params![team_json],
            )
            .unwrap();
        }

        let db = Database::open(&db_path).unwrap();
        let accounts = db.list_accounts().unwrap();
        assert_eq!(accounts.len(), 1);
        assert_eq!(accounts[0].account_key, "fc:123456789012");
        assert!(accounts[0].is_active);
        assert_eq!(db.list_custom_teams().unwrap().len(), 1);
        assert_eq!(db.list_account_snapshots().unwrap().len(), 1);
        assert!(!db.list_account_snapshots().unwrap()[0].has_raw_packet);

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_multi_account_concurrent_silent_incremental_sync() {
        use crate::parser::{
            extract_incremental_account_hints, merge_ac_incremental, parse_ac_response,
        };

        let tmp_dir = std::env::temp_dir().join(format!(
            "fgo_bond_tool_db_silent_inc_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).unwrap();
        let db = Database::open(&tmp_dir.join("test.db")).unwrap();

        let raw_a = r#"{
          "cache": {
            "replaced": {
              "userGame": [{"userId": 10001, "name": "御主A", "lv": 150, "friendCode": "100100100100", "qp": 1000}],
              "userSvt": [{"id": 1, "svtId": 100100, "lv": 90, "limitCount": 4, "skillLv1": 10, "skillLv2": 10, "skillLv3": 10, "treasureDeviceLv1": 1}],
              "userSvtCollection": [{"svtId": 100100, "friendship": 5000, "friendshipRank": 5, "friendshipExceedCount": 0}],
              "userItem": []
            }
          }
        }"#;
        let raw_b = r#"{
          "cache": {
            "replaced": {
              "userGame": [{"userId": 20002, "name": "御主B", "lv": 140, "friendCode": "200200200200", "qp": 2000}],
              "userSvt": [{"id": 2, "svtId": 200100, "lv": 80, "limitCount": 4, "skillLv1": 9, "skillLv2": 9, "skillLv3": 9, "treasureDeviceLv1": 1}],
              "userSvtCollection": [{"svtId": 200100, "friendship": 8000, "friendshipRank": 6, "friendshipExceedCount": 0}],
              "userItem": []
            }
          }
        }"#;

        let acc_a = parse_ac_response(raw_a, "proxy", "a").unwrap();
        let acc_b = parse_ac_response(raw_b, "proxy", "b").unwrap();
        db.save_account_with_raw(&acc_b, Some(raw_b)).unwrap();
        db.save_account_with_raw(&acc_a, Some(raw_a)).unwrap();
        // Account A is now active; Account B is in background
        assert_eq!(db.load_account().unwrap().unwrap().user_info.name, "御主A");

        // Post-battle incremental packet arrives from Account B (running in second emulator)
        let inc_b = r#"{
          "cache": {
            "updated": {
              "userGame": [{"userId": 20002, "friendCode": "200200200200", "qp": 9999}],
              "userSvtCollection": [{"svtId": 200100, "friendship": 9500, "friendshipRank": 6, "friendshipExceedCount": 0}]
            }
          }
        }"#;

        let (fc_hint, uid_hint) = extract_incremental_account_hints(inc_b).unwrap();
        assert_eq!(fc_hint.as_deref(), Some("200200200200"));
        assert_eq!(uid_hint.as_deref(), Some("20002"));

        let (target_b, is_active_before) = db
            .find_account_by_identity(fc_hint.as_deref(), uid_hint.as_deref())
            .unwrap()
            .expect("must find background Account B");
        assert!(!is_active_before);
        assert_eq!(target_b.user_info.name, "御主B");

        let merged_b = merge_ac_incremental(&target_b, inc_b, "proxy:inc")
            .unwrap()
            .expect("must merge delta for Account B");
        let (saved_b, is_active_after) = db
            .save_incremental_account_silent_with_raw(&merged_b, inc_b)
            .unwrap();
        assert!(!is_active_after, "background incremental sync must NOT hijack active account");
        assert_eq!(saved_b.user_info.qp, 9999);

        // Active account MUST still be Account A and completely untouched!
        let still_a = db.load_account().unwrap().unwrap();
        assert_eq!(still_a.account_key, "fc:100100100100");
        assert_eq!(still_a.user_info.qp, 1000);

        // Switching to Account B immediately reflects the silent background sync!
        let switched_b = db.switch_account("fc:200200200200").unwrap();
        assert_eq!(switched_b.user_info.qp, 9999);
        assert_eq!(
            switched_b.bond_records.get(&200100).unwrap().friendship,
            9500
        );

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_review_r03_r06_atomic_hydration_and_monotonic_data_version() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "fgo_bond_review_r03_r06_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).unwrap();
        let db = Database::open(&tmp_dir.join("test.db")).unwrap();

        let raw_v1 = r#"{
          "cache": {
            "replaced": {
              "userGame": [{"userId": 10001, "name": "御主A", "lv": 150, "friendCode": "100100100100", "qp": 1}],
              "userSvt": [{"id": "1", "svtId": 100100, "lv": 90}],
              "userSvtCollection": [{"svtId": 100100, "friendship": 1000, "friendshipRank": 3}],
              "userItem": [{"itemId": 6501, "num": 10}],
              "userGacha": [{"gachaId": 500, "num": 11, "createdAt": 1700000000, "updatedAt": 1700000000}],
              "userClassBoardSquare": [{"classBoardBaseId": 1, "classBoardSquareIds": [1, 2]}]
            }
          }
        }"#;
        let mut acc = parse_ac_response(raw_v1, "proxy", "v1").unwrap();
        // Simulate legacy stored payload that predated class_board_squares
        acc.class_board_squares.clear();
        acc.user_info.qp = 888; // Newer QP already persisted
        db.save_account_with_raw(&acc, Some(raw_v1)).unwrap();

        let (k1, ver1, _, _) = db.load_active_account_gacha_state().unwrap().unwrap();
        assert_eq!(k1, "fc:100100100100");
        assert_eq!(ver1, 1);

        // R03: Atomic hydration populates missing class_board_squares WITHOUT overwriting QP=888 or raw_packet
        let hydrated = db
            .hydrate_account_from_own_raw_atomic("fc:100100100100")
            .unwrap()
            .unwrap();
        assert_eq!(hydrated.user_info.qp, 888);
        assert_eq!(hydrated.class_board_squares.get(&1), Some(&vec![1, 2]));
        assert!(db.load_raw_packet().unwrap().is_some());

        // R06: Reimporting same-length raw packet (num 11 -> 33) monotonically bumps data_version
        let raw_v2 = raw_v1.replace("\"num\": 11", "\"num\": 33");
        assert_eq!(raw_v1.len(), raw_v2.len());
        let acc2 = parse_ac_response(&raw_v2, "proxy", "v2").unwrap();
        db.save_account_with_raw(&acc2, Some(&raw_v2)).unwrap();

        let (_, ver2, rp2, _) = db.load_active_account_gacha_state().unwrap().unwrap();
        assert!(ver2 > ver1, "data_version must monotonically increase on reimport");
        let snap2 = crate::parser::extract_gacha_snapshot_from_raw(rp2.as_deref().unwrap());
        assert_eq!(snap2.pool_counts[0].num, 33);

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_v084_r02_stable_account_key_when_friend_code_populated_later() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "fgo_bond_v084_r02_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).unwrap();
        let db = Database::open(&tmp_dir.join("test.db")).unwrap();

        // 1. Initial full packet has userId=7001, NO friendCode, QP=0 -> saved as uid:7001
        let raw_init = r#"{
          "cache": {
            "replaced": {
              "userGame": [{"userId": 7001, "name": "无好友码御主", "lv": 140, "friendCode": "", "qp": 0}],
              "userSvt": [{"id": "1", "svtId": 100100, "lv": 90}],
              "userSvtCollection": [{"svtId": 100100, "friendship": 1000, "friendshipRank": 3}],
              "userItem": [{"itemId": 6501, "num": 5}]
            }
          }
        }"#;
        let acc_init = parse_ac_response(raw_init, "proxy", "init").unwrap();
        let saved_init = db.save_account_with_raw(&acc_init, Some(raw_init)).unwrap();
        assert_eq!(saved_init.account_key, "uid:7001");
        assert_eq!(db.list_accounts().unwrap().len(), 1);
        let uid_only_snapshot = db.list_account_snapshots().unwrap()[0].id;

        // 2. Incremental packet with same userId=7001 populates friendCode=777777777 and QP=777
        let inc_fc = r#"{
          "cache": {
            "updated": {
              "userGame": [{"userId": 7001, "friendCode": "777,777,777", "qp": 777}]
            }
          }
        }"#;
        let (matched, is_active) = db
            .find_account_by_identity(Some("777777777"), Some("7001"))
            .unwrap()
            .expect("must match existing uid:7001 by userId");
        assert_eq!(matched.account_key, "uid:7001");
        assert!(is_active);
        let merged = crate::parser::merge_ac_incremental(&matched, inc_fc, "proxy")
            .unwrap()
            .expect("must merge delta");
        let (saved_inc, is_active_after) = db
            .save_incremental_account_silent_with_raw(&merged, inc_fc)
            .unwrap();
        assert!(is_active_after, "active account must remain active");
        assert_eq!(saved_inc.account_key, "uid:7001", "account_key must stay stable");
        assert_eq!(db.list_accounts().unwrap().len(), 1, "must NOT split into two accounts");

        let active = db.load_account().unwrap().unwrap();
        assert_eq!(active.account_key, "uid:7001");
        assert_eq!(active.user_info.qp, 777);
        assert_eq!(active.user_info.friend_code, "777,777,777");
        assert!(db.load_raw_packet().unwrap().is_some(), "raw_packet must stay attached");

        // 3. Subsequent full import with userId=7001 + friendCode=777777777 also reuses uid:7001
        let raw_full2 = r#"{
          "cache": {
            "replaced": {
              "userGame": [{"userId": 7001, "name": "无好友码御主", "lv": 141, "friendCode": "777,777,777", "qp": 999}],
              "userSvt": [{"id": "1", "svtId": 100100, "lv": 90}],
              "userSvtCollection": [{"svtId": 100100, "friendship": 2000, "friendshipRank": 4}],
              "userItem": [{"itemId": 6501, "num": 6}]
            }
          }
        }"#;
        let acc_full2 = parse_ac_response(raw_full2, "proxy", "full2").unwrap();
        let saved_full2 = db.save_account_with_raw(&acc_full2, Some(raw_full2)).unwrap();
        assert_eq!(saved_full2.account_key, "uid:7001");
        assert_eq!(db.list_accounts().unwrap().len(), 1);

        // A pre-friend-code snapshot and alternating incomplete imports must not split the account.
        let restored = db.restore_account_snapshot(uid_only_snapshot).unwrap();
        assert_eq!(restored.user_info.friend_code, "777,777,777");
        let uid_only = db.save_account_with_raw(&acc_init, Some(raw_init)).unwrap();
        assert_eq!(uid_only.user_info.friend_code, "777,777,777");
        assert_eq!(uid_only.user_info.qp, 0);
        assert!(db.find_account_by_identity(Some("777777777"), None).unwrap().is_some());
        let fc_only_raw = raw_full2.replace(r#""userId": 7001, "#, "");
        let fc_only = parse_ac_response(&fc_only_raw, "manual", "fc_only").unwrap();
        let saved = db.save_account_with_raw(&fc_only, Some(&fc_only_raw)).unwrap();
        assert_eq!(saved.account_key, "uid:7001");
        assert_eq!(saved.user_info.user_id, "7001");
        assert_eq!(saved.user_info.qp, 999);
        assert!(db.find_account_by_identity(None, Some("7001")).unwrap().is_some());
        assert_eq!(db.list_accounts().unwrap().len(), 1);
        let raw: serde_json::Value =
            serde_json::from_str(&db.load_raw_packet().unwrap().unwrap()).unwrap();
        assert!(raw["cache"]["replaced"]["userGame"][0].get("userId").is_none());

        let mut partial = saved.clone();
        partial.user_info.user_id = "0".into();
        let partial = db.save_incremental_account_with_raw(&partial, inc_fc).unwrap();
        assert_eq!(partial.user_info.user_id, "7001");
        let mut partial = partial;
        partial.user_info.friend_code = "0".into();
        let (partial, _) = db.save_incremental_account_silent_with_raw(&partial, inc_fc).unwrap();
        assert_eq!(partial.user_info.friend_code, "777,777,777");

        // 4. Identity conflict check: second distinct account (uid=8002, fc=888888888) exists;
        //    a corrupted packet mixing uid=7001 with fc=888888888 must be rejected!
        let raw_other = r#"{
          "cache": {
            "replaced": {
              "userGame": [{"userId": 8002, "name": "御主B", "lv": 130, "friendCode": "888,888,888", "qp": 10}],
              "userSvt": [{"id": "2", "svtId": 200100, "lv": 80}],
              "userSvtCollection": [{"svtId": 200100, "friendship": 500, "friendshipRank": 1}],
              "userItem": [{"itemId": 6501, "num": 1}]
            }
          }
        }"#;
        let acc_other = parse_ac_response(raw_other, "proxy", "other").unwrap();
        db.save_account_with_raw(&acc_other, Some(raw_other)).unwrap();
        assert_eq!(db.list_accounts().unwrap().len(), 2);

        assert!(db
            .find_account_by_identity(Some("888888888"), Some("7001"))
            .is_err());

        let mut conflicted = acc_full2.clone();
        conflicted.user_info.friend_code = "888,888,888".to_string();
        assert!(db.save_account_with_raw(&conflicted, None).is_err());

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_v085_r07_legacy_account_hydrates_command_code_engravings_from_raw() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "fgo_bond_v085_r07_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).unwrap();
        let db = Database::open(&tmp_dir.join("test.db")).unwrap();

        let raw_with_cc = r#"{
          "cache": {
            "replaced": {
              "userGame": [{"userId": 9001, "name": "旧版账号", "lv": 150, "friendCode": "900,900,900", "qp": 500}],
              "userSvt": [{"id": "1", "svtId": 800100, "lv": 90}],
              "userSvtCollection": [{"svtId": 800100, "friendship": 1000, "friendshipRank": 3}],
              "userItem": [{"itemId": 6501, "num": 5}],
              "userCommandCode": [{"id": 5001, "commandCodeId": 8400010}],
              "userSvtCommandCode": [{"svtId": 800100, "userCommandCodeIds": [5001, 0, 0, 0, 0]}]
            }
          }
        }"#;
        let mut legacy = parse_ac_response(raw_with_cc, "manual", "v084").unwrap();
        // Simulate v0.8.4 stored payload: schema_version=0, command_codes count kept,
        // but user_cc_id_map, svt_cc_slots, and command_code_engravings did not exist yet!
        legacy.schema_version = 0;
        legacy.user_cc_id_map.clear();
        legacy.svt_cc_slots.clear();
        legacy.command_code_engravings.clear();
        let saved = db.save_account_with_raw(&legacy, Some(raw_with_cc)).unwrap();
        let legacy_snapshot = db.list_account_snapshots().unwrap()[0].id;

        let hydrated = db
            .hydrate_account_from_own_raw_atomic(&saved.account_key)
            .unwrap()
            .unwrap();
        assert_eq!(
            hydrated.schema_version,
            crate::models::CURRENT_ACCOUNT_SCHEMA_VERSION
        );
        assert_eq!(hydrated.user_cc_id_map.get("5001"), Some(&8400010));
        let eng = hydrated
            .command_code_engravings
            .get(&8400010)
            .expect("engravings must be backfilled from raw_packet");
        assert_eq!(eng.len(), 1);
        assert_eq!(eng[0].svt_id, 800100);
        assert_eq!(eng[0].card_index, 0);

        let restored = db.restore_account_snapshot(legacy_snapshot).unwrap();
        assert_eq!(restored.schema_version, crate::models::CURRENT_ACCOUNT_SCHEMA_VERSION);
        assert_eq!(restored.command_code_engravings[&8400010][0].svt_id, 800100);
        assert_eq!(db.load_account().unwrap().unwrap().svt_cc_slots, restored.svt_cc_slots);

        // Recreate an unmigrated account. Another account will be active when the delta arrives.
        db.save_account_with_raw(&legacy, Some(raw_with_cc)).unwrap();
        let raw_no_cc = r#"{
          "cache": {
            "replaced": {
              "userGame": [{"userId": 9002, "name": "无刻印账号", "lv": 120, "friendCode": "900,900,902", "qp": 100}],
              "userSvt": [{"id": "2", "svtId": 100100, "lv": 80}],
              "userSvtCollection": [{"svtId": 100100, "friendship": 500, "friendshipRank": 2}],
              "userItem": [{"itemId": 6501, "num": 1}]
            }
          }
        }"#;
        let mut legacy_empty = parse_ac_response(raw_no_cc, "manual", "v084_empty").unwrap();
        legacy_empty.schema_version = 0;
        let saved_empty = db
            .save_account_with_raw(&legacy_empty, Some(raw_no_cc))
            .unwrap();

        // Background update before the first activation leaves non-empty but incomplete maps.
        let patch = r#"{"cache":{"updated":{
            "userCommandCode":[{"id":5002,"commandCodeId":8400500}],
            "userSvtCommandCode":[{"svtId":100100,"userCommandCodeIds":[0,5002,0,0,0]}]
        }}}"#;
        let (background, active) = db.find_account_by_identity(None, Some("9001")).unwrap().unwrap();
        assert!(!active);
        let delta = crate::parser::merge_ac_incremental(&background, patch, "proxy").unwrap().unwrap();
        assert_eq!(delta.svt_cc_slots.len(), 1);
        let (updated, active) = db.save_incremental_account_silent_with_raw(&delta, patch).unwrap();
        assert!(!active);
        assert_eq!(db.load_account().unwrap().unwrap().account_key, saved_empty.account_key);
        assert_eq!(updated.schema_version, crate::models::CURRENT_ACCOUNT_SCHEMA_VERSION);
        assert_eq!(updated.command_code_engravings.len(), 2);
        assert_eq!(updated.command_code_engravings[&8400010][0].svt_id, 800100);
        assert_eq!(updated.command_code_engravings[&8400500][0].svt_id, 100100);
        assert_eq!(updated.command_codes[&8400010], 1);

        // Truly 0-engraving legacy account also gets schema_version bumped so it is distinguished from unmigrated
        let hydrated_empty = db
            .hydrate_account_from_own_raw_atomic(&saved_empty.account_key)
            .unwrap()
            .unwrap();
        assert_eq!(
            hydrated_empty.schema_version,
            crate::models::CURRENT_ACCOUNT_SCHEMA_VERSION
        );
        assert!(hydrated_empty.command_code_engravings.is_empty());

        // The previous migrator could label a partial payload as v2. Rebuild it once
        // using the merged packet without rewriting that packet or the snapshot.
        db.switch_account(&updated.account_key).unwrap();
        let merged_raw = db.load_raw_packet().unwrap().unwrap();
        let mut partial_v2 = delta;
        partial_v2.schema_version = 2;
        db.save_account_with_raw(&partial_v2, Some(&merged_raw)).unwrap();
        let raw_before = db.load_raw_packet().unwrap();
        let repaired = db
            .hydrate_account_from_own_raw_atomic(&updated.account_key)
            .unwrap()
            .unwrap();
        assert_eq!(repaired.schema_version, crate::models::CURRENT_ACCOUNT_SCHEMA_VERSION);
        assert_eq!(repaired.svt_cc_slots, updated.svt_cc_slots);
        assert_eq!(repaired.user_cc_id_map, updated.user_cc_id_map);
        assert_eq!(repaired.command_code_engravings.len(), 2);
        assert_eq!(db.load_raw_packet().unwrap(), raw_before);
        let mut current = repaired;
        assert!(!crate::parser::hydrate_account_from_raw_packet(&mut current, &merged_raw));

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_has_servant_material_data_probe() {
        use crate::models::{MaterialCostItem, MaterialStageCost};

        let tmp_dir = std::env::temp_dir().join(format!(
            "fgo_db_mat_probe_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        let db = Database::open(&tmp_dir.join("test.db")).unwrap();

        let mk_detail = |id: u32, with_materials: bool| ServantDetail {
            id,
            atk_base: 1000,
            atk_max: 11221,
            hp_base: 1000,
            hp_max: 15150,
            atk_lv90: 11221,
            hp_lv90: 15150,
            atk_lv100: 12283,
            hp_lv100: 16597,
            atk_lv120: 14407,
            hp_lv120: 19490,
            atk_growth: vec![],
            hp_growth: vec![],
            star_absorb: 102,
            star_gen: 10,
            instant_death_chance: 21,
            attribute: "earth".into(),
            gender: "female".into(),
            cards: vec![],
            hits: std::collections::HashMap::new(),
            np_rate: std::collections::HashMap::new(),
            illustrator: "".into(),
            cv: "".into(),
            chara_graphs: vec![],
            forms: vec![],
            skills: vec![],
            noble_phantasms: vec![],
            class_passives: vec![],
            append_passives: vec![],
            skill_materials: if with_materials {
                vec![MaterialStageCost {
                    qp: 200000,
                    items: vec![MaterialCostItem { id: 6001, amount: 5 }],
                }]
            } else {
                vec![]
            },
            append_skill_materials: vec![],
            ascension_materials: vec![],
        };

        // Empty DB -> false
        assert!(!db.has_servant_material_data("rev-empty").unwrap());

        // Legacy pre-v0.9.0 revision lacking material arrays -> false
        db.stage_servant_details("rev-legacy", &[mk_detail(100100, false)])
            .unwrap();
        assert!(!db.has_servant_material_data("rev-legacy").unwrap());

        // Modern revision with 100100 populated -> true (fast PK path)
        db.stage_servant_details("rev-modern", &[mk_detail(100100, true)])
            .unwrap();
        assert!(db.has_servant_material_data("rev-modern").unwrap());

        // Modern revision without 100100 (other servant populated) -> true (fallback scan)
        db.stage_servant_details("rev-subset", &[mk_detail(106500, true)])
            .unwrap();
        assert!(db.has_servant_material_data("rev-subset").unwrap());

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }
}
