use crate::models::{
    BagItemInstance, BondRecord, CeHolding, IdCountLocations, InGameDeck, InGameDeckSlot,
    MasterUserInfo, OwnedServant, ParsedAccount, PresentBoxEntry,
};
use anyhow::{anyhow, Context, Result};
use base64::Engine;
use chrono::Local;
use percent_encoding::percent_decode_str;
use serde_json::Value;
use std::collections::{HashMap, HashSet};

fn val_to_u64(v: Option<&Value>) -> u64 {
    match v {
        Some(Value::Number(n)) => n.as_u64().unwrap_or(0),
        Some(Value::String(s)) => s.trim().parse::<u64>().unwrap_or(0),
        _ => 0,
    }
}

fn val_to_u32(v: Option<&Value>) -> u32 {
    val_to_u64(v) as u32
}

fn val_to_string(v: Option<&Value>) -> String {
    match v {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => n.to_string(),
        _ => String::new(),
    }
}

/// Classify a svtId into Servant, EXP Card (97xxxxx), Fou Card (95xxxxx/96xxxxx), or CE (93/94/98/900xxxx).
fn classify_svt_id(svt_id: u32) -> &'static str {
    if svt_id < 9_000_000 {
        "servant"
    } else if (9_500_000..9_700_000).contains(&svt_id) {
        "fou"
    } else if (9_700_000..9_800_000).contains(&svt_id) {
        "exp"
    } else {
        // 930xxxx, 940xxxx, 980xxxx (EXP/Valentine CE), 90086xxx (CN campaign CE)
        "ce"
    }
}

/// Decode FGO `ac.php` response text: supports direct JSON or URL-encoded Base64 JSON.
pub fn decode_ac_payload(raw: &str) -> Result<Value> {
    let trimmed = raw.trim();
    if trimmed.starts_with('{') {
        if let Ok(v) = serde_json::from_str::<Value>(trimmed) {
            return Ok(v);
        }
    }

    let unquoted = percent_decode_str(trimmed)
        .decode_utf8()
        .context("URL 解码失败")?;
    let cleaned: String = unquoted.chars().filter(|c| !c.is_whitespace()).collect();
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(cleaned.as_bytes())
        .or_else(|_| base64::engine::general_purpose::STANDARD_NO_PAD.decode(cleaned.as_bytes()))
        .context("Base64 解码失败，请确认这是 FGO ac.php 的登录响应文件")?;

    let v: Value = serde_json::from_slice(&bytes).context("JSON 解析失败")?;
    Ok(v)
}

/// Master cost cap by Master level (FGO standard formula up to Lv 170+).
fn estimate_cost_max(lv: u32) -> u32 {
    if lv == 0 {
        return 113;
    }
    if lv >= 100 {
        108 + (lv - 100) / 10
    } else if lv >= 50 {
        78 + (lv - 50) * 3 / 5
    } else {
        27 + lv
    }
}

const TRACKED_INCREMENTAL_TABLES: &[&str] = &[
    "userGame",
    "userSvtCollection",
    "userItem",
    "userQuest",
    "userSvt",
    "userSvtStorage",
    "userSvtAppendPassiveSkill",
    "userSvtAppendPassiveSkillLv",
    "userSvtCoin",
    "userSvtGrand",
    "userCommandCode",
    "userSvtCommandCode",
    "userPresentBox",
];

const APPEND_SKILL_TABLES: &[&str] = &[
    "userSvtAppendPassiveSkillLv",
    "userSvtAppendPassiveSkill",
    "userSvtAppendPassive",
    "userSvtAppend",
    "userSvtPassiveSkill",
];

/// Map FGO append passive skill slot number to 0-based index (0..5 for A1..A5).
/// Real FGO `ac.php` uses 100-based numbers (`100..=104`); `1..=5` is preserved for legacy compatibility.
fn append_slot_index(num: u32) -> Option<usize> {
    if (100..=104).contains(&num) {
        Some((num - 100) as usize)
    } else if (1..=5).contains(&num) {
        Some((num - 1) as usize)
    } else {
        None
    }
}

/// Apply `userSvtCommandCode` rows into `engravings` (per-servant upsert):
/// removes prior engraving entries for any `svtId` present in `rows`, then inserts their new slots.
/// Supports `userCommandCodeIds` (primary FGO key) as well as fallback array keys (`commandCodeIds` / `collectData`),
/// ignoring locked (`-1`) or empty (`0`) card slots.
fn apply_svt_command_code_rows(
    rows: &[Value],
    user_cc_id_map: &HashMap<String, u32>,
    engravings: &mut HashMap<u32, Vec<crate::models::CommandCodeEngraving>>,
) {
    let mut touched_svts: HashSet<u32> = HashSet::new();
    for row in rows {
        let svt_id = val_to_u32(row.get("svtId"));
        if svt_id > 0 {
            touched_svts.insert(svt_id);
        }
    }
    if touched_svts.is_empty() {
        return;
    }

    // Clear previous engravings belonging only to the servants in this update
    engravings.retain(|_, list| {
        list.retain(|e| !touched_svts.contains(&e.svt_id));
        !list.is_empty()
    });

    for row in rows {
        let svt_id = val_to_u32(row.get("svtId"));
        if svt_id == 0 {
            continue;
        }
        let ids_opt = row
            .get("userCommandCodeIds")
            .or_else(|| row.get("commandCodeIds"))
            .or_else(|| row.get("collectData"))
            .and_then(|v| v.as_array());
        if let Some(ids) = ids_opt {
            for (slot_idx, raw_ucc) in ids.iter().enumerate() {
                if slot_idx >= 5 {
                    break;
                }
                if raw_ucc.as_i64().map(|n| n <= 0).unwrap_or(false) {
                    continue;
                }
                let uid = val_to_string(Some(raw_ucc));
                if uid.is_empty() || uid == "0" || uid.starts_with('-') {
                    continue;
                }
                let resolved_ccid = user_cc_id_map.get(&uid).copied().or_else(|| {
                    // Fallback if a dump stores master commandCodeId directly (>= 8_000_000)
                    uid.parse::<u32>().ok().filter(|&n| n >= 8_000_000)
                });
                if let Some(ccid) = resolved_ccid {
                    let list = engravings.entry(ccid).or_default();
                    if !list
                        .iter()
                        .any(|e| e.svt_id == svt_id && e.card_index == slot_idx as u8)
                    {
                        list.push(crate::models::CommandCodeEngraving {
                            svt_id,
                            card_index: slot_idx as u8,
                        });
                    }
                }
            }
        }
    }
}

/// Collect append passive skill levels from `cache.replaced` / `cache.updated` sections.
/// Rows with a valid `userSvtId` are stored only in `append_by_uid` so per-copy levels never
/// leak across multiple copies of the same `svtId`; `svtId`-only rows (such as `unlockNums`
/// or `svtId`-keyed fallbacks) are stored in `append_by_svt`.
fn collect_append_skill_tables(
    sections: &[Option<&Value>],
) -> (HashMap<u32, Vec<u32>>, HashMap<String, Vec<u32>>) {
    let mut append_by_svt: HashMap<u32, Vec<u32>> = HashMap::new();
    let mut append_by_uid: HashMap<String, Vec<u32>> = HashMap::new();

    for section in sections.iter().copied().flatten() {
        for table in APPEND_SKILL_TABLES {
            if let Some(arr) = section.get(*table).and_then(|v| v.as_array()) {
                for row in arr {
                    let sid = val_to_u32(row.get("svtId"));
                    let uid = val_to_string(row.get("userSvtId"));
                    let has_uid = !uid.is_empty() && uid != "0";

                    let mut record_slot = |num: u32, lv: u32| {
                        let Some(idx) = append_slot_index(num) else {
                            return;
                        };
                        if lv == 0 {
                            return;
                        }
                        if has_uid {
                            let v = append_by_uid
                                .entry(uid.clone())
                                .or_insert_with(|| vec![0; 5]);
                            if lv > v[idx] {
                                v[idx] = lv;
                            }
                        } else if sid > 0 {
                            let v = append_by_svt.entry(sid).or_insert_with(|| vec![0; 5]);
                            if lv > v[idx] {
                                v[idx] = lv;
                            }
                        }
                    };

                    // 1) Parallel arrays: appendPassiveSkillNums + appendPassiveSkillLvs
                    if let (Some(nums), Some(lvs)) = (
                        row.get("appendPassiveSkillNums").and_then(|v| v.as_array()),
                        row.get("appendPassiveSkillLvs").and_then(|v| v.as_array()),
                    ) {
                        for (i, num_val) in nums.iter().enumerate() {
                            let num = val_to_u32(Some(num_val));
                            let lv = lvs.get(i).map(|v| val_to_u32(Some(v))).unwrap_or(0);
                            record_slot(num, lv);
                        }
                    }

                    // 2) Unlocked slots array: unlockNums (unlocked implies at least Lv.1)
                    if let Some(unlock_nums) = row.get("unlockNums").and_then(|v| v.as_array()) {
                        for num_val in unlock_nums {
                            let num = val_to_u32(Some(num_val));
                            record_slot(num, 1);
                        }
                    }

                    // 3) Single-row fallback: num + lv / skillLv
                    let num = val_to_u32(row.get("num"));
                    let lv = val_to_u32(row.get("lv").or_else(|| row.get("skillLv")));
                    record_slot(num, lv);
                }
            }
        }
    }

    (append_by_svt, append_by_uid)
}

fn merge_inline_append_skills(item: &Value, append_lvs: &mut Vec<u32>) {
    if append_lvs.len() < 5 {
        append_lvs.resize(5, 0);
    }
    if let Some(arr_lv) = item
        .get("appendPassiveSkillLv")
        .or_else(|| item.get("appendPassiveLvs"))
        .and_then(|v| v.as_array())
    {
        for (i, x) in arr_lv.iter().take(5).enumerate() {
            let lv = val_to_u32(Some(x));
            if lv > append_lvs[i] {
                append_lvs[i] = lv;
            }
        }
    }
    if let Some(arr_obj) = item
        .get("appendPassiveSkill")
        .or_else(|| item.get("appendPassive"))
        .and_then(|v| v.as_array())
    {
        for (i, obj) in arr_obj.iter().take(5).enumerate() {
            let num = val_to_u32(obj.get("num"));
            let lv = val_to_u32(obj.get("lv"));
            let idx = append_slot_index(num).unwrap_or(i);
            if idx < 5 && lv > append_lvs[idx] {
                append_lvs[idx] = lv;
            }
        }
    }
    for (i, k) in [
        "appendSkillLv1",
        "appendSkillLv2",
        "appendSkillLv3",
        "appendSkillLv4",
        "appendSkillLv5",
    ]
    .iter()
    .enumerate()
    {
        let lv = val_to_u32(item.get(*k));
        if lv > append_lvs[i] {
            append_lvs[i] = lv;
        }
    }
}

fn apply_append_maps_to_lvs(
    svt_id: u32,
    uid: &str,
    append_lvs: &mut Vec<u32>,
    append_by_svt: &HashMap<u32, Vec<u32>>,
    append_by_uid: &HashMap<String, Vec<u32>>,
) {
    if append_lvs.len() < 5 {
        append_lvs.resize(5, 0);
    }
    if let Some(by_svt) = append_by_svt.get(&svt_id) {
        for (i, &lv) in by_svt.iter().take(5).enumerate() {
            if lv > append_lvs[i] {
                append_lvs[i] = lv;
            }
        }
    }
    if !uid.is_empty() {
        if let Some(by_uid) = append_by_uid.get(uid) {
            for (i, &lv) in by_uid.iter().take(5).enumerate() {
                if lv > append_lvs[i] {
                    append_lvs[i] = lv;
                }
            }
        }
    }
}

fn update_ce_best_stats(entry: &mut CeHolding, lv: u32, limit_count: u32, atk: u32, hp: u32) {
    let is_better_copy = (lv > entry.best_lv)
        || (lv == entry.best_lv && limit_count > entry.best_limit_count)
        || (lv == entry.best_lv
            && limit_count == entry.best_limit_count
            && atk + hp > entry.best_atk + entry.best_hp);
    if is_better_copy {
        entry.best_lv = lv;
        entry.best_limit_count = limit_count;
        entry.best_atk = atk;
        entry.best_hp = hp;
    }
}

fn extract_deleted_uid(row: &Value) -> String {
    match row {
        Value::Object(map) => {
            let from_id = val_to_string(map.get("id"));
            if !from_id.is_empty() && from_id != "0" {
                from_id
            } else {
                val_to_string(map.get("userSvtId"))
            }
        }
        Value::String(s) => s.trim().to_string(),
        Value::Number(n) => n.to_string(),
        _ => String::new(),
    }
}

fn extract_present_row_id(row: &Value) -> String {
    match row {
        Value::Object(map) => {
            for key in ["id", "presentId", "userPresentId"] {
                let s = val_to_string(map.get(key));
                if !s.is_empty() && s != "0" {
                    return s;
                }
            }
            String::new()
        }
        Value::String(s) => s.trim().to_string(),
        Value::Number(n) => n.to_string(),
        _ => String::new(),
    }
}

fn upsert_present_box_entries(
    arr: &[Value],
    entries: &mut HashMap<String, PresentBoxEntry>,
) {
    for (idx, pb) in arr.iter().enumerate() {
        let gift_type = val_to_u32(pb.get("giftType"));
        let object_id = val_to_u32(pb.get("objectId"));
        let num = val_to_u32(pb.get("num")).max(1);
        if object_id == 0 {
            continue;
        }
        let pid = extract_present_row_id(pb);
        let key = if !pid.is_empty() {
            pid
        } else {
            format!("anon_pb:{}:{}:{}", gift_type, object_id, idx)
        };
        entries.insert(
            key,
            PresentBoxEntry {
                gift_type,
                object_id,
                num,
            },
        );
    }
}

fn apply_present_box_entries(
    entries: &HashMap<String, PresentBoxEntry>,
    present_box_servants: &mut HashMap<u32, u32>,
    exp_map: &mut HashMap<u32, IdCountLocations>,
    fou_map: &mut HashMap<u32, IdCountLocations>,
    ce_holdings_map: &mut HashMap<u32, CeHolding>,
    item_map: &mut HashMap<u32, IdCountLocations>,
) {
    for pb in entries.values() {
        if pb.object_id == 0 {
            continue;
        }
        if pb.gift_type == 1 {
            match classify_svt_id(pb.object_id) {
                "servant" => {
                    *present_box_servants.entry(pb.object_id).or_insert(0) += pb.num;
                }
                "exp" => {
                    let entry = exp_map.entry(pb.object_id).or_insert_with(|| IdCountLocations {
                        id: pb.object_id,
                        ..Default::default()
                    });
                    entry.present_box += pb.num;
                }
                "fou" => {
                    let entry = fou_map.entry(pb.object_id).or_insert_with(|| IdCountLocations {
                        id: pb.object_id,
                        ..Default::default()
                    });
                    entry.present_box += pb.num;
                }
                _ => {
                    let entry = ce_holdings_map
                        .entry(pb.object_id)
                        .or_insert_with(|| CeHolding {
                            ce_id: pb.object_id,
                            ..Default::default()
                        });
                    entry.present_box += pb.num;
                }
            }
        } else if pb.gift_type == 2 {
            let entry = item_map.entry(pb.object_id).or_insert_with(|| IdCountLocations {
                id: pb.object_id,
                ..Default::default()
            });
            entry.present_box += pb.num;
        }
    }
}

fn rebuild_bag_summaries(
    bag_instances: &HashMap<String, BagItemInstance>,
) -> (
    HashSet<u32>,
    HashMap<u32, CeHolding>,
    HashMap<u32, IdCountLocations>,
    HashMap<u32, IdCountLocations>,
) {
    let mut owned_ce_set: HashSet<u32> = HashSet::new();
    let mut ce_holdings_map: HashMap<u32, CeHolding> = HashMap::new();
    let mut exp_map: HashMap<u32, IdCountLocations> = HashMap::new();
    let mut fou_map: HashMap<u32, IdCountLocations> = HashMap::new();

    for inst in bag_instances.values() {
        if inst.svt_id == 0 {
            continue;
        }
        match inst.kind.as_str() {
            "exp" => {
                let entry = exp_map.entry(inst.svt_id).or_insert_with(|| IdCountLocations {
                    id: inst.svt_id,
                    ..Default::default()
                });
                if inst.in_storage {
                    entry.storage += 1;
                } else {
                    entry.warehouse += 1;
                }
            }
            "fou" => {
                let entry = fou_map.entry(inst.svt_id).or_insert_with(|| IdCountLocations {
                    id: inst.svt_id,
                    ..Default::default()
                });
                if inst.in_storage {
                    entry.storage += 1;
                } else {
                    entry.warehouse += 1;
                }
            }
            _ => {
                owned_ce_set.insert(inst.svt_id);
                let is_mlb = inst.limit_count >= 4;
                let entry = ce_holdings_map
                    .entry(inst.svt_id)
                    .or_insert_with(|| CeHolding {
                        ce_id: inst.svt_id,
                        ..Default::default()
                    });
                update_ce_best_stats(entry, inst.lv, inst.limit_count, inst.atk, inst.hp);
                if inst.in_storage {
                    entry.storage_total += 1;
                    if is_mlb {
                        entry.storage_mlb += 1;
                    } else {
                        entry.storage_loose += 1;
                    }
                    if inst.is_lock {
                        entry.storage_locked += 1;
                    }
                } else {
                    entry.warehouse_total += 1;
                    if is_mlb {
                        entry.warehouse_mlb += 1;
                    } else {
                        entry.warehouse_loose += 1;
                    }
                    if inst.is_lock {
                        entry.warehouse_locked += 1;
                    }
                }
            }
        }
    }

    (owned_ce_set, ce_holdings_map, exp_map, fou_map)
}

fn normalize_digits(s: &str) -> String {
    s.chars().filter(|c| c.is_ascii_digit()).collect()
}

pub fn parse_ac_response(raw: &str, source_type: &str, source_label: &str) -> Result<ParsedAccount> {
    let root = decode_ac_payload(raw)?;
    let cache = root.get("cache");
    let replaced = cache
        .and_then(|c| c.get("replaced"))
        .ok_or_else(|| {
            anyhow!("抓包中未找到 cache.replaced 字段，请确保抓取的是登录接口（nid=login）的响应")
        })?;
    let updated = cache.and_then(|c| c.get("updated"));

    // 1. Strict completeness check: require userGame (non-empty with name or lv>0),
    // userSvtCollection (non-empty array), userSvt (array), and userItem (array)
    // so partial/incremental packets cannot overwrite a complete local account snapshot.
    let ug_arr = replaced
        .get("userGame")
        .and_then(|v| v.as_array())
        .filter(|a| !a.is_empty())
        .ok_or_else(|| {
            anyhow!("抓包缺少完整的 userGame 御主信息（非完整登录全量包），已拒绝覆盖本地数据")
        })?;
    let ug = &ug_arr[0];
    let raw_name = val_to_string(ug.get("name"));
    let raw_lv = val_to_u32(ug.get("lv"));
    if raw_name.trim().is_empty() && raw_lv == 0 {
        return Err(anyhow!(
            "userGame 缺少有效的御主名与等级（非完整登录包），已拒绝覆盖本地数据"
        ));
    }

    if !replaced
        .get("userSvt")
        .and_then(|v| v.as_array())
        .is_some()
    {
        return Err(anyhow!(
            "抓包缺少 userSvt 仓库表（非完整登录全量包），已拒绝覆盖本地数据"
        ));
    }

    if !replaced
        .get("userItem")
        .and_then(|v| v.as_array())
        .is_some()
    {
        return Err(anyhow!(
            "抓包缺少 userItem 道具材料表（非完整登录全量包），已拒绝覆盖本地数据"
        ));
    }

    let cost_from_data = val_to_u32(ug.get("costMax"));
    let user_info = MasterUserInfo {
        name: if raw_name.trim().is_empty() {
            "御主".to_string()
        } else {
            raw_name
        },
        lv: raw_lv,
        cost_max: if cost_from_data > 0 {
            cost_from_data
        } else {
            estimate_cost_max(raw_lv)
        },
        friend_code: val_to_string(ug.get("friendCode")),
        user_id: val_to_string(ug.get("userId")),
        qp: val_to_u64(ug.get("qp")),
        stone: val_to_u32(ug.get("stone")),
        free_stone: val_to_u32(ug.get("freeStone")),
        charge_stone: val_to_u32(ug.get("chargeStone")),
        mana: val_to_u32(ug.get("mana")),
        rare_pri: val_to_u32(ug.get("rarePri")),
    };

    // 2. Bond records from userSvtCollection
    let mut bond_records: HashMap<u32, BondRecord> = HashMap::new();
    if let Some(arr) = replaced.get("userSvtCollection").and_then(|v| v.as_array()) {
        for item in arr {
            let svt_id = val_to_u32(item.get("svtId"));
            if svt_id == 0 {
                continue;
            }
            let costume_ids = item
                .get("costumeIds")
                .and_then(|v| v.as_array())
                .map(|a| {
                    a.iter()
                        .map(|x| val_to_u32(Some(x)))
                        .filter(|&x| x > 0)
                        .collect()
                })
                .unwrap_or_default();

            bond_records.insert(
                svt_id,
                BondRecord {
                    svt_id,
                    friendship: val_to_u64(item.get("friendship")),
                    friendship_rank: val_to_u32(item.get("friendshipRank")),
                    friendship_exceed_count: val_to_u32(item.get("friendshipExceedCount")),
                    max_lv: val_to_u32(item.get("maxLv")),
                    costume_ids,
                },
            );
        }
    }

    // 2.5 Append Passive Skill levels from real FGO tables and legacy/fallback schema variants.
    let (append_by_svt, append_by_uid) = collect_append_skill_tables(&[Some(replaced), updated]);

    // 3. Owned servants, CEs, EXP cards, Fous from userSvt + userSvtStorage
    let mut user_svt_id_map: HashMap<String, u32> = HashMap::new();
    let mut user_ce_mlb_map: HashMap<String, bool> = HashMap::new();
    let mut owned_servants: Vec<OwnedServant> = Vec::new();
    let mut bag_instances: HashMap<String, BagItemInstance> = HashMap::new();
    let mut anon_bag_seq: usize = 0;

    for (table_name, in_storage) in [("userSvt", false), ("userSvtStorage", true)] {
        if let Some(arr) = replaced.get(table_name).and_then(|v| v.as_array()) {
            for item in arr {
                let uid = val_to_string(item.get("id"));
                let svt_id = val_to_u32(item.get("svtId"));
                if svt_id == 0 {
                    continue;
                }
                if !uid.is_empty() {
                    user_svt_id_map.insert(uid.clone(), svt_id);
                }

                let kind = classify_svt_id(svt_id);
                match kind {
                    "servant" => {
                        let mut append_lvs = vec![0; 5];
                        apply_append_maps_to_lvs(
                            svt_id,
                            &uid,
                            &mut append_lvs,
                            &append_by_svt,
                            &append_by_uid,
                        );
                        merge_inline_append_skills(item, &mut append_lvs);

                        owned_servants.push(OwnedServant {
                            user_svt_id: uid,
                            svt_id,
                            lv: val_to_u32(item.get("lv")),
                            limit_count: val_to_u32(item.get("limitCount")),
                            exceed_count: val_to_u32(item.get("exceedCount")),
                            skill_lv1: val_to_u32(item.get("skillLv1")).max(1),
                            skill_lv2: val_to_u32(item.get("skillLv2")).max(1),
                            skill_lv3: val_to_u32(item.get("skillLv3")).max(1),
                            append_skill_lvs: append_lvs,
                            np_lv: val_to_u32(item.get("treasureDeviceLv1")).max(1),
                            in_storage,
                        });
                    }
                    "exp" | "fou" | _ => {
                        let lv = val_to_u32(item.get("lv")).max(1);
                        let limit_count = val_to_u32(item.get("limitCount"));
                        let atk = val_to_u32(item.get("atk"));
                        let hp = val_to_u32(item.get("hp"));
                        let is_lock = val_to_u32(item.get("isLock")) != 0;
                        if kind == "ce" && !uid.is_empty() {
                            user_ce_mlb_map.insert(uid.clone(), limit_count >= 4);
                        }
                        let inst_key = if !uid.is_empty() && uid != "0" {
                            uid
                        } else {
                            anon_bag_seq += 1;
                            format!("anon:{}:{}:{}", table_name, svt_id, anon_bag_seq)
                        };
                        bag_instances.insert(
                            inst_key,
                            BagItemInstance {
                                svt_id,
                                kind: kind.to_string(),
                                in_storage,
                                lv,
                                limit_count,
                                atk,
                                hp,
                                is_lock,
                            },
                        );
                    }
                }
            }
        }
    }

    let (owned_ce_set, mut ce_holdings_map, mut exp_map, mut fou_map) =
        rebuild_bag_summaries(&bag_instances);

    // 4. Items from userItem
    let mut item_map: HashMap<u32, IdCountLocations> = HashMap::new();
    if let Some(arr) = replaced.get("userItem").and_then(|v| v.as_array()) {
        for it in arr {
            let item_id = val_to_u32(it.get("itemId"));
            let num = val_to_u32(it.get("num"));
            if item_id == 0 {
                continue;
            }
            let entry = item_map.entry(item_id).or_insert_with(|| IdCountLocations {
                id: item_id,
                ..Default::default()
            });
            entry.warehouse += num;
        }
    }

    // 5. Present Box (userPresentBox) — tracked strictly by present ID in its own dedicated bucket!
    let mut present_box_entries: HashMap<String, PresentBoxEntry> = HashMap::new();
    let mut present_box_servants: HashMap<u32, u32> = HashMap::new();
    if let Some(arr) = replaced.get("userPresentBox").and_then(|v| v.as_array()) {
        upsert_present_box_entries(arr, &mut present_box_entries);
        apply_present_box_entries(
            &present_box_entries,
            &mut present_box_servants,
            &mut exp_map,
            &mut fou_map,
            &mut ce_holdings_map,
            &mut item_map,
        );
    }

    // 6. Servant Coins (userSvtCoin) & Command Codes (userCommandCode)
    let mut servant_coins: HashMap<u32, u32> = HashMap::new();
    if let Some(arr) = replaced.get("userSvtCoin").and_then(|v| v.as_array()) {
        for c in arr {
            let sid = val_to_u32(c.get("svtId"));
            let num = val_to_u32(c.get("num"));
            if sid > 0 && num > 0 {
                servant_coins.insert(sid, num);
            }
        }
    }

    let mut command_codes: HashMap<u32, u32> = HashMap::new();
    let mut user_cc_id_map: HashMap<String, u32> = HashMap::new();
    if let Some(arr) = replaced.get("userCommandCode").and_then(|v| v.as_array()) {
        for cc in arr {
            let ccid = val_to_u32(cc.get("commandCodeId"));
            if ccid > 0 {
                *command_codes.entry(ccid).or_insert(0) += 1;
                let uid = val_to_string(cc.get("id"));
                if !uid.is_empty() && uid != "0" {
                    user_cc_id_map.insert(uid, ccid);
                }
            }
        }
    }

    let mut command_code_engravings: HashMap<u32, Vec<crate::models::CommandCodeEngraving>> =
        HashMap::new();
    if let Some(arr) = replaced.get("userSvtCommandCode").and_then(|v| v.as_array()) {
        apply_svt_command_code_rows(arr, &user_cc_id_map, &mut command_code_engravings);
    }

    // 7. In-game decks from userDeck (kept strictly separate from custom teams)
    let mut in_game_decks: Vec<InGameDeck> = Vec::new();
    if let Some(arr) = replaced.get("userDeck").and_then(|v| v.as_array()) {
        for deck in arr {
            let deck_no = val_to_u32(deck.get("deckNo"));
            let name = val_to_string(deck.get("name"));
            let mut slots = Vec::new();
            if let Some(svts) = deck
                .get("deckInfo")
                .and_then(|di| di.get("svts"))
                .and_then(|s| s.as_array())
            {
                for (idx, slot) in svts.iter().enumerate() {
                    let is_follower = val_to_u32(slot.get("isFollowerSvt")) != 0;
                    let usvt_id = val_to_string(slot.get("userSvtId"));
                    let svt_id = if is_follower || usvt_id == "0" || usvt_id.is_empty() {
                        None
                    } else {
                        user_svt_id_map.get(&usvt_id).copied()
                    };
                    let ce_uid = slot
                        .get("userSvtEquipIds")
                        .and_then(|a| a.as_array())
                        .and_then(|a| a.first())
                        .map(|x| val_to_string(Some(x)))
                        .filter(|eid| eid != "0" && !eid.is_empty());
                    let ce_svt_id = ce_uid
                        .as_ref()
                        .and_then(|eid| user_svt_id_map.get(eid).copied());
                    let ce_is_mlb = ce_uid
                        .as_ref()
                        .and_then(|eid| user_ce_mlb_map.get(eid).copied());
                    slots.push(InGameDeckSlot {
                        position: idx,
                        svt_id,
                        ce_svt_id,
                        ce_is_mlb,
                        is_support: is_follower,
                    });
                }
            }
            in_game_decks.push(InGameDeck {
                deck_no,
                name: if name.is_empty() {
                    format!("编队 {}", deck_no)
                } else {
                    name
                },
                slots,
            });
        }
        in_game_decks.sort_by_key(|d| d.deck_no);
    }

    // 8. Grand servants from userSvtGrand
    let mut grand_svt_set: HashSet<u32> = HashSet::new();
    if let Some(arr) = replaced.get("userSvtGrand").and_then(|v| v.as_array()) {
        for g in arr {
            let sid = val_to_u32(g.get("svtId"));
            if sid > 0 {
                grand_svt_set.insert(sid);
            }
        }
    }
    let mut grand_svt_ids: Vec<u32> = grand_svt_set.into_iter().collect();
    grand_svt_ids.sort_unstable();

    // 9. Cleared quests from userQuest
    let mut cleared_quest_set: HashSet<u32> = HashSet::new();
    if let Some(arr) = replaced.get("userQuest").and_then(|v| v.as_array()) {
        for q in arr {
            let qid = val_to_u32(q.get("questId"));
            let clear_num = val_to_u32(q.get("clearNum"));
            if qid > 0 && clear_num > 0 {
                cleared_quest_set.insert(qid);
            }
        }
    }
    let mut cleared_quest_ids: Vec<u32> = cleared_quest_set.into_iter().collect();
    cleared_quest_ids.sort_unstable();

    if owned_servants.is_empty() || bond_records.is_empty() {
        return Err(anyhow!(
            "该响应不包含完整从者与图鉴数据（非 toplogin/login 全量包），已自动跳过"
        ));
    }

    let mut owned_ce_ids: Vec<u32> = owned_ce_set.into_iter().collect();
    owned_ce_ids.sort_unstable();

    let mut ce_holdings: Vec<CeHolding> = ce_holdings_map.into_values().collect();
    ce_holdings.sort_by_key(|c| c.ce_id);

    let mut exp_cards: Vec<IdCountLocations> = exp_map.into_values().collect();
    exp_cards.sort_by_key(|x| x.id);

    let mut fou_cards: Vec<IdCountLocations> = fou_map.into_values().collect();
    fou_cards.sort_by_key(|x| x.id);

    let mut items: Vec<IdCountLocations> = item_map.into_values().collect();
    items.sort_by_key(|x| x.id);

    Ok(ParsedAccount {
        account_key: String::new(),
        user_info,
        owned_servants,
        bond_records,
        in_game_decks,
        owned_ce_ids,
        grand_svt_ids,
        cleared_quest_ids,
        ce_holdings,
        exp_cards,
        fou_cards,
        present_box_servants,
        items,
        servant_coins,
        command_codes,
        command_code_engravings,
        user_cc_id_map,
        bag_instances,
        present_box_entries,
        has_full_inventory: true,
        imported_at: Local::now().format("%Y-%m-%d %H:%M:%S").to_string(),
        source_type: source_type.to_string(),
        source_label: source_label.to_string(),
    })
}

const OWNER_IDENTITY_TABLES: &[&str] = &[
    "userGame",
    "userSvt",
    "userSvtCollection",
    "userSvtStorage",
    "userItem",
    "userPresentBox",
    "userDeck",
    "userCommandCode",
];

fn extract_hints_from_cache(cache: &Value) -> (Option<String>, Option<String>) {
    let mut friend_code: Option<String> = None;
    let mut user_id: Option<String> = None;
    let sections = [
        cache.get("replaced"),
        cache.get("updated"),
        cache.get("deleted"),
    ];

    // 1. Prefer `userGame` (carries both `friendCode` and `userId`)
    for section in sections.iter().flatten() {
        if let Some(ug) = section
            .get("userGame")
            .and_then(|v| v.as_array())
            .and_then(|a| a.first())
        {
            if friend_code.is_none() {
                let fc = normalize_digits(&val_to_string(ug.get("friendCode")));
                if !fc.is_empty() {
                    friend_code = Some(fc);
                }
            }
            if user_id.is_none() {
                let uid = val_to_string(ug.get("userId"));
                let uid_trim = uid.trim();
                if !uid_trim.is_empty() && uid_trim != "0" {
                    user_id = Some(uid_trim.to_string());
                }
            }
        }
    }

    // 2. Fallback: scan owner-scoped FGO user tables (`userSvt`, `userItem`, `userPresentBox`, etc.)
    //    so partial deltas without `userGame` still route strictly to the exact owner account!
    if user_id.is_none() {
        'outer: for section in sections.iter().flatten() {
            for table in OWNER_IDENTITY_TABLES.iter().skip(1) {
                if let Some(arr) = section.get(*table).and_then(|v| v.as_array()) {
                    for item in arr.iter().take(3) {
                        let uid = val_to_string(item.get("userId"));
                        let uid_trim = uid.trim();
                        if !uid_trim.is_empty() && uid_trim != "0" {
                            user_id = Some(uid_trim.to_string());
                            break 'outer;
                        }
                    }
                }
            }
        }
    }

    (friend_code, user_id)
}

/// Extract `(friend_code_digits, user_id)` hints from an incremental `ac.php` response
/// (`userGame` + owner-scoped tables like `userSvt`/`userItem`/`userPresentBox`)
/// so multi-account concurrent proxy sync routes deltas strictly to the matching stored account.
pub fn extract_incremental_account_hints(raw: &str) -> Result<(Option<String>, Option<String>)> {
    let root = decode_ac_payload(raw)?;
    let Some(cache) = root.get("cache") else {
        return Ok((None, None));
    };
    Ok(extract_hints_from_cache(cache))
}

/// Merge an incremental FGO `ac.php` response (`cache.updated` / `cache.replaced` / `cache.deleted`)
/// onto an existing `ParsedAccount` snapshot.
/// Returns `Ok(None)` when none of the tracked user tables contain relevant changes (including
/// explicit empty `cache.replaced.userPresentBox: []`) or when the packet belongs to another account.
pub fn merge_ac_incremental(
    existing: &ParsedAccount,
    raw: &str,
    source_label: &str,
) -> Result<Option<ParsedAccount>> {
    let root = decode_ac_payload(raw)?;
    let Some(cache) = root.get("cache") else {
        return Ok(None);
    };
    let replaced = cache.get("replaced");
    let updated = cache.get("updated");
    let deleted = cache.get("deleted");

    let has_explicit_present_box_replace = replaced
        .and_then(|r| r.get("userPresentBox"))
        .and_then(|v| v.as_array())
        .is_some();

    let has_tracked_change = has_explicit_present_box_replace
        || [replaced, updated, deleted]
            .into_iter()
            .flatten()
            .any(|section| {
                TRACKED_INCREMENTAL_TABLES.iter().any(|table| {
                    section
                        .get(*table)
                        .and_then(|v| v.as_array())
                        .map(|a| !a.is_empty())
                        .unwrap_or(false)
                })
            });

    if !has_tracked_change {
        return Ok(None);
    }

    // Cross-account guard: reject incremental packets whose `userGame` OR any owner-scoped table
    // (`userSvt`/`userItem`/`userPresentBox`/etc.) identifies a different account.
    let existing_fc = normalize_digits(&existing.user_info.friend_code);
    let existing_uid = existing.user_info.user_id.trim();
    let (hint_fc, hint_uid) = extract_hints_from_cache(cache);
    if let Some(inc_fc) = hint_fc.as_deref() {
        if !existing_fc.is_empty() && !inc_fc.is_empty() && existing_fc != inc_fc {
            return Ok(None);
        }
    }
    if let Some(inc_uid) = hint_uid.as_deref() {
        if !existing_uid.is_empty() && !inc_uid.is_empty() && inc_uid != "0" && existing_uid != inc_uid {
            return Ok(None);
        }
    }

    let mut merged = existing.clone();

    // 1. userGame (replaced -> updated): overwrite only fields present and non-null
    for section in [replaced, updated].into_iter().flatten() {
        if let Some(arr) = section.get("userGame").and_then(|v| v.as_array()) {
            if let Some(ug) = arr.first() {
                let raw_name = val_to_string(ug.get("name"));
                if !raw_name.trim().is_empty() {
                    merged.user_info.name = raw_name;
                }
                let raw_fc = val_to_string(ug.get("friendCode"));
                if !raw_fc.trim().is_empty() {
                    merged.user_info.friend_code = raw_fc;
                }
                let raw_uid = val_to_string(ug.get("userId"));
                if !raw_uid.trim().is_empty() && raw_uid.trim() != "0" {
                    merged.user_info.user_id = raw_uid;
                }
                if let Some(v) = ug.get("lv").filter(|v| !v.is_null()) {
                    merged.user_info.lv = val_to_u32(Some(v));
                }
                if let Some(v) = ug.get("costMax").filter(|v| !v.is_null()) {
                    let cm = val_to_u32(Some(v));
                    if cm > 0 {
                        merged.user_info.cost_max = cm;
                    }
                }
                if let Some(v) = ug.get("qp").filter(|v| !v.is_null()) {
                    merged.user_info.qp = val_to_u64(Some(v));
                }
                if let Some(v) = ug.get("stone").filter(|v| !v.is_null()) {
                    merged.user_info.stone = val_to_u32(Some(v));
                }
                if let Some(v) = ug.get("freeStone").filter(|v| !v.is_null()) {
                    merged.user_info.free_stone = val_to_u32(Some(v));
                }
                if let Some(v) = ug.get("chargeStone").filter(|v| !v.is_null()) {
                    merged.user_info.charge_stone = val_to_u32(Some(v));
                }
                if let Some(v) = ug.get("mana").filter(|v| !v.is_null()) {
                    merged.user_info.mana = val_to_u32(Some(v));
                }
                if let Some(v) = ug.get("rarePri").filter(|v| !v.is_null()) {
                    merged.user_info.rare_pri = val_to_u32(Some(v));
                }
            }
        }
    }

    // 2. userSvtCollection -> bond_records (preserve existing costume_ids if omitted)
    for section in [replaced, updated].into_iter().flatten() {
        if let Some(arr) = section.get("userSvtCollection").and_then(|v| v.as_array()) {
            for item in arr {
                let svt_id = val_to_u32(item.get("svtId"));
                if svt_id == 0 {
                    continue;
                }
                let incoming_costumes = item
                    .get("costumeIds")
                    .and_then(|v| v.as_array())
                    .map(|a| {
                        a.iter()
                            .map(|x| val_to_u32(Some(x)))
                            .filter(|&x| x > 0)
                            .collect::<Vec<u32>>()
                    });

                if let Some(rec) = merged.bond_records.get_mut(&svt_id) {
                    if let Some(v) = item.get("friendship").filter(|v| !v.is_null()) {
                        rec.friendship = val_to_u64(Some(v));
                    }
                    if let Some(v) = item.get("friendshipRank").filter(|v| !v.is_null()) {
                        rec.friendship_rank = val_to_u32(Some(v));
                    }
                    if let Some(v) = item.get("friendshipExceedCount").filter(|v| !v.is_null()) {
                        rec.friendship_exceed_count = val_to_u32(Some(v));
                    }
                    if let Some(v) = item.get("maxLv").filter(|v| !v.is_null()) {
                        rec.max_lv = val_to_u32(Some(v));
                    }
                    if let Some(costumes) = incoming_costumes {
                        rec.costume_ids = costumes;
                    }
                } else {
                    merged.bond_records.insert(
                        svt_id,
                        BondRecord {
                            svt_id,
                            friendship: val_to_u64(item.get("friendship")),
                            friendship_rank: val_to_u32(item.get("friendshipRank")),
                            friendship_exceed_count: val_to_u32(item.get("friendshipExceedCount")),
                            max_lv: val_to_u32(item.get("maxLv")),
                            costume_ids: incoming_costumes.unwrap_or_default(),
                        },
                    );
                }
            }
        }
    }

    // 3. userItem -> items (warehouse = num, preserving storage & present_box)
    let mut item_map: HashMap<u32, IdCountLocations> = merged
        .items
        .into_iter()
        .map(|entry| (entry.id, entry))
        .collect();
    if let Some(arr) = deleted
        .and_then(|d| d.get("userItem"))
        .and_then(|v| v.as_array())
    {
        for it in arr {
            let item_id = val_to_u32(it.get("itemId"));
            if item_id > 0 {
                if let Some(entry) = item_map.get_mut(&item_id) {
                    entry.warehouse = 0;
                }
            }
        }
    }
    for section in [replaced, updated].into_iter().flatten() {
        if let Some(arr) = section.get("userItem").and_then(|v| v.as_array()) {
            for it in arr {
                let item_id = val_to_u32(it.get("itemId"));
                if item_id == 0 {
                    continue;
                }
                let num = val_to_u32(it.get("num"));
                let entry = item_map.entry(item_id).or_insert_with(|| IdCountLocations {
                    id: item_id,
                    ..Default::default()
                });
                entry.warehouse = num;
            }
        }
    }

    // 4. userQuest -> cleared_quest_ids (clearNum > 0, sorted & deduped)
    let mut cleared_quest_set: HashSet<u32> = merged.cleared_quest_ids.into_iter().collect();
    for section in [replaced, updated].into_iter().flatten() {
        if let Some(arr) = section.get("userQuest").and_then(|v| v.as_array()) {
            for q in arr {
                let qid = val_to_u32(q.get("questId"));
                let clear_num = val_to_u32(q.get("clearNum"));
                if qid > 0 && clear_num > 0 {
                    cleared_quest_set.insert(qid);
                }
            }
        }
    }
    let mut cleared_quest_ids: Vec<u32> = cleared_quest_set.into_iter().collect();
    cleared_quest_ids.sort_unstable();
    merged.cleared_quest_ids = cleared_quest_ids;

    // 5. userSvtCoin -> servant_coins (upsert svtId -> num, remove if num == 0)
    if let Some(arr) = deleted
        .and_then(|d| d.get("userSvtCoin"))
        .and_then(|v| v.as_array())
    {
        for c in arr {
            let sid = val_to_u32(c.get("svtId"));
            if sid > 0 {
                merged.servant_coins.remove(&sid);
            }
        }
    }
    for section in [replaced, updated].into_iter().flatten() {
        if let Some(arr) = section.get("userSvtCoin").and_then(|v| v.as_array()) {
            for c in arr {
                let sid = val_to_u32(c.get("svtId"));
                if sid == 0 {
                    continue;
                }
                let num = val_to_u32(c.get("num"));
                if num == 0 {
                    merged.servant_coins.remove(&sid);
                } else {
                    merged.servant_coins.insert(sid, num);
                }
            }
        }
    }

    // 6. userSvtGrand -> grand_svt_ids (replaced replaces; updated adds; sorted & deduped)
    let mut grand_svt_set: HashSet<u32> = if let Some(arr) = replaced
        .and_then(|r| r.get("userSvtGrand"))
        .and_then(|v| v.as_array())
    {
        arr.iter()
            .map(|g| val_to_u32(g.get("svtId")))
            .filter(|&sid| sid > 0)
            .collect()
    } else {
        merged.grand_svt_ids.into_iter().collect()
    };
    if let Some(arr) = deleted
        .and_then(|d| d.get("userSvtGrand"))
        .and_then(|v| v.as_array())
    {
        for g in arr {
            let sid = val_to_u32(g.get("svtId"));
            if sid > 0 {
                grand_svt_set.remove(&sid);
            }
        }
    }
    if let Some(arr) = updated
        .and_then(|u| u.get("userSvtGrand"))
        .and_then(|v| v.as_array())
    {
        for g in arr {
            let sid = val_to_u32(g.get("svtId"));
            if sid > 0 {
                grand_svt_set.insert(sid);
            }
        }
    }
    let mut grand_svt_ids: Vec<u32> = grand_svt_set.into_iter().collect();
    grand_svt_ids.sort_unstable();
    merged.grand_svt_ids = grand_svt_ids;

    // 7. Collect append skill updates before processing userSvt / userSvtStorage
    let (append_by_svt, append_by_uid) = collect_append_skill_tables(&[replaced, updated]);

    // Preserve existing append_skill_lvs by user_svt_id in case a servant moves between
    // warehouse and second archive (`deleted.userSvt` + `updated.userSvtStorage`) in one packet.
    let preserved_append_by_uid: HashMap<String, Vec<u32>> = merged
        .owned_servants
        .iter()
        .filter(|s| !s.user_svt_id.is_empty())
        .map(|s| (s.user_svt_id.clone(), s.append_skill_lvs.clone()))
        .collect();

    // 8. deleted.userSvt / deleted.userSvtStorage -> remove matching servants AND bag instances (R03)
    let has_authoritative_bag = !merged.bag_instances.is_empty()
        || (merged.ce_holdings.is_empty()
            && merged.exp_cards.is_empty()
            && merged.fou_cards.is_empty());

    if let Some(del_sec) = deleted {
        let mut deleted_uids: HashSet<String> = HashSet::new();
        for table_name in ["userSvt", "userSvtStorage"] {
            if let Some(arr) = del_sec.get(table_name).and_then(|v| v.as_array()) {
                for row in arr {
                    let uid = extract_deleted_uid(row);
                    if !uid.is_empty() && uid != "0" {
                        deleted_uids.insert(uid);
                    }
                }
            }
        }
        if !deleted_uids.is_empty() {
            merged
                .owned_servants
                .retain(|s| !deleted_uids.contains(&s.user_svt_id));
            for uid in &deleted_uids {
                merged.bag_instances.remove(uid);
            }
        }
    }

    // 9. updated / replaced userSvt & userSvtStorage (servants, CEs, EXP cards, Fou cards) (R03)
    let mut legacy_owned_ce_set: HashSet<u32> = merged.owned_ce_ids.into_iter().collect();
    let mut legacy_ce_holdings_map: HashMap<u32, CeHolding> = merged
        .ce_holdings
        .into_iter()
        .map(|c| (c.ce_id, c))
        .collect();
    let legacy_exp_map: HashMap<u32, IdCountLocations> =
        merged.exp_cards.into_iter().map(|x| (x.id, x)).collect();
    let legacy_fou_map: HashMap<u32, IdCountLocations> =
        merged.fou_cards.into_iter().map(|x| (x.id, x)).collect();
    let mut anon_inc_seq: usize = 0;

    for section in [replaced, updated].into_iter().flatten() {
        for (table_name, in_storage) in [("userSvt", false), ("userSvtStorage", true)] {
            if let Some(arr) = section.get(table_name).and_then(|v| v.as_array()) {
                for item in arr {
                    let uid = val_to_string(item.get("id"));
                    let svt_id = val_to_u32(item.get("svtId"));
                    if svt_id == 0 {
                        continue;
                    }

                    let kind = classify_svt_id(svt_id);
                    match kind {
                        "servant" => {
                            let existing_idx = if !uid.is_empty() {
                                merged
                                    .owned_servants
                                    .iter()
                                    .position(|s| s.user_svt_id == uid)
                            } else {
                                None
                            };

                            if let Some(idx) = existing_idx {
                                let svt = &mut merged.owned_servants[idx];
                                svt.svt_id = svt_id;
                                if let Some(v) = item.get("lv").filter(|v| !v.is_null()) {
                                    svt.lv = val_to_u32(Some(v));
                                }
                                if let Some(v) = item.get("limitCount").filter(|v| !v.is_null()) {
                                    svt.limit_count = val_to_u32(Some(v));
                                }
                                if let Some(v) = item.get("exceedCount").filter(|v| !v.is_null()) {
                                    svt.exceed_count = val_to_u32(Some(v));
                                }
                                if let Some(v) = item.get("skillLv1").filter(|v| !v.is_null()) {
                                    svt.skill_lv1 = val_to_u32(Some(v)).max(1);
                                }
                                if let Some(v) = item.get("skillLv2").filter(|v| !v.is_null()) {
                                    svt.skill_lv2 = val_to_u32(Some(v)).max(1);
                                }
                                if let Some(v) = item.get("skillLv3").filter(|v| !v.is_null()) {
                                    svt.skill_lv3 = val_to_u32(Some(v)).max(1);
                                }
                                if let Some(v) =
                                    item.get("treasureDeviceLv1").filter(|v| !v.is_null())
                                {
                                    svt.np_lv = val_to_u32(Some(v)).max(1);
                                }
                                svt.in_storage = in_storage;
                                merge_inline_append_skills(item, &mut svt.append_skill_lvs);
                            } else {
                                let mut append_lvs = preserved_append_by_uid
                                    .get(&uid)
                                    .cloned()
                                    .unwrap_or_else(|| vec![0; 5]);
                                merge_inline_append_skills(item, &mut append_lvs);

                                merged.owned_servants.push(OwnedServant {
                                    user_svt_id: uid,
                                    svt_id,
                                    lv: val_to_u32(item.get("lv")),
                                    limit_count: val_to_u32(item.get("limitCount")),
                                    exceed_count: val_to_u32(item.get("exceedCount")),
                                    skill_lv1: val_to_u32(item.get("skillLv1")).max(1),
                                    skill_lv2: val_to_u32(item.get("skillLv2")).max(1),
                                    skill_lv3: val_to_u32(item.get("skillLv3")).max(1),
                                    append_skill_lvs: append_lvs,
                                    np_lv: val_to_u32(item.get("treasureDeviceLv1")).max(1),
                                    in_storage,
                                });
                            }
                        }
                        "ce" | "exp" | "fou" | _ => {
                            if has_authoritative_bag {
                                let inst_key = if !uid.is_empty() && uid != "0" {
                                    uid
                                } else {
                                    anon_inc_seq += 1;
                                    format!("anon_inc:{}:{}:{}", table_name, svt_id, anon_inc_seq)
                                };
                                if let Some(existing_inst) = merged.bag_instances.get_mut(&inst_key)
                                {
                                    existing_inst.svt_id = svt_id;
                                    existing_inst.kind = kind.to_string();
                                    existing_inst.in_storage = in_storage;
                                    if let Some(v) = item.get("lv").filter(|v| !v.is_null()) {
                                        existing_inst.lv = val_to_u32(Some(v)).max(1);
                                    }
                                    if let Some(v) =
                                        item.get("limitCount").filter(|v| !v.is_null())
                                    {
                                        existing_inst.limit_count = val_to_u32(Some(v));
                                    }
                                    if let Some(v) = item.get("atk").filter(|v| !v.is_null()) {
                                        existing_inst.atk = val_to_u32(Some(v));
                                    }
                                    if let Some(v) = item.get("hp").filter(|v| !v.is_null()) {
                                        existing_inst.hp = val_to_u32(Some(v));
                                    }
                                    if let Some(v) = item.get("isLock").filter(|v| !v.is_null()) {
                                        existing_inst.is_lock = val_to_u32(Some(v)) != 0;
                                    }
                                } else {
                                    merged.bag_instances.insert(
                                        inst_key,
                                        BagItemInstance {
                                            svt_id,
                                            kind: kind.to_string(),
                                            in_storage,
                                            lv: val_to_u32(item.get("lv")).max(1),
                                            limit_count: val_to_u32(item.get("limitCount")),
                                            atk: val_to_u32(item.get("atk")),
                                            hp: val_to_u32(item.get("hp")),
                                            is_lock: val_to_u32(item.get("isLock")) != 0,
                                        },
                                    );
                                }
                            } else if kind == "ce" {
                                // Legacy snapshot without bag_instances: preserve best-effort update
                                legacy_owned_ce_set.insert(svt_id);
                                let lv = val_to_u32(item.get("lv")).max(1);
                                let limit_count = val_to_u32(item.get("limitCount"));
                                let atk = val_to_u32(item.get("atk"));
                                let hp = val_to_u32(item.get("hp"));
                                let is_lock = val_to_u32(item.get("isLock")) != 0;
                                let is_mlb = limit_count >= 4;

                                if let Some(entry) = legacy_ce_holdings_map.get_mut(&svt_id) {
                                    update_ce_best_stats(entry, lv, limit_count, atk, hp);
                                } else {
                                    let mut entry = CeHolding {
                                        ce_id: svt_id,
                                        best_lv: lv,
                                        best_limit_count: limit_count,
                                        best_atk: atk,
                                        best_hp: hp,
                                        ..Default::default()
                                    };
                                    if in_storage {
                                        entry.storage_total = 1;
                                        if is_mlb {
                                            entry.storage_mlb = 1;
                                        } else {
                                            entry.storage_loose = 1;
                                        }
                                        if is_lock {
                                            entry.storage_locked = 1;
                                        }
                                    } else {
                                        entry.warehouse_total = 1;
                                        if is_mlb {
                                            entry.warehouse_mlb = 1;
                                        } else {
                                            entry.warehouse_loose = 1;
                                        }
                                        if is_lock {
                                            entry.warehouse_locked = 1;
                                        }
                                    }
                                    legacy_ce_holdings_map.insert(svt_id, entry);
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    let (owned_ce_set, mut ce_holdings_map, mut exp_map, mut fou_map) = if has_authoritative_bag {
        rebuild_bag_summaries(&merged.bag_instances)
    } else {
        (
            legacy_owned_ce_set,
            legacy_ce_holdings_map,
            legacy_exp_map,
            legacy_fou_map,
        )
    };

    // 10. Apply userSvtAppendPassiveSkillLv & userSvtAppendPassiveSkill updates to matching servants
    if !append_by_svt.is_empty() || !append_by_uid.is_empty() {
        for svt in &mut merged.owned_servants {
            apply_append_maps_to_lvs(
                svt.svt_id,
                &svt.user_svt_id,
                &mut svt.append_skill_lvs,
                &append_by_svt,
                &append_by_uid,
            );
        }
    }

    // 11. userCommandCode & userSvtCommandCode (supports incremental engraving/removal without wiping untouched servants)
    if let Some(arr) = replaced
        .and_then(|r| r.get("userCommandCode"))
        .and_then(|v| v.as_array())
    {
        if !arr.is_empty() {
            let mut cc_map: HashMap<u32, u32> = HashMap::new();
            let mut uid_map: HashMap<String, u32> = HashMap::new();
            for cc in arr {
                let ccid = val_to_u32(cc.get("commandCodeId"));
                if ccid > 0 {
                    *cc_map.entry(ccid).or_insert(0) += 1;
                    let uid = val_to_string(cc.get("id"));
                    if !uid.is_empty() && uid != "0" {
                        uid_map.insert(uid, ccid);
                    }
                }
            }
            merged.command_codes = cc_map;
            merged.user_cc_id_map = uid_map;
        }
    } else if let Some(arr) = updated
        .and_then(|u| u.get("userCommandCode"))
        .and_then(|v| v.as_array())
    {
        for cc in arr {
            let ccid = val_to_u32(cc.get("commandCodeId"));
            if ccid > 0 {
                let uid = val_to_string(cc.get("id"));
                if !uid.is_empty() && uid != "0" {
                    let is_new = merged.user_cc_id_map.insert(uid, ccid).is_none();
                    if is_new {
                        *merged.command_codes.entry(ccid).or_insert(0) += 1;
                    }
                } else {
                    merged.command_codes.entry(ccid).or_insert(1);
                }
            }
        }
    }
    if let Some(arr) = deleted
        .and_then(|d| d.get("userCommandCode"))
        .and_then(|v| v.as_array())
    {
        for cc in arr {
            let uid = val_to_string(cc.get("id"));
            if let Some(ccid) = merged.user_cc_id_map.remove(&uid) {
                if let Some(cnt) = merged.command_codes.get_mut(&ccid) {
                    *cnt = cnt.saturating_sub(1);
                    if *cnt == 0 {
                        merged.command_codes.remove(&ccid);
                    }
                }
            }
        }
    }

    for section in [replaced, updated].into_iter().flatten() {
        if let Some(arr) = section
            .get("userSvtCommandCode")
            .and_then(|v| v.as_array())
        {
            if !arr.is_empty() {
                apply_svt_command_code_rows(
                    arr,
                    &merged.user_cc_id_map,
                    &mut merged.command_code_engravings,
                );
            }
        }
    }

    // 12. userPresentBox — idempotent by present ID, handles deleted.userPresentBox and empty replaced.userPresentBox: [] (R05)
    let had_legacy_untracked_pb = merged.present_box_entries.is_empty()
        && (!merged.present_box_servants.is_empty()
            || ce_holdings_map.values().any(|c| c.present_box > 0)
            || exp_map.values().any(|x| x.present_box > 0)
            || fou_map.values().any(|x| x.present_box > 0)
            || item_map.values().any(|x| x.present_box > 0));

    let mut pb_rebuilt_from_entries = true;
    if let Some(arr) = replaced
        .and_then(|r| r.get("userPresentBox"))
        .and_then(|v| v.as_array())
    {
        merged.present_box_entries.clear();
        upsert_present_box_entries(arr, &mut merged.present_box_entries);
    } else {
        if let Some(arr) = deleted
            .and_then(|d| d.get("userPresentBox"))
            .and_then(|v| v.as_array())
        {
            for row in arr {
                let pid = extract_present_row_id(row);
                if !pid.is_empty() {
                    merged.present_box_entries.remove(&pid);
                }
            }
        }
        if let Some(arr) = updated
            .and_then(|u| u.get("userPresentBox"))
            .and_then(|v| v.as_array())
        {
            if had_legacy_untracked_pb {
                // Legacy snapshot before present_box_entries existed: avoid wiping untracked old counts
                let mut temp_entries = HashMap::new();
                upsert_present_box_entries(arr, &mut temp_entries);
                apply_present_box_entries(
                    &temp_entries,
                    &mut merged.present_box_servants,
                    &mut exp_map,
                    &mut fou_map,
                    &mut ce_holdings_map,
                    &mut item_map,
                );
                pb_rebuilt_from_entries = false;
            } else {
                upsert_present_box_entries(arr, &mut merged.present_box_entries);
            }
        } else if had_legacy_untracked_pb {
            pb_rebuilt_from_entries = false;
        }
    }

    if pb_rebuilt_from_entries {
        merged.present_box_servants.clear();
        for entry in exp_map.values_mut() {
            entry.present_box = 0;
        }
        for entry in fou_map.values_mut() {
            entry.present_box = 0;
        }
        for entry in ce_holdings_map.values_mut() {
            entry.present_box = 0;
        }
        for entry in item_map.values_mut() {
            entry.present_box = 0;
        }
        apply_present_box_entries(
            &merged.present_box_entries,
            &mut merged.present_box_servants,
            &mut exp_map,
            &mut fou_map,
            &mut ce_holdings_map,
            &mut item_map,
        );
        ce_holdings_map.retain(|_, c| c.warehouse_total + c.storage_total + c.present_box > 0);
        exp_map.retain(|_, x| x.warehouse + x.storage + x.present_box > 0);
        fou_map.retain(|_, x| x.warehouse + x.storage + x.present_box > 0);
    }

    let mut owned_ce_ids: Vec<u32> = owned_ce_set.into_iter().collect();
    owned_ce_ids.sort_unstable();
    merged.owned_ce_ids = owned_ce_ids;

    let mut ce_holdings: Vec<CeHolding> = ce_holdings_map.into_values().collect();
    ce_holdings.sort_by_key(|c| c.ce_id);
    merged.ce_holdings = ce_holdings;

    let mut exp_cards: Vec<IdCountLocations> = exp_map.into_values().collect();
    exp_cards.sort_by_key(|x| x.id);
    merged.exp_cards = exp_cards;

    let mut fou_cards: Vec<IdCountLocations> = fou_map.into_values().collect();
    fou_cards.sort_by_key(|x| x.id);
    merged.fou_cards = fou_cards;

    let mut items: Vec<IdCountLocations> = item_map.into_values().collect();
    items.sort_by_key(|x| x.id);
    merged.items = items;

    merged.imported_at = Local::now().format("%Y-%m-%d %H:%M:%S").to_string();
    merged.source_type = "proxy_incremental".to_string();
    merged.source_label = source_label.to_string();

    Ok(Some(merged))
}

const SENSITIVE_PACKET_KEYS: &[&str] = &[
    "sign",
    "authKey",
    "secretKey",
    "sessionId",
    "skey",
    "ticket",
    "accessToken",
    "loginId",
    "userKey",
    "rk",
    "rksdkid",
];

fn strip_sensitive_fields(val: &mut Value) {
    match val {
        Value::Object(map) => {
            for k in SENSITIVE_PACKET_KEYS {
                map.remove(*k);
            }
            for v in map.values_mut() {
                strip_sensitive_fields(v);
            }
        }
        Value::Array(arr) => {
            for v in arr.iter_mut() {
                strip_sensitive_fields(v);
            }
        }
        _ => {}
    }
}

/// Decode and sanitize a full `ac.php` response into a standard credential-free JSON object
/// compatible with Chaldea and other FGO planning tools (preserving `cache.replaced` tables).
pub fn sanitize_raw_ac_packet(raw_text: &str) -> Result<Value> {
    let mut root = decode_ac_payload(raw_text)?;
    let obj = root
        .as_object_mut()
        .ok_or_else(|| anyhow!("抓包数据顶层不是 JSON 对象"))?;

    // Strip all credential / signing fields anywhere in the payload
    let mut sanitized = serde_json::Map::new();
    if let Some(mut cache) = obj.remove("cache") {
        strip_sensitive_fields(&mut cache);
        sanitized.insert("cache".to_string(), cache);
    } else {
        return Err(anyhow!("抓包数据缺少 cache 字段"));
    }
    if let Some(mut response) = obj.remove("response") {
        strip_sensitive_fields(&mut response);
        sanitized.insert("response".to_string(), response);
    }

    Ok(Value::Object(sanitized))
}

/// Compute a stable primary key for a row inside an FGO `cache.replaced` / `cache.updated` / `cache.deleted` table.
fn raw_table_row_key(table: &str, row: &Value) -> Option<String> {
    let obj = row.as_object()?;
    let pick = |k: &str| -> Option<String> {
        let v = obj.get(k)?;
        match v {
            Value::String(s) if !s.trim().is_empty() => Some(s.trim().to_string()),
            Value::Number(n) => Some(n.to_string()),
            _ => None,
        }
    };

    match table {
        "userGame" => Some(pick("userId").unwrap_or_else(|| "0".to_string())),
        "userSvt" | "userSvtStorage" | "userDeck" | "userCommandCode" | "userPresentBox"
        | "userPresentBoxHistory" => pick("id"),
        "userSvtCollection" | "userSvtCoin" | "userSvtCommandCode" => pick("svtId"),
        "userItem" => pick("itemId"),
        "userQuest" | "userQuestRoute" => pick("questId"),
        "userSvtGrand" => pick("grandGraphId").or_else(|| pick("svtId")),
        "userSvtAppendPassiveSkillLv" => {
            let owner = pick("userSvtId").or_else(|| pick("svtId"))?;
            if let Some(num) = pick("num") {
                Some(format!("single:{}:{}", owner, num))
            } else {
                // Parallel-array format (`appendPassiveSkillNums` + `appendPassiveSkillLvs`) keyed by owner (R06)
                Some(format!("arr:{}", owner))
            }
        }
        "userSvtAppendPassiveSkill" | "userSvtAppendPassive" | "userSvtAppend"
        | "userSvtPassiveSkill" => {
            if let Some(uid) = pick("userSvtId") {
                if let Some(num) = pick("num") {
                    return Some(format!("u:{}:{}", uid, num));
                }
                return Some(format!("u:{}", uid));
            }
            if let Some(svt) = pick("svtId") {
                if let Some(num) = pick("num") {
                    return Some(format!("s:{}:{}", svt, num));
                }
                return Some(format!("s:{}", svt));
            }
            pick("id")
        }
        _ => {
            if let Some(id) = pick("id") {
                return Some(id);
            }
            if let Some(svt) = pick("svtId") {
                if let Some(num) = pick("num") {
                    return Some(format!("{}:{}", svt, num));
                }
                return Some(svt);
            }
            pick("itemId")
                .or_else(|| pick("questId"))
                .or_else(|| pick("commandCodeId"))
                .or_else(|| pick("equipId"))
                .or_else(|| pick("missionId"))
                .or_else(|| pick("shopId"))
                .or_else(|| pick("warId"))
                .or_else(|| pick("userId"))
        }
    }
}

/// Merge two `userSvtAppendPassiveSkillLv` parallel-array rows in place so repeated upgrades
/// update existing skill slots without duplicating rows or losing previously unlocked slots (R06).
fn merge_append_parallel_arrays(dst: &mut serde_json::Map<String, Value>, src: &serde_json::Map<String, Value>) {
    let mut pairs: Vec<(u32, u32)> = Vec::new();
    if let (Some(nums), Some(lvs)) = (
        dst.get("appendPassiveSkillNums").and_then(|v| v.as_array()),
        dst.get("appendPassiveSkillLvs").and_then(|v| v.as_array()),
    ) {
        for (i, n) in nums.iter().enumerate() {
            let num = val_to_u32(Some(n));
            let lv = lvs.get(i).map(|v| val_to_u32(Some(v))).unwrap_or(0);
            if num > 0 {
                pairs.push((num, lv));
            }
        }
    }

    let src_has_arrays = src.get("appendPassiveSkillNums").and_then(|v| v.as_array()).is_some()
        && src.get("appendPassiveSkillLvs").and_then(|v| v.as_array()).is_some();

    if src_has_arrays {
        if let (Some(nums), Some(lvs)) = (
            src.get("appendPassiveSkillNums").and_then(|v| v.as_array()),
            src.get("appendPassiveSkillLvs").and_then(|v| v.as_array()),
        ) {
            for (i, n) in nums.iter().enumerate() {
                let num = val_to_u32(Some(n));
                let lv = lvs.get(i).map(|v| val_to_u32(Some(v))).unwrap_or(0);
                if num == 0 {
                    continue;
                }
                if let Some(slot) = pairs.iter_mut().find(|(pn, _)| *pn == num) {
                    slot.1 = lv;
                } else {
                    pairs.push((num, lv));
                }
            }
        }
    }

    for (fk, fv) in src {
        if src_has_arrays && (fk == "appendPassiveSkillNums" || fk == "appendPassiveSkillLvs") {
            continue;
        }
        dst.insert(fk.clone(), fv.clone());
    }

    if src_has_arrays {
        let merged_nums: Vec<Value> = pairs.iter().map(|(n, _)| Value::from(*n)).collect();
        let merged_lvs: Vec<Value> = pairs.iter().map(|(_, l)| Value::from(*l)).collect();
        dst.insert("appendPassiveSkillNums".to_string(), Value::Array(merged_nums));
        dst.insert("appendPassiveSkillLvs".to_string(), Value::Array(merged_lvs));
    }
}

fn upsert_raw_table_rows(
    base_replaced: &mut serde_json::Map<String, Value>,
    table: &str,
    incoming_arr: &[Value],
) {
    if incoming_arr.is_empty() {
        return;
    }
    let target_entry = base_replaced
        .entry(table.to_string())
        .or_insert_with(|| Value::Array(Vec::new()));
    let existing_arr = match target_entry.as_array_mut() {
        Some(a) => a,
        None => return,
    };

    let mut key_to_idx: HashMap<String, usize> = HashMap::new();
    for (idx, row) in existing_arr.iter().enumerate() {
        if let Some(k) = raw_table_row_key(table, row) {
            key_to_idx.insert(k, idx);
        }
    }

    for new_row in incoming_arr {
        if table == "userGame" && !existing_arr.is_empty() {
            if let (Some(dst), Some(src)) =
                (existing_arr[0].as_object_mut(), new_row.as_object())
            {
                for (fk, fv) in src {
                    dst.insert(fk.clone(), fv.clone());
                }
            } else {
                existing_arr[0] = new_row.clone();
            }
            continue;
        }
        if let Some(k) = raw_table_row_key(table, new_row) {
            if let Some(&idx) = key_to_idx.get(&k) {
                if let (Some(dst), Some(src)) =
                    (existing_arr[idx].as_object_mut(), new_row.as_object())
                {
                    if table == "userSvtAppendPassiveSkillLv" && k.starts_with("arr:") {
                        merge_append_parallel_arrays(dst, src);
                    } else {
                        for (fk, fv) in src {
                            dst.insert(fk.clone(), fv.clone());
                        }
                    }
                } else {
                    existing_arr[idx] = new_row.clone();
                }
            } else {
                key_to_idx.insert(k, existing_arr.len());
                existing_arr.push(new_row.clone());
            }
        } else {
            existing_arr.push(new_row.clone());
        }
    }
}

/// Merge an incremental `ac.php` response (`cache.replaced`, `cache.updated`, `cache.deleted`)
/// into the latest sanitized full `ac.php` JSON so exported raw packets always reflect the
/// latest post-battle / upgrade / gacha state without needing a full re-login.
pub fn merge_raw_ac_incremental(base_raw: &Value, inc_text: &str) -> Result<Option<Value>> {
    let mut inc = decode_ac_payload(inc_text)?;
    strip_sensitive_fields(&mut inc);

    let inc_cache = match inc.get("cache").and_then(|v| v.as_object()) {
        Some(c) => c,
        None => return Ok(None),
    };

    let inc_replaced = inc_cache.get("replaced").and_then(|v| v.as_object());
    let inc_updated = inc_cache.get("updated").and_then(|v| v.as_object());
    let inc_deleted = inc_cache.get("deleted").and_then(|v| v.as_object());

    // Explicit empty `cache.replaced.userPresentBox: []` IS a valid delta meaning Present Box became empty (R05)
    let has_explicit_present_box_replace = inc_replaced
        .and_then(|r| r.get("userPresentBox"))
        .and_then(|v| v.as_array())
        .is_some();

    let has_relevant = has_explicit_present_box_replace
        || [inc_replaced, inc_updated, inc_deleted]
            .iter()
            .flatten()
            .any(|sec| {
                TRACKED_INCREMENTAL_TABLES.iter().any(|t| {
                    sec.get(*t)
                        .and_then(|v| v.as_array())
                        .map(|a| !a.is_empty())
                        .unwrap_or(false)
                })
            });
    if !has_relevant {
        return Ok(None);
    }

    let mut next = base_raw.clone();
    let base_cache = next
        .as_object_mut()
        .and_then(|o| o.get_mut("cache"))
        .and_then(|v| v.as_object_mut())
        .ok_or_else(|| anyhow!("基础抓包缺少 cache 对象"))?;

    if let Some(st) = inc_cache.get("serverTime") {
        base_cache.insert("serverTime".to_string(), st.clone());
    }

    let base_replaced = base_cache
        .entry("replaced".to_string())
        .or_insert_with(|| Value::Object(serde_json::Map::new()))
        .as_object_mut()
        .ok_or_else(|| anyhow!("基础抓包 cache.replaced 不是对象"))?;

    // Tables where `cache.replaced` represents a full-table snapshot rather than a partial row delta (R04).
    // Note: `userSvtCommandCode` is intentionally NOT in this list because engraving edits can send partial per-servant rows.
    const FULL_SNAPSHOT_REPLACE_TABLES: &[&str] = &[
        "userPresentBox",
        "userDeck",
        "userCommandCode",
        "userSvtGrand",
    ];

    // 1. Apply full-snapshot table replacements from `cache.replaced`
    if let Some(rep_map) = inc_replaced {
        for (table, val) in rep_map {
            if FULL_SNAPSHOT_REPLACE_TABLES.contains(&table.as_str()) {
                if let Some(arr) = val.as_array() {
                    if arr.is_empty() && table != "userPresentBox" {
                        continue;
                    }
                }
                base_replaced.insert(table.clone(), val.clone());
            } else if !val.is_array() {
                base_replaced.insert(table.clone(), val.clone());
            }
        }
    }

    // 2. Apply deletions from `cache.deleted`
    if let Some(del_map) = inc_deleted {
        for (table, val) in del_map {
            let del_arr = match val.as_array() {
                Some(a) if !a.is_empty() => a,
                _ => continue,
            };
            let del_keys: HashSet<String> = del_arr
                .iter()
                .filter_map(|row| raw_table_row_key(table, row))
                .collect();
            if del_keys.is_empty() {
                continue;
            }
            if let Some(existing_arr) = base_replaced.get_mut(table).and_then(|v| v.as_array_mut())
            {
                existing_arr.retain(|row| {
                    raw_table_row_key(table, row)
                        .map(|k| !del_keys.contains(&k))
                        .unwrap_or(true)
                });
            }
        }
    }

    // 3. Apply row-level upserts from partial `cache.replaced` entity tables (R04)
    if let Some(rep_map) = inc_replaced {
        for (table, val) in rep_map {
            if FULL_SNAPSHOT_REPLACE_TABLES.contains(&table.as_str()) {
                continue;
            }
            if let Some(arr) = val.as_array() {
                upsert_raw_table_rows(base_replaced, table, arr);
            }
        }
    }

    // 4. Apply row-level upserts from `cache.updated`
    if let Some(upd_map) = inc_updated {
        for (table, val) in upd_map {
            if let Some(arr) = val.as_array() {
                upsert_raw_table_rows(base_replaced, table, arr);
            }
        }
    }

    Ok(Some(next))
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine;

    #[test]
    fn test_reject_incomplete_snapshot() {
        let partial = r#"{
            "cache": {
                "replaced": {
                    "userSvt": [{ "svtId": 100100 }],
                    "userSvtCollection": [{ "svtId": 100100 }]
                }
            }
        }"#;
        let err = parse_ac_response(partial, "manual", "partial.json");
        assert!(err.is_err(), "Incomplete packet must be rejected");
    }

    #[test]
    fn test_accept_valid_starter_account_direct_and_base64() {
        let valid_json = r#"{
            "cache": {
                "replaced": {
                    "userGame": [{ "name": "新手御主", "lv": 10, "qp": 12345, "stone": 30, "freeStone": 30, "chargeStone": 0, "mana": 5, "rarePri": 0 }],
                    "userSvt": [{ "id": "1", "svtId": 800100, "lv": 1, "limitCount": 0, "exceedCount": 0, "skillLv1": 1, "skillLv2": 1, "skillLv3": 1, "treasureDeviceLv1": 1 }],
                    "userSvtCollection": [{ "svtId": 800100, "friendship": 500, "friendshipRank": 1, "friendshipExceedCount": 0, "maxLv": 30 }],
                    "userItem": []
                }
            }
        }"#;
        let p1 = parse_ac_response(valid_json, "manual", "starter.json").expect("valid starter");
        assert_eq!(p1.user_info.name, "新手御主");
        assert_eq!(p1.user_info.lv, 10);
        assert_eq!(p1.owned_servants.len(), 1);
        assert!(p1.has_full_inventory);

        let b64 = base64::engine::general_purpose::STANDARD.encode(valid_json.as_bytes());
        let p2 = parse_ac_response(&b64, "proxy", "ac.php").expect("base64 starter");
        assert_eq!(p2.user_info.name, "新手御主");
        assert_eq!(p2.bond_records.get(&800100).unwrap().friendship, 500);
    }

    #[test]
    fn test_parse_append_skills_and_ce_best_stats() {
        let sample = r#"{
            "cache": {
                "replaced": {
                    "userGame": [{ "name": "测试御主", "lv": 150 }],
                    "userSvt": [
                        { "id": "10", "svtId": 704000, "lv": 120, "limitCount": 4, "exceedCount": 15, "skillLv1": 10, "skillLv2": 10, "skillLv3": 10, "treasureDeviceLv1": 5 },
                        { "id": "20", "svtId": 9400010, "lv": 20, "limitCount": 0, "atk": 786, "hp": 0 },
                        { "id": "21", "svtId": 9400010, "lv": 100, "limitCount": 4, "atk": 2400, "hp": 0 }
                    ],
                    "userSvtAppendPassiveSkill": [
                        { "svtId": 704000, "num": 2, "lv": 10 },
                        { "svtId": 704000, "num": 5, "lv": 8 }
                    ],
                    "userSvtCollection": [{ "svtId": 704000, "friendship": 500000, "friendshipRank": 10, "friendshipExceedCount": 5 }],
                    "userDeck": [{
                        "deckNo": 1,
                        "name": "测试编队",
                        "deckInfo": {
                            "svts": [
                                { "userSvtId": "10", "userSvtEquipIds": ["20"], "isFollowerSvt": 0 },
                                { "userSvtId": "10", "userSvtEquipIds": ["21"], "isFollowerSvt": 0 }
                            ]
                        }
                    }],
                    "userItem": []
                }
            }
        }"#;
        let parsed = parse_ac_response(sample, "manual", "append_ce.json").expect("parse");
        let morgan = parsed.owned_servants.iter().find(|s| s.svt_id == 704000).unwrap();
        assert_eq!(morgan.append_skill_lvs, vec![0, 10, 0, 0, 8]);
        let bg = parsed.ce_holdings.iter().find(|c| c.ce_id == 9400010).unwrap();
        assert_eq!(bg.best_lv, 100);
        assert_eq!(bg.best_limit_count, 4);
        assert_eq!(bg.best_atk, 2400);
        assert_eq!(bg.best_hp, 0);
        // Verify in-game deck preserves exact MLB status of each equipped CE instance (R04)
        assert_eq!(parsed.in_game_decks[0].slots[0].ce_is_mlb, Some(false));
        assert_eq!(parsed.in_game_decks[0].slots[1].ce_is_mlb, Some(true));
    }

    #[test]
    fn test_parse_real_append_passive_skill_lv_parallel_arrays() {
        let sample = r#"{
            "cache": {
                "replaced": {
                    "userGame": [{ "name": "测试御主", "lv": 160 }],
                    "userSvt": [
                        { "id": 10001, "svtId": 704000, "lv": 120, "limitCount": 4, "exceedCount": 15, "skillLv1": 10, "skillLv2": 10, "skillLv3": 10, "treasureDeviceLv1": 5 },
                        { "id": "10002", "svtId": 504500, "lv": 90, "limitCount": 4, "exceedCount": 0, "skillLv1": 10, "skillLv2": 10, "skillLv3": 10, "treasureDeviceLv1": 1 },
                        { "id": "10003", "svtId": 100100, "lv": 90, "limitCount": 4, "exceedCount": 0, "skillLv1": 10, "skillLv2": 10, "skillLv3": 10, "treasureDeviceLv1": 1 }
                    ],
                    "userSvtAppendPassiveSkillLv": [
                        { "userSvtId": 10001, "appendPassiveSkillNums": [1, 2, 5], "appendPassiveSkillLvs": [1, 10, 10] },
                        { "svtId": 504500, "appendPassiveSkillNums": [2, 4], "appendPassiveSkillLvs": [10, 6] },
                        { "userSvtId": "10003", "num": 3, "lv": 7 }
                    ],
                    "userSvtCollection": [
                        { "svtId": 704000, "friendship": 1000000, "friendshipRank": 12, "friendshipExceedCount": 2 }
                    ],
                    "userItem": []
                }
            }
        }"#;
        let parsed = parse_ac_response(sample, "manual", "append_lv.json").expect("parse");
        let morgan = parsed.owned_servants.iter().find(|s| s.user_svt_id == "10001").unwrap();
        assert_eq!(morgan.append_skill_lvs, vec![1, 10, 0, 0, 10]);

        let castoria = parsed.owned_servants.iter().find(|s| s.user_svt_id == "10002").unwrap();
        assert_eq!(castoria.append_skill_lvs, vec![0, 10, 0, 6, 0]);

        let artoria = parsed.owned_servants.iter().find(|s| s.user_svt_id == "10003").unwrap();
        assert_eq!(artoria.append_skill_lvs, vec![0, 0, 7, 0, 0]);
    }

    #[test]
    fn test_parse_real_append_unlock_nums_alone_and_merged() {
        let sample = r#"{
            "cache": {
                "replaced": {
                    "userGame": [{ "name": "测试御主", "lv": 160 }],
                    "userSvt": [
                        { "id": "20001", "svtId": 704000, "lv": 100, "limitCount": 4, "exceedCount": 5, "skillLv1": 10, "skillLv2": 10, "skillLv3": 10, "treasureDeviceLv1": 2 },
                        { "id": "20002", "svtId": 504500, "lv": 90, "limitCount": 4, "exceedCount": 0, "skillLv1": 10, "skillLv2": 10, "skillLv3": 10, "treasureDeviceLv1": 1 },
                        { "id": "20003", "svtId": 100100, "lv": 90, "limitCount": 4, "exceedCount": 0, "skillLv1": 1, "skillLv2": 1, "skillLv3": 1, "treasureDeviceLv1": 1 }
                    ],
                    "userSvtAppendPassiveSkill": [
                        { "svtId": 704000, "unlockNums": [1, 2, 5] },
                        { "svtId": 504500, "unlockNums": [2, 3] },
                        { "svtId": 100100, "unlockNums": [] }
                    ],
                    "userSvtAppendPassiveSkillLv": [
                        { "userSvtId": "20001", "appendPassiveSkillNums": [2, 5], "appendPassiveSkillLvs": [10, 8] }
                    ],
                    "userSvtCollection": [
                        { "svtId": 704000, "friendship": 500000, "friendshipRank": 10, "friendshipExceedCount": 0 }
                    ],
                    "userItem": []
                }
            }
        }"#;
        let parsed = parse_ac_response(sample, "manual", "append_unlock.json").expect("parse");

        // Combined: A1 unlocked (Lv.1 from unlockNums), A2=10 & A5=8 from Lv table
        let morgan = parsed.owned_servants.iter().find(|s| s.user_svt_id == "20001").unwrap();
        assert_eq!(morgan.append_skill_lvs, vec![1, 10, 0, 0, 8]);

        // unlockNums alone: unlocked slots default to Lv.1
        let castoria = parsed.owned_servants.iter().find(|s| s.user_svt_id == "20002").unwrap();
        assert_eq!(castoria.append_skill_lvs, vec![0, 1, 1, 0, 0]);

        // Empty unlockNums / no Lv entry remains all zeros
        let artoria = parsed.owned_servants.iter().find(|s| s.user_svt_id == "20003").unwrap();
        assert_eq!(artoria.append_skill_lvs, vec![0, 0, 0, 0, 0]);
    }

    #[test]
    fn test_parse_append_multiple_copies_distinct_levels_and_zero_unowned() {
        let sample = r#"{
            "cache": {
                "replaced": {
                    "userGame": [{ "name": "多宝御主", "lv": 170 }],
                    "userSvt": [
                        { "id": "30001", "svtId": 704000, "lv": 120, "limitCount": 4, "exceedCount": 15, "skillLv1": 10, "skillLv2": 10, "skillLv3": 10, "treasureDeviceLv1": 5 },
                        { "id": "30002", "svtId": 704000, "lv": 90, "limitCount": 4, "exceedCount": 0, "skillLv1": 10, "skillLv2": 10, "skillLv3": 10, "treasureDeviceLv1": 1 },
                        { "id": "30003", "svtId": 800100, "lv": 80, "limitCount": 4, "exceedCount": 0, "skillLv1": 10, "skillLv2": 10, "skillLv3": 10, "treasureDeviceLv1": 3 }
                    ],
                    "userSvtAppendPassiveSkill": [
                        { "svtId": 704000, "unlockNums": [1, 2] }
                    ],
                    "userSvtAppendPassiveSkillLv": [
                        { "userSvtId": "30001", "svtId": 704000, "appendPassiveSkillNums": [1, 2, 5], "appendPassiveSkillLvs": [10, 10, 9] },
                        { "userSvtId": "30002", "svtId": 704000, "appendPassiveSkillNums": [2], "appendPassiveSkillLvs": [4] }
                    ],
                    "userSvtCollection": [
                        { "svtId": 704000, "friendship": 1500000, "friendshipRank": 15, "friendshipExceedCount": 5 },
                        { "svtId": 800100, "friendship": 10000, "friendshipRank": 5, "friendshipExceedCount": 0 }
                    ],
                    "userItem": []
                }
            }
        }"#;
        let parsed = parse_ac_response(sample, "manual", "multi_copy.json").expect("parse");

        // Copy 1 keeps its own high levels [10, 10, 0, 0, 9]
        let copy1 = parsed.owned_servants.iter().find(|s| s.user_svt_id == "30001").unwrap();
        assert_eq!(copy1.append_skill_lvs, vec![10, 10, 0, 0, 9]);

        // Copy 2 gets its own Lv.4 on A2 + unlocked Lv.1 on A1, without inheriting Copy 1's Lv.10/Lv.9
        let copy2 = parsed.owned_servants.iter().find(|s| s.user_svt_id == "30002").unwrap();
        assert_eq!(copy2.append_skill_lvs, vec![1, 4, 0, 0, 0]);

        // Servant with no append records remains [0, 0, 0, 0, 0]
        let mash = parsed.owned_servants.iter().find(|s| s.user_svt_id == "30003").unwrap();
        assert_eq!(mash.append_skill_lvs, vec![0, 0, 0, 0, 0]);
    }

    #[test]
    fn test_parse_real_100_based_append_slots_and_cache_updated() {
        let sample = r#"{
            "cache": {
                "replaced": {
                    "userGame": [{ "name": "真实抓包御主", "lv": 170 }],
                    "userSvt": [
                        { "id": 40001, "svtId": 704000, "lv": 120, "limitCount": 4, "exceedCount": 15, "skillLv1": 10, "skillLv2": 10, "skillLv3": 10, "treasureDeviceLv1": 5 },
                        { "id": 40002, "svtId": 704000, "lv": 90, "limitCount": 4, "exceedCount": 0, "skillLv1": 10, "skillLv2": 10, "skillLv3": 10, "treasureDeviceLv1": 1 },
                        { "id": 40003, "svtId": 504500, "lv": 90, "limitCount": 4, "exceedCount": 0, "skillLv1": 10, "skillLv2": 10, "skillLv3": 10, "treasureDeviceLv1": 1 },
                        { "id": 40004, "svtId": 100100, "lv": 90, "limitCount": 4, "exceedCount": 0, "skillLv1": 10, "skillLv2": 10, "skillLv3": 10, "treasureDeviceLv1": 1, "appendPassiveSkill": [{ "num": 101, "lv": 9 }, { "num": 104, "lv": 6 }] }
                    ],
                    "userSvtAppendPassiveSkill": [
                        { "svtId": 704000, "unlockNums": [100, 101, 99, 105] }
                    ],
                    "userSvtAppendPassiveSkillLv": [
                        { "userSvtId": 40001, "appendPassiveSkillNums": [104, 100, 103, 101, 102], "appendPassiveSkillLvs": [9, 10, 8, 6, 7] }
                    ],
                    "userSvtCollection": [
                        { "svtId": 704000, "friendship": 1500000, "friendshipRank": 15, "friendshipExceedCount": 5 }
                    ],
                    "userItem": []
                },
                "updated": {
                    "userSvtAppendPassiveSkill": [
                        { "svtId": 504500, "unlockNums": [100, 101] }
                    ],
                    "userSvtAppendPassiveSkillLv": [
                        { "userSvtId": 40002, "appendPassiveSkillNums": [101], "appendPassiveSkillLvs": [5] },
                        { "userSvtId": 40003, "appendPassiveSkillNums": [101, 104], "appendPassiveSkillLvs": [10, 3] }
                    ]
                }
            }
        }"#;
        let parsed = parse_ac_response(sample, "manual", "real_100_based.json").expect("parse");

        // Unordered 100..=104 slots map accurately to A1..A5: 100->10, 101->6, 102->7, 103->8, 104->9
        let copy1 = parsed.owned_servants.iter().find(|s| s.user_svt_id == "40001").unwrap();
        assert_eq!(copy1.append_skill_lvs, vec![10, 6, 7, 8, 9]);

        // Copy 2 merges replaced unlockNums [100, 101] (ignoring invalid 99/105) + updated Lv [101->5]
        let copy2 = parsed.owned_servants.iter().find(|s| s.user_svt_id == "40002").unwrap();
        assert_eq!(copy2.append_skill_lvs, vec![1, 5, 0, 0, 0]);

        // Servant whose append tables live entirely in cache.updated: 100->1 (unlock), 101->10, 104->3
        let castoria = parsed.owned_servants.iter().find(|s| s.user_svt_id == "40003").unwrap();
        assert_eq!(castoria.append_skill_lvs, vec![1, 10, 0, 0, 3]);

        // Inline appendPassiveSkill objects using 100-based nums (101->A2, 104->A5)
        let artoria = parsed.owned_servants.iter().find(|s| s.user_svt_id == "40004").unwrap();
        assert_eq!(artoria.append_skill_lvs, vec![0, 9, 0, 0, 6]);
    }

    #[test]
    #[ignore = "Set FGO_TEST_DUMP_PATH and run with -- --ignored to verify a real local ac.php dump"]
    fn test_parse_optional_real_dump_from_env() {
        let path = std::env::var("FGO_TEST_DUMP_PATH")
            .expect("FGO_TEST_DUMP_PATH must be set when running this ignored test");
        assert!(
            std::path::Path::new(&path).exists(),
            "FGO_TEST_DUMP_PATH does not exist: {}",
            path
        );
        let raw = std::fs::read_to_string(&path).expect("read dump");
        let parsed = parse_ac_response(&raw, "manual", "env_dump").expect("parse dump");
        assert!(parsed.owned_servants.len() > 100);
        assert!(parsed.bond_records.len() > 300);
        assert!(parsed.has_full_inventory);
    }

    fn make_base_account() -> ParsedAccount {
        let base_json = r#"{
            "cache": {
                "replaced": {
                    "userGame": [{
                        "name": "咕哒子",
                        "friendCode": "100,100,100",
                        "lv": 160,
                        "costMax": 114,
                        "qp": 1000000,
                        "stone": 50,
                        "freeStone": 40,
                        "chargeStone": 10,
                        "mana": 500,
                        "rarePri": 3
                    }],
                    "userSvt": [
                        { "id": "1001", "svtId": 704000, "lv": 100, "limitCount": 4, "exceedCount": 5, "skillLv1": 10, "skillLv2": 10, "skillLv3": 10, "treasureDeviceLv1": 2 },
                        { "id": "1002", "svtId": 504500, "lv": 90, "limitCount": 4, "exceedCount": 0, "skillLv1": 9, "skillLv2": 9, "skillLv3": 9, "treasureDeviceLv1": 1 },
                        { "id": "1003", "svtId": 100100, "lv": 1, "limitCount": 0, "exceedCount": 0, "skillLv1": 1, "skillLv2": 1, "skillLv3": 1, "treasureDeviceLv1": 1 },
                        { "id": "2001", "svtId": 9400010, "lv": 20, "limitCount": 0, "atk": 786, "hp": 0 }
                    ],
                    "userSvtAppendPassiveSkillLv": [
                        { "userSvtId": "1001", "appendPassiveSkillNums": [101], "appendPassiveSkillLvs": [10] },
                        { "userSvtId": "1002", "appendPassiveSkillNums": [101], "appendPassiveSkillLvs": [8] }
                    ],
                    "userSvtCollection": [
                        { "svtId": 704000, "friendship": 500000, "friendshipRank": 10, "friendshipExceedCount": 1, "maxLv": 100, "costumeIds": [704030] },
                        { "svtId": 504500, "friendship": 100000, "friendshipRank": 6, "friendshipExceedCount": 0, "maxLv": 90 }
                    ],
                    "userItem": [
                        { "itemId": 6501, "num": 10 }
                    ],
                    "userPresentBox": [
                        { "giftType": 2, "objectId": 6501, "num": 5 }
                    ],
                    "userQuest": [
                        { "questId": 4000001, "clearNum": 1 }
                    ],
                    "userSvtCoin": [
                        { "svtId": 704000, "num": 180 }
                    ],
                    "userSvtGrand": [
                        { "svtId": 704000 }
                    ]
                }
            }
        }"#;
        parse_ac_response(base_json, "proxy", "login").expect("base account")
    }

    #[test]
    fn test_merge_incremental_post_battle_updates() {
        let base = make_base_account();
        let battle_pkt = r#"{
            "cache": {
                "updated": {
                    "userGame": [{ "qp": 2500000, "lv": 161 }],
                    "userSvtCollection": [
                        { "svtId": 704000, "friendship": 502500, "friendshipRank": 10, "friendshipExceedCount": 1, "maxLv": 100 }
                    ],
                    "userItem": [
                        { "itemId": 6501, "num": 12 },
                        { "itemId": 6502, "num": 3 }
                    ],
                    "userQuest": [
                        { "questId": 4000999, "clearNum": 1 },
                        { "questId": 4000998, "clearNum": 0 }
                    ],
                    "userSvtCoin": [
                        { "svtId": 704000, "num": 0 },
                        { "svtId": 504500, "num": 60 }
                    ]
                }
            }
        }"#;

        let merged = merge_ac_incremental(&base, battle_pkt, "proxy:gameinfo/ac.php")
            .expect("merge ok")
            .expect("should produce merged account");

        // userGame updated QP & lv while keeping untouched fields (name, friend_code, stone, cost_max)
        assert_eq!(merged.user_info.name, "咕哒子");
        assert_eq!(merged.user_info.friend_code, "100,100,100");
        assert_eq!(merged.user_info.lv, 161);
        assert_eq!(merged.user_info.cost_max, 114);
        assert_eq!(merged.user_info.qp, 2500000);
        assert_eq!(merged.user_info.stone, 50);

        // Bond record updated, preserving existing costume_ids when omitted
        let morgan_bond = merged.bond_records.get(&704000).unwrap();
        assert_eq!(morgan_bond.friendship, 502500);
        assert_eq!(morgan_bond.costume_ids, vec![704030]);

        // Items upserted: 6501 warehouse updated while present_box=5 preserved; 6502 newly inserted
        let item_6501 = merged.items.iter().find(|i| i.id == 6501).unwrap();
        assert_eq!(item_6501.warehouse, 12);
        assert_eq!(item_6501.present_box, 5);
        let item_6502 = merged.items.iter().find(|i| i.id == 6502).unwrap();
        assert_eq!(item_6502.warehouse, 3);

        // Quest cleared (clearNum > 0 only)
        assert_eq!(merged.cleared_quest_ids, vec![4000001, 4000999]);

        // Servant coins: 704000 removed (num == 0), 504500 inserted
        assert!(!merged.servant_coins.contains_key(&704000));
        assert_eq!(merged.servant_coins.get(&504500), Some(&60));

        // Metadata stamped as proxy_incremental
        assert_eq!(merged.source_type, "proxy_incremental");
        assert_eq!(merged.source_label, "proxy:gameinfo/ac.php");
    }

    #[test]
    fn test_merge_incremental_servant_and_append_upgrade_preserves_unaffected() {
        let base = make_base_account();
        let upgrade_pkt = r#"{
            "cache": {
                "updated": {
                    "userSvt": [
                        { "id": "1002", "svtId": 504500, "lv": 100, "limitCount": 4, "exceedCount": 5, "skillLv1": 10, "skillLv2": 10, "skillLv3": 10, "treasureDeviceLv1": 2 },
                        { "id": "2001", "svtId": 9400010, "lv": 100, "limitCount": 4, "atk": 2400, "hp": 0 },
                        { "id": "2099", "svtId": 9400990, "lv": 1, "limitCount": 0, "atk": 500, "hp": 0 }
                    ],
                    "userSvtAppendPassiveSkillLv": [
                        { "userSvtId": "1002", "appendPassiveSkillNums": [101, 104], "appendPassiveSkillLvs": [10, 9] }
                    ],
                    "userSvtGrand": [
                        { "svtId": 504500 }
                    ]
                }
            }
        }"#;

        let merged = merge_ac_incremental(&base, upgrade_pkt, "proxy:upgrade")
            .expect("merge ok")
            .expect("should merge");

        // Castoria (1002) upgraded to Lv.100 10/10/10 NP2, append A2=10 & A5=9
        let castoria = merged.owned_servants.iter().find(|s| s.user_svt_id == "1002").unwrap();
        assert_eq!(castoria.lv, 100);
        assert_eq!(castoria.exceed_count, 5);
        assert_eq!(castoria.skill_lv1, 10);
        assert_eq!(castoria.np_lv, 2);
        assert_eq!(castoria.append_skill_lvs, vec![0, 10, 0, 0, 9]);

        // Morgan (1001) completely unaffected, keeping append A2=10
        let morgan = merged.owned_servants.iter().find(|s| s.user_svt_id == "1001").unwrap();
        assert_eq!(morgan.lv, 100);
        assert_eq!(morgan.append_skill_lvs, vec![0, 10, 0, 0, 0]);

        // CE 9400010 upgraded best stats; CE 9400990 newly created
        let ce1 = merged.ce_holdings.iter().find(|c| c.ce_id == 9400010).unwrap();
        assert_eq!(ce1.best_lv, 100);
        assert_eq!(ce1.best_limit_count, 4);
        assert_eq!(ce1.best_atk, 2400);
        assert!(merged.owned_ce_ids.contains(&9400990));
        let ce2 = merged.ce_holdings.iter().find(|c| c.ce_id == 9400990).unwrap();
        assert_eq!(ce2.warehouse_total, 1);

        // Grand servants updated (merged with existing 704000)
        assert_eq!(merged.grand_svt_ids, vec![504500, 704000]);
    }

    #[test]
    fn test_merge_incremental_deleted_servant_and_storage_move() {
        let base = make_base_account();
        // Burn copy "1003", and move "1001" from warehouse to second archive (deleted.userSvt + updated.userSvtStorage)
        let del_pkt = r#"{
            "cache": {
                "deleted": {
                    "userSvt": [
                        { "id": "1003" },
                        { "id": "1001" }
                    ]
                },
                "updated": {
                    "userSvtStorage": [
                        { "id": "1001", "svtId": 704000, "lv": 100, "limitCount": 4, "exceedCount": 5, "skillLv1": 10, "skillLv2": 10, "skillLv3": 10, "treasureDeviceLv1": 2 }
                    ]
                }
            }
        }"#;

        let merged = merge_ac_incremental(&base, del_pkt, "proxy:burn_move")
            .expect("merge ok")
            .expect("should merge");

        // 1003 is gone
        assert!(merged.owned_servants.iter().all(|s| s.user_svt_id != "1003"));
        assert_eq!(merged.owned_servants.len(), 2);

        // 1001 is now in storage and preserved its append_skill_lvs [0, 10, 0, 0, 0]
        let morgan = merged.owned_servants.iter().find(|s| s.user_svt_id == "1001").unwrap();
        assert!(morgan.in_storage);
        assert_eq!(morgan.append_skill_lvs, vec![0, 10, 0, 0, 0]);
    }

    #[test]
    fn test_merge_incremental_unrelated_packet_returns_none() {
        let base = make_base_account();
        let friend_list_pkt = r#"{
            "cache": {
                "updated": {
                    "userFollower": [{ "userId": 999999, "type": 1 }]
                },
                "replaced": {
                    "userItem": []
                }
            }
        }"#;

        let res = merge_ac_incremental(&base, friend_list_pkt, "proxy:follower")
            .expect("valid json");
        assert!(res.is_none(), "Unrelated/empty tracked tables must return Ok(None)");
    }

    #[test]
    fn test_sanitize_and_merge_raw_ac_packet_roundtrip() {
        let login_pkt = r#"{
            "sign": "SECRET_SIGN_TOKEN",
            "response": [
                { "resCode": "00", "success": { "authKey": "SECRET_AUTH", "skey": "SECRET_SKEY", "rksdkid": "123" } }
            ],
            "cache": {
                "serverTime": 1700000000,
                "replaced": {
                    "userGame": [{ "userId": 1001, "name": "御主A", "lv": 150, "qp": 100000, "stone": 10, "freeStone": 10, "chargeStone": 0, "mana": 50, "rarePri": 2 }],
                    "userSvt": [
                        { "id": "1001", "svtId": 704000, "lv": 90, "limitCount": 4, "exceedCount": 0, "skillLv1": 10, "skillLv2": 10, "skillLv3": 10, "treasureDeviceLv1": 1 },
                        { "id": "1002", "svtId": 201300, "lv": 60, "limitCount": 4, "exceedCount": 0, "skillLv1": 1, "skillLv2": 1, "skillLv3": 10, "treasureDeviceLv1": 5 }
                    ],
                    "userSvtCollection": [
                        { "svtId": 704000, "friendship": 500000, "friendshipRank": 8, "friendshipExceedCount": 0, "maxLv": 90 }
                    ],
                    "userItem": [
                        { "itemId": 6501, "num": 10 }
                    ]
                }
            }
        }"#;

        let sanitized = sanitize_raw_ac_packet(login_pkt).expect("sanitize ok");
        let s_str = serde_json::to_string(&sanitized).unwrap();
        assert!(!s_str.contains("SECRET_SIGN_TOKEN"));
        assert!(!s_str.contains("SECRET_AUTH"));
        assert!(!s_str.contains("SECRET_SKEY"));
        assert!(sanitized.get("sign").is_none());

        let inc_pkt = r#"{
            "sign": "ANOTHER_SECRET",
            "cache": {
                "serverTime": 1700003600,
                "updated": {
                    "userGame": [{ "userId": 1001, "qp": 250000 }],
                    "userSvtCollection": [{ "svtId": 704000, "friendship": 509620, "friendshipRank": 8 }],
                    "userItem": [{ "itemId": 6501, "num": 13 }, { "itemId": 6502, "num": 2 }]
                },
                "deleted": {
                    "userSvt": [{ "id": "1002" }]
                }
            }
        }"#;

        let merged_raw = merge_raw_ac_incremental(&sanitized, inc_pkt)
            .expect("raw merge ok")
            .expect("should produce updated raw packet");
        let merged_json = serde_json::to_string(&merged_raw).unwrap();
        assert!(!merged_json.contains("ANOTHER_SECRET"));
        assert_eq!(
            merged_raw["cache"]["serverTime"].as_u64(),
            Some(1700003600)
        );

        // Re-parsing the exported raw JSON must reflect all post-battle incremental changes!
        let reparsed = parse_ac_response(&merged_json, "manual", "exported.json")
            .expect("exported raw packet must be valid full ac.php JSON");
        assert_eq!(reparsed.user_info.name, "御主A");
        assert_eq!(reparsed.user_info.qp, 250000);
        assert_eq!(reparsed.owned_servants.len(), 1);
        assert_eq!(reparsed.owned_servants[0].svt_id, 704000);
        assert_eq!(
            reparsed.bond_records.get(&704000).unwrap().friendship,
            509620
        );
        assert_eq!(
            reparsed.items.iter().find(|i| i.id == 6501).unwrap().warehouse,
            13
        );
        assert_eq!(
            reparsed.items.iter().find(|i| i.id == 6502).unwrap().warehouse,
            2
        );
    }

    #[test]
    fn test_r03_incremental_ce_exp_fou_instance_add_move_and_delete() {
        let full_pkt = r#"{
            "cache": {
                "replaced": {
                    "userGame": [{ "userId": 1001, "name": "御主A", "lv": 150, "friendCode": "100100100100" }],
                    "userSvt": [
                        { "id": "1001", "svtId": 100100, "lv": 90 },
                        { "id": "ce1", "svtId": 9400001, "lv": 80, "limitCount": 4, "atk": 1500, "hp": 1500, "isLock": 1 },
                        { "id": "exp1", "svtId": 9701500, "lv": 1 },
                        { "id": "fou1", "svtId": 9500100, "lv": 1 }
                    ],
                    "userSvtCollection": [{ "svtId": 100100, "friendship": 10000, "friendshipRank": 5 }],
                    "userItem": []
                }
            }
        }"#;
        let base = parse_ac_response(full_pkt, "proxy", "full").unwrap();
        assert_eq!(base.ce_holdings.len(), 1);
        assert_eq!(base.ce_holdings[0].warehouse_total, 1);
        assert_eq!(base.ce_holdings[0].warehouse_mlb, 1);
        assert_eq!(base.ce_holdings[0].best_lv, 80);
        assert_eq!(base.exp_cards[0].warehouse, 1);
        assert_eq!(base.fou_cards[0].warehouse, 1);

        // Step 1: Add 2nd loose CE copy in warehouse + add EXP in storage + add Fou in warehouse
        let inc_add = r#"{
            "cache": {
                "updated": {
                    "userSvt": [
                        { "id": "ce2", "svtId": 9400001, "lv": 20, "limitCount": 0, "atk": 500, "hp": 500, "isLock": 0 },
                        { "id": "fou2", "svtId": 9500100, "lv": 1 }
                    ],
                    "userSvtStorage": [
                        { "id": "exp2", "svtId": 9701500, "lv": 1 }
                    ]
                }
            }
        }"#;
        let after_add = merge_ac_incremental(&base, inc_add, "inc1")
            .unwrap()
            .unwrap();
        let ce = after_add.ce_holdings.iter().find(|c| c.ce_id == 9400001).unwrap();
        assert_eq!(ce.warehouse_total, 2);
        assert_eq!(ce.warehouse_mlb, 1);
        assert_eq!(ce.warehouse_loose, 1);
        assert_eq!(ce.warehouse_locked, 1);
        assert_eq!(ce.best_lv, 80);
        assert_eq!(after_add.exp_cards[0].warehouse, 1);
        assert_eq!(after_add.exp_cards[0].storage, 1);
        assert_eq!(after_add.fou_cards[0].warehouse, 2);

        // Step 2: Delete highest-level CE copy (ce1), move ce2 to storage, consume exp1 & fou1
        let inc_del_move = r#"{
            "cache": {
                "deleted": {
                    "userSvt": [{ "id": "ce1" }, { "id": "ce2" }, { "id": "exp1" }, { "id": "fou1" }]
                },
                "updated": {
                    "userSvtStorage": [
                        { "id": "ce2", "svtId": 9400001, "lv": 20, "limitCount": 0, "atk": 500, "hp": 500, "isLock": 0 }
                    ]
                }
            }
        }"#;
        let after_del = merge_ac_incremental(&after_add, inc_del_move, "inc2")
            .unwrap()
            .unwrap();
        let ce2 = after_del.ce_holdings.iter().find(|c| c.ce_id == 9400001).unwrap();
        assert_eq!(ce2.warehouse_total, 0);
        assert_eq!(ce2.storage_total, 1);
        assert_eq!(ce2.storage_loose, 1);
        assert_eq!(ce2.best_lv, 20, "best_lv must recompute after deleting higher-level copy");
        assert_eq!(after_del.exp_cards[0].warehouse, 0);
        assert_eq!(after_del.exp_cards[0].storage, 1);
        assert_eq!(after_del.fou_cards[0].warehouse, 1);
    }

    #[test]
    fn test_r04_partial_cache_replaced_preserves_unchanged_items_in_raw_export() {
        let full_pkt = r#"{
            "cache": {
                "replaced": {
                    "userGame": [{ "userId": 1001, "name": "御主A", "lv": 150 }],
                    "userSvt": [{ "id": "1001", "svtId": 100100, "lv": 90 }],
                    "userSvtCollection": [{ "svtId": 100100, "friendship": 10000, "friendshipRank": 5 }],
                    "userItem": [
                        { "itemId": 6501, "num": 10 },
                        { "itemId": 6502, "num": 50 }
                    ]
                }
            }
        }"#;
        let base_acc = parse_ac_response(full_pkt, "proxy", "full").unwrap();
        let base_raw = sanitize_raw_ac_packet(full_pkt).unwrap();

        // Partial cache.replaced.userItem only mentions item 6501
        let partial_rep = r#"{
            "cache": {
                "replaced": {
                    "userItem": [{ "itemId": 6501, "num": 15 }]
                }
            }
        }"#;
        let merged_acc = merge_ac_incremental(&base_acc, partial_rep, "inc")
            .unwrap()
            .unwrap();
        let merged_raw = merge_raw_ac_incremental(&base_raw, partial_rep)
            .unwrap()
            .unwrap();
        let reparsed = parse_ac_response(
            &serde_json::to_string(&merged_raw).unwrap(),
            "manual",
            "exp",
        )
        .unwrap();

        for acc in [&merged_acc, &reparsed] {
            assert_eq!(acc.items.iter().find(|i| i.id == 6501).unwrap().warehouse, 15);
            assert_eq!(
                acc.items.iter().find(|i| i.id == 6502).unwrap().warehouse,
                50,
                "Unchanged item 6502 must survive partial cache.replaced.userItem"
            );
        }
    }

    #[test]
    fn test_r05_present_box_dedup_delete_and_explicit_empty_replace() {
        let full_pkt = r#"{
            "cache": {
                "replaced": {
                    "userGame": [{ "userId": 1001, "name": "御主A", "lv": 150 }],
                    "userSvt": [{ "id": "1001", "svtId": 100100, "lv": 90 }],
                    "userSvtCollection": [{ "svtId": 100100, "friendship": 10000, "friendshipRank": 5 }],
                    "userItem": [{ "itemId": 6501, "num": 10 }],
                    "userPresentBox": [
                        { "id": "pb1", "giftType": 2, "objectId": 6501, "num": 3 },
                        { "id": "pb2", "giftType": 1, "objectId": 9400001, "num": 1 }
                    ]
                }
            }
        }"#;
        let base_acc = parse_ac_response(full_pkt, "proxy", "full").unwrap();
        let base_raw = sanitize_raw_ac_packet(full_pkt).unwrap();
        assert_eq!(base_acc.items.iter().find(|i| i.id == 6501).unwrap().present_box, 3);
        assert_eq!(base_acc.ce_holdings.iter().find(|c| c.ce_id == 9400001).unwrap().present_box, 1);

        // 1. Re-sending pb1 in updated.userPresentBox MUST NOT double-count (3 stays 3, not 6!)
        let dup_upd = r#"{
            "cache": {
                "updated": {
                    "userPresentBox": [
                        { "id": "pb1", "giftType": 2, "objectId": 6501, "num": 3 }
                    ]
                }
            }
        }"#;
        let after_dup = merge_ac_incremental(&base_acc, dup_upd, "dup").unwrap().unwrap();
        assert_eq!(after_dup.items.iter().find(|i| i.id == 6501).unwrap().present_box, 3);
        assert_eq!(after_dup.items.iter().find(|i| i.id == 6501).unwrap().warehouse, 10);

        // 2. deleted.userPresentBox removes pb2 while keeping pb1
        let del_pb = r#"{
            "cache": {
                "deleted": {
                    "userPresentBox": [{ "id": "pb2" }]
                }
            }
        }"#;
        let after_del = merge_ac_incremental(&after_dup, del_pb, "del").unwrap().unwrap();
        assert!(after_del.ce_holdings.iter().find(|c| c.ce_id == 9400001).is_none());
        assert_eq!(after_del.items.iter().find(|i| i.id == 6501).unwrap().present_box, 3);

        // 3. Explicit empty cache.replaced.userPresentBox: [] MUST clear both parsed account AND raw export!
        let empty_pb = r#"{
            "cache": {
                "replaced": {
                    "userPresentBox": []
                }
            }
        }"#;
        let cleared_acc = merge_ac_incremental(&after_del, empty_pb, "empty")
            .unwrap()
            .expect("empty replaced.userPresentBox must not be skipped");
        assert_eq!(cleared_acc.items.iter().find(|i| i.id == 6501).unwrap().present_box, 0);
        assert_eq!(cleared_acc.items.iter().find(|i| i.id == 6501).unwrap().warehouse, 10);
        assert!(cleared_acc.present_box_entries.is_empty());

        let cleared_raw = merge_raw_ac_incremental(&base_raw, empty_pb)
            .unwrap()
            .expect("empty replaced.userPresentBox must update raw packet too");
        assert_eq!(
            cleared_raw["cache"]["replaced"]["userPresentBox"]
                .as_array()
                .unwrap()
                .len(),
            0
        );
    }

    #[test]
    fn test_r06_append_skill_parallel_array_updates_in_place_without_duplicates() {
        let full_pkt = r#"{
            "cache": {
                "replaced": {
                    "userGame": [{ "userId": 1001, "name": "御主A", "lv": 150 }],
                    "userSvt": [{ "id": "1001", "svtId": 704000, "lv": 90 }],
                    "userSvtCollection": [{ "svtId": 704000, "friendship": 10000, "friendshipRank": 5 }],
                    "userItem": [],
                    "userSvtAppendPassiveSkillLv": [
                        { "userSvtId": "1001", "appendPassiveSkillNums": [100, 101], "appendPassiveSkillLvs": [1, 10] }
                    ]
                }
            }
        }"#;
        let base_raw = sanitize_raw_ac_packet(full_pkt).unwrap();

        // Incremental upgrade of A1 (100 -> Lv.10) and unlock A5 (104 -> Lv.6)
        let inc1 = r#"{
            "cache": {
                "updated": {
                    "userSvtAppendPassiveSkillLv": [
                        { "userSvtId": "1001", "appendPassiveSkillNums": [100, 104], "appendPassiveSkillLvs": [10, 6] }
                    ]
                }
            }
        }"#;
        let merged1 = merge_raw_ac_incremental(&base_raw, inc1).unwrap().unwrap();
        let rows1 = merged1["cache"]["replaced"]["userSvtAppendPassiveSkillLv"]
            .as_array()
            .unwrap();
        assert_eq!(rows1.len(), 1, "Must NOT push duplicate parallel-array rows");

        // Second incremental upgrade of A5 (104 -> Lv.10)
        let inc2 = r#"{
            "cache": {
                "updated": {
                    "userSvtAppendPassiveSkillLv": [
                        { "userSvtId": "1001", "appendPassiveSkillNums": [104], "appendPassiveSkillLvs": [10] }
                    ]
                }
            }
        }"#;
        let merged2 = merge_raw_ac_incremental(&merged1, inc2).unwrap().unwrap();
        let rows2 = merged2["cache"]["replaced"]["userSvtAppendPassiveSkillLv"]
            .as_array()
            .unwrap();
        assert_eq!(rows2.len(), 1, "Repeated upgrades must keep row count at 1");

        // Re-parse exported raw JSON -> verify A1=10, A2=10, A5=10 all intact!
        let reparsed = parse_ac_response(
            &serde_json::to_string(&merged2).unwrap(),
            "manual",
            "exp",
        )
        .unwrap();
        assert_eq!(reparsed.owned_servants[0].append_skill_lvs, vec![10, 10, 0, 0, 10]);
    }

    #[test]
    fn test_cross_account_incremental_packet_is_rejected() {
        let full_pkt = r#"{
            "cache": {
                "replaced": {
                    "userGame": [{ "userId": 1001, "name": "大号", "lv": 170, "friendCode": "100100100100" }],
                    "userSvt": [{ "id": "1", "svtId": 100100, "lv": 90 }],
                    "userSvtCollection": [{ "svtId": 100100, "friendship": 10000, "friendshipRank": 5 }],
                    "userItem": []
                }
            }
        }"#;
        let base_acc = parse_ac_response(full_pkt, "proxy", "full").unwrap();
        let other_acc_inc = r#"{
            "cache": {
                "updated": {
                    "userGame": [{ "userId": 2002, "friendCode": "200200200200", "qp": 123 }]
                }
            }
        }"#;
        let res = merge_ac_incremental(&base_acc, other_acc_inc, "inc").unwrap();
        assert!(res.is_none(), "Incremental packet from another account must be rejected");
    }

    #[test]
    fn test_parse_command_code_engravings_maps_servant_and_card_slot() {
        let pkt = r#"{
            "cache": {
                "replaced": {
                    "userGame": [{ "userId": 1001, "name": "御主", "lv": 170, "friendCode": "100100100100" }],
                    "userSvt": [{ "id": "1", "svtId": 100100, "lv": 90 }],
                    "userSvtCollection": [{ "svtId": 100100, "friendship": 10000, "friendshipRank": 5 }],
                    "userItem": [],
                    "userCommandCode": [
                        { "id": 5001, "commandCodeId": 8400010 },
                        { "id": 5002, "commandCodeId": 8400010 },
                        { "id": 5003, "commandCodeId": 8400500 }
                    ],
                    "userSvtCommandCode": [
                        { "svtId": 100100, "userCommandCodeIds": [0, 5001, 0, 5003, 0] },
                        { "svtId": 200100, "userCommandCodeIds": [5002, 0, 0, 0, 0] }
                    ]
                }
            }
        }"#;
        let acc = parse_ac_response(pkt, "manual", "cc_test").unwrap();
        assert_eq!(acc.command_codes.get(&8400010), Some(&2));
        assert_eq!(acc.command_codes.get(&8400500), Some(&1));

        let eng_1 = acc.command_code_engravings.get(&8400010).unwrap();
        assert_eq!(eng_1.len(), 2);
        assert_eq!(eng_1[0].svt_id, 100100);
        assert_eq!(eng_1[0].card_index, 1);
        assert_eq!(eng_1[1].svt_id, 200100);
        assert_eq!(eng_1[1].card_index, 0);

        let eng_2 = acc.command_code_engravings.get(&8400500).unwrap();
        assert_eq!(eng_2.len(), 1);
        assert_eq!(eng_2[0].svt_id, 100100);
        assert_eq!(eng_2[0].card_index, 3);

        // Incremental engraving change on servant 100100 (move 5003 off, add 5001 to slot 0)
        // must update servant 100100 AND preserve servant 200100's engravings intact!
        let inc = r#"{
            "cache": {
                "updated": {
                    "userSvtCommandCode": [
                        { "svtId": 100100, "userCommandCodeIds": [5001, 0, -1, 0, 0] }
                    ]
                }
            }
        }"#;
        let merged = merge_ac_incremental(&acc, inc, "cc_inc")
            .unwrap()
            .expect("incremental userSvtCommandCode should be recognized");
        let m_eng_1 = merged.command_code_engravings.get(&8400010).unwrap();
        assert_eq!(m_eng_1.len(), 2);
        assert!(m_eng_1.iter().any(|e| e.svt_id == 100100 && e.card_index == 0));
        assert!(m_eng_1.iter().any(|e| e.svt_id == 200100 && e.card_index == 0));
        assert!(
            merged.command_code_engravings.get(&8400500).is_none(),
            "Removed engraving 5003 on servant 100100 should be cleared"
        );

        // Partial `cache.replaced.userSvtCommandCode` in raw packet merge must NOT wipe servant 200100!
        let base_raw: Value = serde_json::from_str(pkt).unwrap();
        let partial_rep = r#"{
            "cache": {
                "replaced": {
                    "userSvtCommandCode": [
                        { "svtId": 100100, "userCommandCodeIds": [0, 0, 0, 0, 0] }
                    ]
                }
            }
        }"#;
        let merged_raw = merge_raw_ac_incremental(&base_raw, partial_rep)
            .unwrap()
            .expect("partial replaced userSvtCommandCode should merge");
        let reparsed = parse_ac_response(
            &serde_json::to_string(&merged_raw).unwrap(),
            "manual",
            "reparse",
        )
        .unwrap();
        let kept = reparsed.command_code_engravings.get(&8400010).unwrap();
        assert_eq!(kept.len(), 1);
        assert_eq!(kept[0].svt_id, 200100);
    }

    #[test]
    fn test_incremental_without_user_game_routes_and_guards_by_table_user_id() {
        let raw_a = r#"{
            "cache": {
                "replaced": {
                    "userGame": [{ "userId": 10001, "name": "御主A", "lv": 150, "friendCode": "100100100100" }],
                    "userSvt": [{ "id": "1", "userId": 10001, "svtId": 100100, "lv": 90 }],
                    "userSvtCollection": [{ "userId": 10001, "svtId": 100100, "friendship": 5000, "friendshipRank": 5 }],
                    "userItem": [{ "userId": 10001, "itemId": 6501, "num": 10 }]
                }
            }
        }"#;
        let acc_a = parse_ac_response(raw_a, "proxy", "a").unwrap();

        // Incremental delta from Account B with NO `userGame`, only `userItem` carrying `userId: 20002`
        let inc_b_no_user_game = r#"{
            "cache": {
                "updated": {
                    "userItem": [{ "userId": 20002, "itemId": 6501, "num": 999 }]
                }
            }
        }"#;
        let (fc, uid) = extract_incremental_account_hints(inc_b_no_user_game).unwrap();
        assert_eq!(fc, None);
        assert_eq!(uid.as_deref(), Some("20002"));

        // Must be REJECTED when checked against Account A!
        let merged = merge_ac_incremental(&acc_a, inc_b_no_user_game, "proxy:inc").unwrap();
        assert!(
            merged.is_none(),
            "Incremental delta carrying another account's userId on userItem must be rejected"
        );
    }
}
