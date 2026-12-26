use crate::models::{
    BondRecord, CeHolding, IdCountLocations, InGameDeck, InGameDeckSlot, MasterUserInfo,
    OwnedServant, ParsedAccount,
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

pub fn parse_ac_response(raw: &str, source_type: &str, source_label: &str) -> Result<ParsedAccount> {
    let root = decode_ac_payload(raw)?;
    let replaced = root
        .get("cache")
        .and_then(|c| c.get("replaced"))
        .ok_or_else(|| {
            anyhow!("抓包中未找到 cache.replaced 字段，请确保抓取的是登录接口（nid=login）的响应")
        })?;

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

    // 2.5 Append Passive Skill levels from userSvtAppendPassiveSkill (and known FGO schema variants)
    // Maps svtId -> [A1, A2, A3, A4, A5] and userSvtId -> [A1..A5] if keyed by userSvtId
    let mut append_by_svt: HashMap<u32, Vec<u32>> = HashMap::new();
    let mut append_by_uid: HashMap<String, Vec<u32>> = HashMap::new();
    for table in [
        "userSvtAppendPassiveSkill",
        "userSvtAppendPassive",
        "userSvtAppend",
        "userSvtPassiveSkill",
    ] {
        if let Some(arr) = replaced.get(table).and_then(|v| v.as_array()) {
            for row in arr {
                let sid = val_to_u32(row.get("svtId"));
                let uid = val_to_string(row.get("userSvtId"));
                let num = val_to_u32(row.get("num"));
                let lv = val_to_u32(row.get("lv").or_else(|| row.get("skillLv")));
                if (1..=5).contains(&num) && lv > 0 {
                    let idx = (num - 1) as usize;
                    if sid > 0 {
                        let v = append_by_svt.entry(sid).or_insert_with(|| vec![0; 5]);
                        if lv > v[idx] {
                            v[idx] = lv;
                        }
                    }
                    if !uid.is_empty() && uid != "0" {
                        let v = append_by_uid.entry(uid).or_insert_with(|| vec![0; 5]);
                        if lv > v[idx] {
                            v[idx] = lv;
                        }
                    }
                }
            }
        }
    }

    // 3. Owned servants, CEs, EXP cards, Fous from userSvt + userSvtStorage
    let mut user_svt_id_map: HashMap<String, u32> = HashMap::new();
    let mut user_ce_mlb_map: HashMap<String, bool> = HashMap::new();
    let mut owned_servants: Vec<OwnedServant> = Vec::new();
    let mut owned_ce_set: HashSet<u32> = HashSet::new();
    let mut ce_holdings_map: HashMap<u32, CeHolding> = HashMap::new();
    let mut exp_map: HashMap<u32, IdCountLocations> = HashMap::new();
    let mut fou_map: HashMap<u32, IdCountLocations> = HashMap::new();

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

                match classify_svt_id(svt_id) {
                    "servant" => {
                        let mut append_lvs = append_by_uid
                            .get(&uid)
                            .or_else(|| append_by_svt.get(&svt_id))
                            .cloned()
                            .unwrap_or_else(|| vec![0; 5]);

                        // Also check inline append skill fields if present on userSvt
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
                                let idx = if (1..=5).contains(&num) {
                                    (num - 1) as usize
                                } else {
                                    i
                                };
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
                    "exp" => {
                        let entry = exp_map.entry(svt_id).or_insert_with(|| IdCountLocations {
                            id: svt_id,
                            ..Default::default()
                        });
                        if in_storage {
                            entry.storage += 1;
                        } else {
                            entry.warehouse += 1;
                        }
                    }
                    "fou" => {
                        let entry = fou_map.entry(svt_id).or_insert_with(|| IdCountLocations {
                            id: svt_id,
                            ..Default::default()
                        });
                        if in_storage {
                            entry.storage += 1;
                        } else {
                            entry.warehouse += 1;
                        }
                    }
                    _ => {
                        owned_ce_set.insert(svt_id);
                        let lv = val_to_u32(item.get("lv")).max(1);
                        let limit_count = val_to_u32(item.get("limitCount"));
                        let atk = val_to_u32(item.get("atk"));
                        let hp = val_to_u32(item.get("hp"));
                        let is_lock = val_to_u32(item.get("isLock")) != 0;
                        let is_mlb = limit_count >= 4;
                        if !uid.is_empty() {
                            user_ce_mlb_map.insert(uid.clone(), is_mlb);
                        }
                        let entry = ce_holdings_map
                            .entry(svt_id)
                            .or_insert_with(|| CeHolding {
                                ce_id: svt_id,
                                ..Default::default()
                            });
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
                        if in_storage {
                            entry.storage_total += 1;
                            if is_mlb {
                                entry.storage_mlb += 1;
                            } else {
                                entry.storage_loose += 1;
                            }
                            if is_lock {
                                entry.storage_locked += 1;
                            }
                        } else {
                            entry.warehouse_total += 1;
                            if is_mlb {
                                entry.warehouse_mlb += 1;
                            } else {
                                entry.warehouse_loose += 1;
                            }
                            if is_lock {
                                entry.warehouse_locked += 1;
                            }
                        }
                    }
                }
            }
        }
    }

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

    // 5. Present Box (userPresentBox) — tracked strictly in its own dedicated bucket!
    let mut present_box_servants: HashMap<u32, u32> = HashMap::new();
    if let Some(arr) = replaced.get("userPresentBox").and_then(|v| v.as_array()) {
        for pb in arr {
            let gift_type = val_to_u32(pb.get("giftType"));
            let object_id = val_to_u32(pb.get("objectId"));
            let num = val_to_u32(pb.get("num")).max(1);
            if object_id == 0 {
                continue;
            }
            if gift_type == 1 {
                // Servant / CE / EXP / Fou
                match classify_svt_id(object_id) {
                    "servant" => {
                        *present_box_servants.entry(object_id).or_insert(0) += num;
                    }
                    "exp" => {
                        let entry = exp_map.entry(object_id).or_insert_with(|| IdCountLocations {
                            id: object_id,
                            ..Default::default()
                        });
                        entry.present_box += num;
                    }
                    "fou" => {
                        let entry = fou_map.entry(object_id).or_insert_with(|| IdCountLocations {
                            id: object_id,
                            ..Default::default()
                        });
                        entry.present_box += num;
                    }
                    _ => {
                        let entry = ce_holdings_map
                            .entry(object_id)
                            .or_insert_with(|| CeHolding {
                                ce_id: object_id,
                                ..Default::default()
                            });
                        entry.present_box += num;
                    }
                }
            } else if gift_type == 2 {
                // Item / Material / Currency
                let entry = item_map.entry(object_id).or_insert_with(|| IdCountLocations {
                    id: object_id,
                    ..Default::default()
                });
                entry.present_box += num;
            }
        }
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
    if let Some(arr) = replaced.get("userCommandCode").and_then(|v| v.as_array()) {
        for cc in arr {
            let ccid = val_to_u32(cc.get("commandCodeId"));
            if ccid > 0 {
                *command_codes.entry(ccid).or_insert(0) += 1;
            }
        }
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
        has_full_inventory: true,
        imported_at: Local::now().format("%Y-%m-%d %H:%M:%S").to_string(),
        source_type: source_type.to_string(),
        source_label: source_label.to_string(),
    })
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
}
